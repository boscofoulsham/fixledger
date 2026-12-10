// Core operations on a ledger document. No I/O except running checks in verify().

import { runCheck, checkProblem, describeCheck, redact } from './checks.js';
import { createHash } from 'node:crypto';
import { problemSignal } from './parser.js';
import { AUTO_THRESHOLD, CandidateIndex, MAX_CANDIDATES, TRIAGE_THRESHOLD, buildWeights, identityKey, normalise, rankCandidates } from './match.js';
import { formatId, normaliseId } from './ledger.js';
import { afterCheck, afterCheckRemoved, afterCheckSet, afterClaim, afterReraise, STATUSES, STATUS_ORDER } from './status.js';
import { UserError, ordinal } from './util.js';

/**
 * @typedef {{at: string, event: string, build?: string, source?: string, commit?: string, note?: string, from?: string, to?: string}} HistoryEntry
 */

/** @param {any} doc @param {string} idInput */
export function getItem(doc, idInput) {
  const id = normaliseId(idInput);
  const item = doc.items.find((i) => i.id === id);
  if (!item) {
    // an id that was linked, removed or split away is not lost: say where it went
    const gone = (doc.removed ?? []).filter((r) => r.id === id).at(-1);
    const back = gone?.restoredAs ? `; split later, it came back as ${gone.restoredAs}` : '';
    throw new UserError(`no item ${id} in the ledger${gone ? ` (it was removed: ${gone.reason}${back}; see "removed" in ledger.json)` : ' (see "fixledger list")'}`);
  }
  return item;
}

/** @param {any} item @param {HistoryEntry} entry */
function log(item, entry) {
  item.history.push(entry);
}

/** How much of a pasted line the ledger keeps in a note or a trace entry: all of any real line (a limit only against abuse). */
export const RAW_MAX = 20000;
/** A skipped line as stored: in full up to RAW_MAX characters; a longer one is cut and says so (with its length and SHA-256), so a cut line is never mistaken for a whole one. @param {string} text */
export function clip(text) {
  if (text.length <= RAW_MAX) return { text };
  return { text: text.slice(0, RAW_MAX), truncated: true, length: text.length, sha256: createHash('sha256').update(text).digest('hex') };
}

/**
 * Everything about an item that a command can change, as it was before the command. Every event that changes an item
 * carries one (`before`), so what a command did can be undone exactly (`split --event`) and read back later.
 * @param {any} item @param {boolean} [withCheck] keep the whole check, not only the fact that there was one
 */
export function snap(item, withCheck = false) {
  const s = { status: item.status, raised: item.raised ?? 1 };
  if (item.aliases?.length) s.aliases = [...item.aliases];
  if (item.detail?.length) s.detail = [...item.detail];
  if (item.tags?.length) s.tags = [...item.tags];
  for (const k of ['reported', 'suspect', 'wontfixReason', 'supersededBy', 'verifiedBuild']) if (item[k] !== undefined) s[k] = item[k];
  if (item.triage) s.triage = true;
  if (item.check) s.check = withCheck ? structuredClone(item.check) : true;
  return s;
}

/** Next number for a merged-wording event of an item: `split <id> --event <n>` refers to it, so no pasted text is ever typed back. @param {any} item */
function nextNo(item) {
  return Math.max(0, ...item.history.map((h) => h.no ?? 0)) + 1;
}

/** @param {any} item @param {string} to @param {string} at @param {string} event @param {Partial<HistoryEntry>} [extra] */
function setStatus(item, to, at, event, extra = {}) {
  const from = item.status;
  const { before, ...rest } = extra;
  const was = before ?? snap(item);
  item.status = to;
  log(item, { at, event, ...rest, before: was, ...(from !== to ? { from, to } : {}) });
}

// ---------------------------------------------------------------- add

/**
 * @typedef {{
 *   action: 'added'|'re-raised'|'needs-triage'|'already-imported'|'merged'|'confirmed'|'quoted-skipped',
 *   id: string, text: string, raised?: number, matchedText?: string, score?: number,
 *   status?: string, message: string, wasStatus?: string,
 *   candidates?: {id: string, score: number, text: string, blockers: string[]}[]
 * }} AddOutcome
 */

/**
 * Describe how a re-raised item stands, for the console.
 * @param {any} item @param {string} wasStatus
 */
export function reraiseNote(item, wasStatus) {
  switch (wasStatus) {
    case 'failing':
      return 'still failing';
    case 'regressed':
      return 'still regressed';
    case 'verified':
      return item.check ? 'reported broken; the next "fixledger verify" will run its check' : 'it was marked verified';
    case 'claimed':
      return 'the agent claimed it was done';
    case 'unchecked':
      return 'claimed done with no check';
    case 'wontfix':
      return `marked wontfix${item.wontfixReason ? ` (${item.wontfixReason})` : ''}; run "fixledger reopen ${item.id}" to work on it`;
    default:
      return 'still open';
  }
}

// "Still happening for me on 1.3": a reply that says the quoted problem is still there
const STILL_REPLY = /\b(?:still (?:happening|happens|broken|failing|fails|crash\w*|not|there|the same|an issue|a problem|doesn'?t|does not|isn'?t|can'?t|won'?t|wrong|bad|slow|no)|not (?:fixed|working|resolved)|isn'?t fixed|wasn'?t fixed|(?:happens|happened|breaks|broke|crashes|crashed|fails|failed) again|same (?:here|for me|as before|issue|problem|thing)|no change|(?:didn'?t|did not) (?:work|help|fix))\b/i;
const MAX_ALIASES = 6;
/** Once a ledger holds more than twice this many items, one new item is compared with the best-sharing 80 only. */
const NEAR_LIMIT = 80;
/** A triage candidate this close, with nothing but a negation against it, is reported as a likely repeat at add time. */
const LIKELY_SCORE = 0.8;
/** An earlier item of the same list is a triage candidate from this score up (or through a rare shared word). */
const BATCH_CANDIDATE_SCORE = 0.65;

/**
 * Record that the human raised an existing item again.
 * @param {any} item @param {{text: string, detail?: string[], tags?: string[], raw?: string, source: string, at: string}} m
 */
export function applyReraise(item, m) {
  const wasStatus = item.status;
  // What the item looked like before this repeat, so `split` can put it back exactly (even after `verify` ran).
  const before = snap(item);
  const aliasesBefore = [...(item.aliases ?? [])];
  const detailBefore = [...item.detail];
  const by = Math.max(0, m.extra ?? 0) + 1;
  item.raised += by;
  item.aliases ??= [];
  for (const a of [...(m.noAlias ? [] : [m.text]), ...(m.aliases ?? [])]) if (a !== item.text && !item.aliases.includes(a)) item.aliases.push(a);
  if (item.aliases.length > MAX_ALIASES) item.aliases = item.aliases.slice(-MAX_ALIASES);
  for (const d of m.detail ?? []) if (!item.detail.includes(d)) item.detail.push(d);
  // A verified item the user says is broken again is "regressed (reported)": the user's word is the
  // evidence until `verify` runs its check (which then confirms it, or shows the check passes).
  const reported = wasStatus === 'verified' && Boolean(item.check);
  const next = reported ? 'regressed' : afterReraise(wasStatus);
  if (reported) item.reported = true;
  else if (wasStatus === 'verified' || (wasStatus === 'claimed' && item.check)) item.suspect = true;
  const added = { raised: by, aliases: item.aliases.filter((a) => !aliasesBefore.includes(a)), dropped: aliasesBefore.filter((a) => !item.aliases.includes(a)), detail: item.detail.filter((d) => !detailBefore.includes(d)) };
  log(item, { at: m.at, event: 're-raised', no: nextNo(item), source: m.source, note: `${reported ? 'reported broken, ' : ''}raised ${ordinal(item.raised - by + 1)} time${m.via ? ` (${m.via})` : ''}: ${m.text}`.slice(0, 300), ...(m.tags?.length ? { tags: m.tags } : {}), ...(m.raw ? { raw: m.raw.slice(0, RAW_MAX) } : {}), before, added, ...(m.linked ? { linked: m.linked } : {}), ...(next !== wasStatus ? { from: wasStatus, to: next } : {}) });
  item.status = next;
  return wasStatus;
}

/** Hash of a paste exactly as it arrived: any difference at all (a heading, a tick, a timestamp) is a different paste. @param {string} raw */
export function rawHash(raw) {
  return createHash('sha256').update(raw).digest('hex').slice(0, 20);
}

/** Hash of a parsed list, exact (case and punctuation count). Only used when the caller has no raw text. */
export function listHash(parsed) {
  const body = parsed.map((p) => `${p.text}\u0001${p.detail.join('\u0002')}`).join('\n');
  return createHash('sha256').update(body).digest('hex').slice(0, 20);
}

// Headings that say nothing about where in the product a request is ("Still broken", "New", "Bugs", "build 3 notes").
const GENERIC_SECTION = /^(?:still|broken|bugs?|issues?|new|fixed|done|todo|open|notes?|feedback|requests?|ideas?|misc|other|later|polish|more|and|the|my|our|build|round|batch|list|from|me|this|time|week|update|follow|up|again|working|now|wishlist|improvements?|fixes|problems?|errors?|crash(?:es)?|[0-9]+)(?:-|$)/;

/** Section tags that name a place in the product (a screen, a platform): the generic ones are left out. @param {string[]|undefined} tags */
export function sectionTags(tags) {
  return (tags ?? []).filter((t) => {
    const words = String(t).split('-').filter(Boolean);
    return words.length > 0 && !words.every((w) => GENERIC_SECTION.test(`${w}-`));
  });
}

/**
 * Do two tag sets have a different section context? Fail-closed: the places they name (generic headings such as
 * "Still broken" left out) must be the same set, so "none" against "android" differs too.
 * @param {string[]|undefined} a @param {string[]|undefined} b
 */
export function sectionsDiffer(a, b) {
  return sectionTags(a).sort().join() !== sectionTags(b).sort().join();
}

/**
 * Is this candidate an exact match that a person told us is a different request (`split`)?
 * @param {any} item @param {string} text
 */
function splitOff(item, text) {
  const key = identityKey(text);
  return key !== identityKey(item.text) && (item.notSame ?? []).includes(key);
}

/**
 * Add parsed items to the ledger. Items identical to an existing item (byte-identical after trimming the line
 * and a leading list marker, under the same section headings; nothing is folded) are recorded as re-raised; everything with a plausible candidate is
 * added and flagged for triage (`item.triage`); the rest are added as new. A paste that is byte-identical to one
 * imported earlier the same day is not imported again (a double paste); anything else is processed, so "Still
 * broken:" above the same items, or the same message on a later day, records the repeat.
 * Mutates `doc` unless `dryRun`.
 * @param {any} doc
 * @param {import('./parser.js').ParsedItem[]} parsed
 * @param {{source: string, at: string, trace?: {lineCount: number, skipped: any[], headings: {line: number, text: string}[]}, dryRun?: boolean, extraTags?: string[], reimport?: boolean, rawText?: string, confirmed?: {line: number, text: string}[], autoThreshold?: number, triageThreshold?: number}} opts
 * @returns {{outcomes: AddOutcome[], hash: string, duplicateOf: any|null, confirmed?: {line: number, text: string, match: {id: string, status: string, score: number}|null}[]}}
 */
export function addItems(doc, parsed, opts) {
  const work = opts.dryRun ? structuredClone(doc) : doc;
  work.imports ??= [];
  const hash = opts.rawText !== undefined ? rawHash(opts.rawText) : listHash(parsed);
  const prior = work.imports.find((i) => i.hash === hash && String(i.at).slice(0, 10) === String(opts.at).slice(0, 10));
  if (prior && !opts.reimport) {
    return {
      hash,
      duplicateOf: prior,
      outcomes: parsed.map((p) => ({ action: /** @type {const} */ ('already-imported'), id: '', text: p.text, message: `already imported (this paste is byte-identical to "${prior.source}", imported at ${prior.at})` })),
    };
  }
  const confirmed = matchConfirmations(work, opts.confirmed ?? []);
  // Every confirmation the person typed is written into the history of the item it matches, with the line as typed;
  // one that matches nothing is kept in the import record (below), so no line disappears.
  /** @type {{line: number, text: string, reason: string}[]} */
  const unmatchedConfirmations = [];
  confirmed.forEach((c, k) => {
    const item = c.match ? work.items.find((i) => i.id === c.match.id) : null;
    const typed = opts.confirmed?.[k]?.raw ?? c.text;
    if (item && opts.confirmed?.[k]?.closed) noteClosed(item, { at: opts.at, source: opts.source, line: c.line, raw: typed, status: opts.confirmed[k].status });
    else if (item) noteConfirmation(item, { at: opts.at, source: opts.source, line: c.line, raw: typed, why: 'confirmation line' });
    else unmatchedConfirmations.push({ line: c.line, text: typed, reason: opts.confirmed?.[k]?.closed ? 'closed row of a table that matches no item' : 'confirmation that matches no item' });
  });
  const weights = buildWeights([...work.items.map((i) => i.text), ...parsed.map((p) => p.text)]);
  const index = new CandidateIndex(work.items);
  // How many texts (ledger and this paste together) use each word; an earlier item of the same list counts as a
  // weak candidate only through a word that nothing else uses.
  /** @type {Map<string, number>} */
  const pasteDf = new Map();
  for (const t of [...work.items.map((i) => i.text), ...parsed.map((q) => q.text)]) for (const w of normalise(t).set) pasteDf.set(w, (pasteDf.get(w) ?? 0) + 1);
  /** @type {AddOutcome[]} */
  const out = [];
  const batchIds = new Set();
  // The tracked items that the quoted lines just above matched: a reply that says "still happening" is about them
  /** @type {{id: string, line: number}[]} */
  let quoteRun = [];
  for (const p0 of parsed) {
    let p = p0;
    const run = quoteRun;
    quoteRun = [];
    const tags = [...new Set([...p.tags, ...(opts.extraTags ?? [])])];
    const near = index.query(p.text, NEAR_LIMIT);
    // A line quoted in an email is skipped only when the same text is already in the ledger (the parser checks the paste itself);
    // otherwise it stays a flagged item, because it may be a complaint nobody has recorded. The same goes for a line below
    // "On ... wrote:" that has no ">" in front of it: it is a quote only if the text is already tracked, else the sender's own words.
    if (p.quoted) {
      const wants = confirmKeys(p.text);
      const item = wants.length ? work.items.find((i) => !batchIds.has(i.id) && [i.text, ...(i.aliases ?? [])].some((t) => wants.includes(confirmKey(t)))) : null;
      if (item) {
        unmatchedConfirmations.push({ line: p.line, text: p.raw ?? p.original ?? p.text, reason: `quoted email content (the same text is already in the ledger as ${item.id})` });
        out.push({ action: 'quoted-skipped', id: item.id, text: p.text, status: item.status, message: `quoted email text, the same as ${item.id}: skipped` });
        quoteRun = [...run, { id: item.id, line: p.line }];
        continue;
      }
    }
    // A reply under a quote of tracked items that says "still happening" is about the quoted item: it is raised again (verified
    // becomes regressed), and the reply is a triage item whose first candidate is that item. With several quoted items it is a
    // question: which one?
    /** @type {any[]|null} */
    let forced = null;
    /** @type {{id: string, no: number}|undefined} */
    let replyTo;
    let replyRaised = '';
    if (run.length > 0 && !p.quoted && p.text.split(/\s+/).length <= 18 && STILL_REPLY.test(p.text) && p.line - run[run.length - 1].line <= 6) {
      const ids = [...new Set(run.map((r) => r.id).reverse())];
      forced = ids.map((id) => work.items.find((i) => i.id === id)).filter(Boolean);
      if (forced.length === 1) {
        const target = forced[0];
        const wasStatus = applyReraise(target, { text: p.text, noAlias: true, via: 'a reply under the quote of it', raw: p.raw ?? p.original ?? p.text, source: opts.source, at: opts.at });
        replyTo = { id: target.id, no: target.history.at(-1).no };
        replyRaised = `${target.id} re-raised (${ordinal(target.raised)} time) by this reply under its quote — ${reraiseNote(target, wasStatus)}`;
        index.add(target);
        p = { ...p, unsure: `a reply under the quote of ${target.id}, which is raised again now: the same problem (link it), or something else?`, gated: true };
      } else if (forced.length > 1) p = { ...p, unsure: `a reply under the quotes of ${forced.map((f) => f.id).join(', ')}: which one is it about?`, gated: true };
    }
    // A line under "Fixed:", "Done" or a tick heading is a confirmation only when it is the same sentence as an item that is
    // already tracked (or one of its aliases; case and a trailing "." or emoji do not matter) and nothing else is in it. It
    // never changes a status. Every other line stays an ordinary item, flagged: it may be a problem that is still open.
    if (p.confirmUnder) {
      const wants = confirmKeys(p.text);
      const item = wants.length ? work.items.find((i) => !batchIds.has(i.id) && [i.text, ...(i.aliases ?? [])].some((t) => wants.includes(confirmKey(t)))) : null;
      if (item) {
        noteConfirmation(item, { at: opts.at, source: opts.source, line: p.line, raw: p.raw ?? p.original ?? p.text, why: `under "${p.confirmUnder}"` });
        out.push({ action: 'confirmed', id: item.id, text: p.text, score: 1, status: item.status, message: `${item.id} confirmed working by the user (under "${p.confirmUnder}", the same wording); no status change` });
        continue;
      }
    }
    // A line of praise about something that is verified ("dark mode 😍😍", "paid ✅") is a confirmation, never a repeat.
    if (p.unsure && /^(?:looks like a confirmation|ends with a tick)/.test(p.unsure) && !problemSignal(p.text)) {
      const hit = rankCandidates(confirmSubject(p.text), near.filter((i) => !batchIds.has(i.id)), { weights, minScore: 0.5, limit: 1 })[0];
      if (hit && ['verified', 'claimed'].includes(hit.item.status)) {
        noteConfirmation(hit.item, { at: opts.at, source: opts.source, line: p.line, raw: p.raw ?? p.original ?? p.text, why: 'a line of praise' });
        out.push({ action: 'confirmed', id: hit.item.id, text: p.text, score: hit.score, status: hit.item.status, message: `${hit.item.id} confirmed working by the user (a line of praise); no status change` });
        continue;
      }
    }
    const batch = near.filter((i) => batchIds.has(i.id));
    const inBatch = rankCandidates(p.text, batch, { weights, tags, minScore: opts.triageThreshold ?? TRIAGE_THRESHOLD, limit: 1 })[0];
    // Inside one list the same line is merged only under the same heading: "Login button does nothing" under
    // "iPhone" and under "Android" are two requests.
    const sameText = inBatch?.auto && !p.unsure ? inBatch : null;
    const sectionClash = sameText ? sectionsDiffer(sameText.item.tags, tags) : false;
    if (sameText && !sectionClash && !splitOff(sameText.item, p.text)) {
      log(sameText.item, { at: opts.at, event: 'repeated', no: nextNo(sameText.item), ...(tags.length ? { tags } : {}), ...(p.raw ? { raw: p.raw.slice(0, RAW_MAX) } : {}), before: snap(sameText.item), source: opts.source, note: `same line again in the same list (line ${p.line}): ${p.text}`.slice(0, 300) });
      out.push({ action: 'merged', id: sameText.item.id, text: p.text, matchedText: sameText.item.text, score: sameText.score, message: `${sameText.item.id} duplicate within this list, merged` });
      continue;
    }
    // Earlier items of this same list are candidates too ("+1 to the HEIC thing" eight lines below the item).
    // An earlier item of this list needs real evidence: a rare shared word, or a clearly higher score than the ledger needs.
    // a short pointer ("+1 to the HEIC thing") needs only one rare shared word; a full sentence needs a high score
    const pointer = normalise(p.text).set.size <= 3 && /\+1|\b(?:thing|one|same|issue|that|this|also|too)\b/i.test(p.text);
    const ranked = rankCandidates(p.text, near, { weights, tags, minScore: opts.triageThreshold ?? TRIAGE_THRESHOLD, index, strictIds: batchIds, strictDf: (t) => pasteDf.get(t) ?? 0 }).filter(
      (c) => {
        if (!batchIds.has(c.item.id)) return true;
        // Lines of one list that merely follow the same template ("Make the logo bigger on the X page") share only
        // words every line uses: an earlier line needs a word that, in this paste, only the pair uses.
        const theirs = normalise(c.item.text).set;
        const rare = [...normalise(p.text).set].some((t) => theirs.has(t) && t.length >= 4 && !/^\d/.test(t) && (pasteDf.get(t) ?? 0) <= 2);
        return rare && (c.score >= BATCH_CANDIDATE_SCORE || pointer);
      },
    );
    // An exact match under a different heading, or one a person split off earlier, is a candidate and never an automatic merge.
    for (let k = 0; k < ranked.length; k++) {
      const c = ranked[k];
      if (!c.auto) continue;
      const clash = sectionsDiffer(c.item.tags, tags);
      if (clash) ranked[k] = { ...c, auto: false, blockers: [...c.blockers, `same text, different section (${sectionTags(c.item.tags).join(', ') || 'none'} vs ${sectionTags(tags).join(', ') || 'none'}): same request?`] };
      else if (splitOff(c.item, p.text)) ranked[k] = { ...c, auto: false, blockers: [...c.blockers, 'you split this wording off earlier: a different request?'] };
    }
    if (sameText && sectionClash && !ranked.some((c) => c.item.id === sameText.item.id)) {
      ranked.unshift({ item: sameText.item, score: 1, auto: false, blockers: [`same text, different section (${sectionTags(sameText.item.tags).join(', ') || 'none'} vs ${sectionTags(tags).join(', ') || 'none'}): same request?`], via: sameText.item.text, shared: [] });
    } else if (sameText && sectionClash) {
      const k = ranked.findIndex((c) => c.item.id === sameText.item.id);
      ranked[k] = { ...ranked[k], auto: false, blockers: [...ranked[k].blockers.filter((b) => !/^same text/.test(b)), `same text, different section (${sectionTags(sameText.item.tags).join(', ') || 'none'} vs ${sectionTags(tags).join(', ') || 'none'}): same request?`] };
    }
    // The same sentence on two different items (two requests a person told apart, or twins) is not decided here.
    const autos = ranked.filter((c) => c.auto);
    if (autos.length > 1) {
      for (const c of autos) {
        const k = ranked.indexOf(c);
        ranked[k] = { ...c, auto: false, blockers: [...c.blockers, `the same wording as ${autos.filter((x) => x !== c).map((x) => x.item.id).join(', ')} too: which one?`] };
      }
    }
    const top = ranked.find((c) => c.auto) ?? ranked[0];
    // The same sentence as a verified or claimed item, under a heading, with no sign of a problem in it, is not a report that it is
    // broken: it may be a confirmation or a plain repeat of a wish. It is flagged with that item as the first candidate.
    if (!p.unsure && top?.auto && ['verified', 'claimed'].includes(top.item.status) && tags.length > 0 && !problemSignal(p.text)) {
      p = { ...p, unsure: `the same sentence as ${top.item.id} (${top.item.status}) under a heading, with no sign of a problem in it: a confirmation, a repeat, or broken again?`, gated: true };
    }
    if (!p.unsure && top?.auto && top.score >= (opts.autoThreshold ?? AUTO_THRESHOLD)) {
      const item = top.item;
      const wasStatus = applyReraise(item, { text: p.text, detail: p.detail, tags, raw: p.raw, source: opts.source, at: opts.at });
      index.add(item);
      out.push({
        action: 're-raised',
        id: item.id,
        text: p.text,
        matchedText: top.via,
        score: top.score,
        raised: item.raised,
        wasStatus,
        status: item.status,
        message: `${item.id} re-raised (${ordinal(item.raised)} time) — ${reraiseNote(item, wasStatus)}`,
      });
      continue;
    }
    const id = formatId(work.nextId++);
    batchIds.add(id);
    const forcedCands = (forced ?? []).map((f) => ({ item: f, score: 1, auto: false, blockers: [`reply under the quote of ${f.id}`], shared: [], via: f.text }));
    const candidates = [...forcedCands, ...ranked.filter((c) => !forcedCands.some((f) => f.item.id === c.item.id))].slice(0, MAX_CANDIDATES);
    const whyOf = (c) => `${why(c)}${batchIds.has(c.item.id) && c.item.id !== id ? `${why(c) ? '; ' : ''}earlier in this list` : ''}`;
    const item = {
      id,
      text: p.text,
      detail: [...p.detail],
      tags,
      source: opts.source,
      created: opts.at,
      status: 'open',
      raised: 1,
      history: [{ at: opts.at, event: 'added', source: opts.source, ...(p.line ? { line: p.line } : {}), ...(p.raw ? { raw: p.raw.slice(0, RAW_MAX) } : {}) }],
    };
    if (candidates.length || p.unsure) item.triage = { at: opts.at, candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, why: whyOf(c) })), ...(p.unsure ? { unsure: p.unsure, original: p.original ?? p.text, ...(p.gated ? { gated: true } : {}), ...(replyTo ? { replyTo } : {}) } : {}) };
    work.items.push(item);
    index.add(item);
    if (candidates.length || p.unsure) {
      const lead = candidates[0];
      const likely = !p.unsure && lead && lead.score >= LIKELY_SCORE && lead.blockers.every((b) => /^(negation|differs only in case or punctuation)/.test(b)) ? { id: lead.item.id, score: lead.score, raised: (lead.item.raised ?? 1) + 1, status: lead.item.status } : undefined;
      out.push({
        action: 'needs-triage',
        ...(p.unsure ? { unsure: p.unsure } : {}),
        ...(p.gated ? { gated: true } : {}),
        ...(likely ? { likely } : {}),
        id,
        text: p.text,
        status: 'open',
        candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, text: c.item.text, blockers: c.blockers, shared: c.shared, why: whyOf(c) })),
        ...(replyRaised ? { reraised: replyTo, reraisedNote: replyRaised } : {}),
        message: `${id} added; needs triage: might be a re-raise of ${candidates.map((c) => c.item.id).join(', ')}${replyRaised ? `. ${replyRaised}` : ''}`,
      });
    } else out.push({ action: 'added', id, text: p.text, status: 'open', message: `${id} added` });
  }
  const t = opts.trace;
  if (!opts.dryRun) {
    work.imports.push({
      hash,
      at: opts.at,
      source: opts.source,
      items: parsed.length,
      ...(t ? { lines: t.lineCount } : {}),
      ...(t?.headings?.length ? { headings: t.headings.map((h) => ({ line: h.line, text: h.text.slice(0, RAW_MAX) })) } : {}),
      ...(t || unmatchedConfirmations.length ? { skipped: [...(t?.skipped ?? []).filter((k) => !k.confirmed).map((k) => ({ line: k.line, ...clip(k.raw ?? k.text), reason: k.reason })), ...unmatchedConfirmations.map((k) => ({ line: k.line, ...clip(k.text), reason: k.reason }))] } : {}),
    });
  }
  return { outcomes: out, hash, duplicateOf: null, confirmed };
}

/**
 * Record a confirmation the person typed on the item it is about. It never changes the status.
 * @param {any} item @param {{at: string, source: string, line?: number, raw: string, why: string}} m
 */
/** A tracker marked the row closed: not a tester's confirmation, so a different event. */
function noteClosed(item, m) {
  log(item, { at: m.at, event: 'closed-in-tracker', source: m.source, note: `closed in tracker (${m.status || 'closed'})${m.line ? `, line ${m.line}` : ''}: ${m.raw}`.slice(0, RAW_MAX) });
}

function noteConfirmation(item, m) {
  log(item, { at: m.at, event: 'confirmed', source: m.source, note: `${m.why}${m.line ? ` (line ${m.line})` : ''}: ${m.raw}`.slice(0, RAW_MAX) });
}

/** A sentence with the list marker, trailing punctuation and emoji taken off, in lower case. */
export function confirmKey(text) {
  // a line over 20 000 characters is never folded (and never costs regex time); one over 400 is compared by its hash
  if (String(text).length > 20000) return '';
  const chars = Array.from(identityKey(String(text)).replace(/^\[[ xX✓✔]\]\s+/, '').trim().toLowerCase());
  const tail = /^(?:[\s.,;:!?…✓✔☑✅]|\uFE0F|\u200D|\p{Extended_Pictographic})$/u;
  let e = chars.length;
  while (e > 0 && tail.test(chars[e - 1])) e -= 1;
  const k = chars.slice(0, e).join('').trim();
  return k.length > 400 ? `#${createHash('sha1').update(k).digest('hex')}` : k;
}

/** The folded line, and the same with a closing "works now" / "fixed" taken off ("Login works now" is a reply to "Login"). */
export function confirmKeys(text) {
  const k = confirmKey(text);
  const bare = k.replace(/\s+(?:is |are |now )*(?:works?|working|fixed|done|sorted|resolved)(?:\s+(?:now|too|already|properly|fine))?$/, '').trim();
  return [...new Set([k, bare])].filter(Boolean);
}

/** The thing a confirmation line is about: "login works now" -> "login". */
export function confirmSubject(text) {
  const t = text
    .replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu, ' ')
    .replace(/~~/g, ' ')
    .replace(/\b(?:thanks|thank you|thx|cheers|ta|ty|now|works?|working|fixed|resolved|sorted|done|is|are|has been|have been)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t || text;
}

/**
 * Lines the user confirmed as working (a "Fixed:" section, a struck-through or ticked line): each is matched
 * against the ledger for display only. Nothing is re-raised and no status changes.
 * @param {any} doc @param {{line: number, text: string, closed?: boolean}[]} lines
 */
export function matchConfirmations(doc, lines) {
  if (lines.length === 0) return [];
  const index = new CandidateIndex(doc.items);
  const weights = buildWeights(doc.items.map((i) => i.text));
  return lines.map((l) => {
    const subject = confirmSubject(l.text);
    const top = rankCandidates(subject, index.query(subject, NEAR_LIMIT), { weights, minScore: 0.5, limit: 1 })[0];
    return { line: l.line, text: l.text, ...(l.closed ? { closed: true, status: l.status } : {}), match: top ? { id: top.item.id, status: top.item.status, score: top.score } : null };
  });
}

/** One-line reason shown next to a candidate. */
export function why(c) {
  const flags = c.blockers.filter((b) => /^(?:possible|different symbols)/.test(b));
  const floor = c.shared?.length > 0 && c.score < TRIAGE_THRESHOLD + 0.12;
  // A candidate that is only listed because of one shared rare word is weak evidence, but a reversal or over-correction label still shows.
  if (floor) return [...flags, `shares only: ${c.shared.slice(0, 3).join(', ')}`].join('; ');
  if (flags.length) return flags.join('; ');
  return c.blockers.join('; ');
}

/**
 * More candidates for an item than the 3 stored (for items whose right target was not listed).
 * @param {any} doc @param {any} item @param {number} [limit]
 */
export function moreCandidates(doc, item, limit = 10) {
  const others = doc.items.filter((i) => i.id !== item.id && !i.triage);
  const index = new CandidateIndex(doc.items);
  const weights = buildWeights(doc.items.map((i) => i.text));
  return rankCandidates(item.text, others, { weights, tags: item.tags, minScore: TRIAGE_THRESHOLD, limit, index }).map((c) => ({ id: c.item.id, score: c.score, text: c.item.text, status: c.item.status, why: why(c) }));
}

/**
 * Items awaiting triage, with their candidates resolved against the current ledger.
 * @param {any} doc
 */
export function pendingTriage(doc) {
  return doc.items
    .filter((i) => i.triage)
    .map((item) => ({
      item,
      candidates: item.triage.candidates
        .map((c) => ({ ...c, target: doc.items.find((x) => x.id === c.id) }))
        .filter((c) => c.target),
    }));
}

/**
 * Merge an item into another as a re-raise. Works on any item, so a duplicate spotted later (one
 * that was added without a "?") can be merged too. Safeguards: the target must not be waiting for
 * triage; the item being merged away must be a plain open item without a check unless `force`.
 * @param {any} doc @param {string} newIdInput @param {string} targetIdInput @param {string} at
 * @param {{force?: boolean}} [opts]
 */
export function linkItems(doc, newIdInput, targetIdInput, at, opts = {}) {
  const item = getItem(doc, newIdInput);
  const target = getItem(doc, targetIdInput);
  if (item.id === target.id) throw new UserError('cannot link an item to itself');
  if (target.triage) throw new UserError(`${target.id} is itself waiting for triage; decide it first ("fixledger new ${target.id}" or link it)`);
  if (!opts.force && (item.check || (item.status !== 'open' && !item.triage) || item.status === 'wontfix')) {
    throw new UserError(`${item.id} is ${item.status}${item.check ? ' and has a check' : ''}; merging it into ${target.id} would drop that. Remove the check or reopen it first, or pass --force if you are sure.`);
  }
  const extra = Math.max(0, (item.raised ?? 1) - 1);
  const willRegress = target.status === 'verified' && Boolean(target.check);
  // the line as the person typed it, and the whole linked item, so that `split --event` can bring it back exactly
  const typed = item.history?.find((h) => h.event === 'added')?.raw ?? item.triage?.original ?? item.text;
  const linked = structuredClone(item);
  // the reply under a quote of the target was already counted when it was added: linking it again is not a second report
  const replyTo = item.triage?.replyTo;
  if (replyTo && replyTo.id === target.id && target.history.some((h) => h.no === replyTo.no && h.event === 're-raised')) {
    const wasStatus = target.status;
    doc.items = doc.items.filter((i) => i.id !== item.id);
    doc.removed ??= [];
    doc.removed.push({ id: item.id, text: item.text, raw: typed, at, reason: `linked to ${target.id} (its reply under a quote, already counted as event #${replyTo.no})`, item: linked });
    return { target, wasStatus, removed: item, willRegress: false, eventNo: replyTo.no };
  }
  const wasStatus = applyReraise(target, { text: item.text, detail: item.detail, tags: item.tags, raw: typed, source: item.source, at, extra, aliases: item.aliases ?? [], linked });
  doc.items = doc.items.filter((i) => i.id !== item.id);
  doc.removed ??= [];
  doc.removed.push({ id: item.id, text: item.text, raw: typed, at, reason: `linked to ${target.id}`, item: linked });
  return { target, wasStatus, removed: item, willRegress, eventNo: target.history.at(-1)?.no };
}

/**
 * Undo a wrong merge: `line` was recorded under `idInput` as a repeat (by `add` or `link`) but is a different
 * request. It becomes an item of its own, the raise count and the alias are taken back, a status change that
 * the merge caused is undone, and the wording is remembered so that adding it again does not merge it again.
 * @param {any} doc @param {string} idInput @param {string} line @param {string} at
 */
export function splitItem(doc, idInput, line, at, opts = {}) {
  const item = getItem(doc, idInput);
  const strip = (note) => String(note ?? '').replace(/^.*?(?:time|list \(line \d+\)): /s, '');
  /** @type {any} */
  let ev;
  /** @type {string|undefined} */
  let alias;
  if (opts.event !== undefined) {
    ev = item.history.find((h) => h.no === opts.event && (h.event === 're-raised' || h.event === 'repeated'));
    if (!ev) {
      const known = item.history.filter((h) => h.no !== undefined).map((h) => `#${h.no}`).join(', ');
      throw new UserError(`${item.id} has no merged wording numbered #${opts.event}${known ? ` (numbered: ${known}; "fixledger show ${item.id}" lists them)` : ' (it has no merged wordings)'}.`);
    }
  } else {
    const want = identityKey(line ?? '');
    if (want === '') throw new UserError('split needs the wording to split off: --event <number> from "fixledger show", or the wording itself');
    ev = [...item.history].reverse().find((h) => (h.event === 're-raised' || h.event === 'repeated') && identityKey(strip(h.note)) === want);
    alias = (item.aliases ?? []).find((a) => identityKey(a) === want);
    if (!ev && !alias) {
      const known = [item.text, ...(item.aliases ?? [])].map((t) => `"${t}"`).join(', ');
      if (identityKey(item.text) === want) throw new UserError(`"${line}" is the wording ${item.id} was created with, not a later merge. Nothing to split.`);
      throw new UserError(`${item.id} has no merged wording like "${line}". Wordings recorded for it: ${known}.`);
    }
  }
  const text = ev && !alias ? (ev.linked?.text ?? strip(ev.note)) : (alias ?? strip(ev?.note));
  const key = identityKey(text);
  const before = snap(item, true);
  if (alias) item.aliases = item.aliases.filter((a) => a !== alias);
  if (ev && !alias && item.aliases?.length && !ev.added) {
    const a = item.aliases.find((x) => identityKey(x) === key);
    if (a) item.aliases = item.aliases.filter((x) => x !== a);
  }
  if (ev) {
    const pos = item.history.indexOf(ev);
    const later = item.history.slice(pos + 1);
    item.history = item.history.filter((h) => h !== ev);
    if (ev.event === 're-raised') {
      // Take back exactly what that event added: its raise count (a link brings the linked item's whole count), its
      // aliases and its detail lines; wordings the alias limit pushed out come back.
      const by = ev.added?.raised ?? 1;
      item.raised = Math.max(1, item.raised - by);
      if (ev.added) {
        const gone = new Set(ev.added.aliases ?? []);
        const kept = (item.aliases ?? []).filter((a) => !gone.has(a));
        const back = (ev.added.dropped ?? []).filter((a) => !kept.includes(a));
        item.aliases = [...back, ...kept].slice(-MAX_ALIASES);
        const goneDetail = new Set(ev.added.detail ?? []);
        item.detail = item.detail.filter((d) => !goneDetail.has(d));
      }
      if (item.aliases?.length === 0) delete item.aliases;
      // Put the item back exactly as it was before that repeat, unless something later has changed it for its own reasons:
      // another repeat or a new claim keeps the current state, a failing check still shows as failing.
      const moved = later.some((h) => h.event === 're-raised' || h.event === 'claimed' || h.event === 'wontfix');
      const was = ev.before ?? ev.was ?? (ev.from ? { status: ev.from } : null);
      if (was && !moved && item.status !== 'wontfix') {
        const failed = item.lastCheck?.outcome === 'fail' && later.some((h) => h.build && h.build === item.lastCheck.build);
        const back = failed ? afterCheck(was.status, 'fail') : was.status;
        if (back !== item.status) log(item, { at, event: 'restored', from: item.status, to: back, before, note: `split: the repeat of "${text}" was a different request` });
        item.status = back;
        if (was.reported) item.reported = true;
        else delete item.reported;
        if (was.suspect) item.suspect = true;
        else delete item.suspect;
      } else if (!item.history.some((h) => h.event === 're-raised')) {
        // nothing is raised again any more, so nothing is "re-raised while its check passed": no marker either
        delete item.suspect;
        delete item.reported;
      }
    }
  }
  const linked = ev?.linked;
  const fresh = linked
    ? {
        ...structuredClone(linked),
        id: formatId(doc.nextId++),
        created: linked.created,
        // two requests a person has told apart never merge into each other automatically
        notSame: [...new Set([item.text, ...(item.aliases ?? [])].map(identityKey))].filter((k) => k !== key),
        history: [...(linked.history ?? []), { at, event: 'restored', source: ev?.source ?? item.source, note: `split from ${item.id}: it had been linked there as a repeat (was ${linked.id}); a different request` }],
      }
    : {
        id: formatId(doc.nextId++),
        text,
        detail: [],
        // only the tags it was raised under, never the original's
        tags: [...new Set(ev?.tags ?? [])],
        source: ev?.source ?? item.source,
        created: at,
        status: 'open',
        raised: 1,
        // two requests a person has told apart never merge into each other automatically
        notSame: [...new Set([item.text, ...(item.aliases ?? [])].map(identityKey))].filter((k) => k !== key),
        history: [{ at, event: 'added', source: ev?.source ?? item.source, ...(ev?.raw ? { raw: ev.raw } : {}), note: `split from ${item.id}: a different request` }],
      };
  delete fresh.triage;
  // the id the linked item had is not lost: its entry in `removed` says where it came back
  if (linked) for (const r of doc.removed ?? []) if (r.id === linked.id && !r.restoredAs) r.restoredAs = fresh.id;
  item.notSame = [...new Set([...(item.notSame ?? []), key])].filter((k) => k !== identityKey(item.text));
  doc.items.push(fresh);
  log(item, { at, event: 'split', before, note: `"${text}" split off as ${fresh.id}`.slice(0, 300) });
  return { item, fresh };
}

/**
 * Confirm a triage item is a distinct request.
 * @param {any} doc @param {string} idInput @param {string} at
 */
export function confirmNew(doc, idInput, at) {
  const item = getItem(doc, idInput);
  if (!item.triage) throw new UserError(`${item.id} is not waiting for triage`);
  const before = snap(item);
  delete item.triage;
  log(item, { at, event: 'triaged', before, note: 'confirmed as a distinct request' });
  return item;
}

/**
 * Remove items that should never have been items (parse junk). Recorded in `removed`.
 * @param {any} doc @param {string[]} ids @param {{at: string, reason?: string, dryRun?: boolean}} opts
 */
export function removeItems(doc, ids, opts) {
  const items = ids.map((id) => getItem(doc, id));
  // An item with sub-items can hold requests ("1. Orders page" with three lettered requests under it).
  // Deleting it would delete them, so it needs --force, and they are kept in the "removed" list.
  const withDetail = items.filter((i) => i.detail?.length);
  if (withDetail.length && !opts.force) {
    const shown = withDetail.map((i) => `${i.id} "${i.text}" has ${i.detail.length} detail line${i.detail.length === 1 ? '' : 's'}, which would be deleted with it:\n${i.detail.map((d) => `      ${d.trim()}`).join('\n')}`);
    throw new UserError(`${shown.join('\n    ')}\n    If they are not requests, run it again with --force. If they are, keep the item (or add each line as its own item).`);
  }
  if (opts.dryRun) return items;
  const gone = new Set(items.map((i) => i.id));
  doc.items = doc.items.filter((i) => !gone.has(i.id));
  doc.removed ??= [];
  for (const it of items) doc.removed.push({ id: it.id, text: it.text, raw: it.history?.find((h) => h.event === 'added')?.raw ?? it.triage?.original ?? it.text, at: opts.at, reason: opts.reason?.trim() || 'removed by hand', ...(it.detail?.length ? { detail: it.detail } : {}), item: structuredClone(it) });
  return items;
}

// ---------------------------------------------------------------- check / claim / wontfix / reopen

/**
 * Attach (or replace) a check.
 * @param {any} doc @param {string} idInput @param {any} check @param {string} at @param {{force?: boolean, add?: boolean}} [opts]
 */
export function setCheck(doc, idInput, check, at, opts = {}) {
  const problem = checkProblem(check);
  if (problem) throw new UserError(problem);
  const item = getItem(doc, idInput);
  let replaced = Boolean(item.check);
  if (replaced && opts.add) {
    // keep the old check and require the new one as well
    check = { type: 'all', checks: [...(item.check.type === 'all' ? item.check.checks : [item.check]), check] };
    const p = checkProblem(check);
    if (p) throw new UserError(p);
    replaced = false;
  } else if (replaced && !opts.force) {
    throw new UserError(`${item.id} already has a check (${describeCheck(item.check)}). Add a second one that must also pass with --add, or replace it with --force. A "*" re-raise marker is only cleared by "fixledger check ${item.id} --confirm".`);
  }
  const before = snap(item, true);
  item.check = check;
  delete item.lastCheck;
  const to = afterCheckSet(item.status);
  log(item, { at, event: replaced ? 'check-replaced' : 'check-set', before, note: describeCheck(check).slice(0, 300), ...(to !== item.status ? { from: item.status, to } : {}) });
  item.status = to;
  return { item, replaced };
}

/** @param {any} doc @param {string} idInput @param {string} at */
export function removeCheck(doc, idInput, at) {
  const item = getItem(doc, idInput);
  if (!item.check) throw new UserError(`${item.id} has no check`);
  const before = snap(item, true);
  delete item.check;
  delete item.lastCheck;
  const to = afterCheckRemoved(item.status);
  log(item, { at, event: 'check-removed', before, ...(to !== item.status ? { from: item.status, to } : {}) });
  item.status = to;
  return item;
}

/**
 * @param {any} doc @param {string} idInput
 * @param {{at: string, note?: string, commit?: string|null, dirty?: boolean|null}} opts
 */
export function claim(doc, idInput, opts) {
  const item = getItem(doc, idInput);
  if (item.status === 'wontfix') throw new UserError(`${item.id} is wontfix; run "fixledger reopen ${item.id}" first`);
  const to = afterClaim(item.status, Boolean(item.check));
  const noop = item.status === 'verified';
  const commit = opts.commit ? `${opts.commit}${opts.dirty ? ' (+uncommitted changes)' : ''}` : undefined;
  log(item, { at: opts.at, event: 'claimed', before: snap(item), ...(opts.note ? { note: opts.note } : {}), ...(commit ? { commit } : {}), ...(!noop && to !== item.status ? { from: item.status, to } : {}) });
  item.status = to;
  return { item, noop };
}

/** @param {any} doc @param {string} idInput @param {string} reason @param {string} at */
export function wontfix(doc, idInput, reason, at) {
  if (!reason || !reason.trim()) throw new UserError('wontfix needs a reason: --reason "..."');
  const item = getItem(doc, idInput);
  const before = snap(item);
  item.wontfixReason = reason.trim();
  setStatus(item, 'wontfix', at, 'wontfix', { note: reason.trim(), before });
  return item;
}

/**
 * The user asked for the opposite of an earlier item ("remove the round-end sound"): close the old one
 * as superseded by the new one, in the user's own words, so it stops failing every build.
 * @param {any} doc @param {string} newIdInput @param {string} oldIdInput @param {string} at
 */
export function supersede(doc, newIdInput, oldIdInput, at) {
  const fresh = getItem(doc, newIdInput);
  const old = getItem(doc, oldIdInput);
  if (fresh.id === old.id) throw new UserError('cannot supersede an item with itself');
  if (old.triage) throw new UserError(`${old.id} is waiting for triage; decide it first ("fixledger new ${old.id}")`);
  const reason = `superseded by ${fresh.id}, the user's later request: "${fresh.text.replace(/\s+/g, ' ').slice(0, 160)}"`;
  const beforeOld = snap(old);
  const beforeFresh = snap(fresh);
  old.wontfixReason = reason;
  old.supersededBy = fresh.id;
  setStatus(old, 'wontfix', at, 'superseded', { note: reason.slice(0, 250), before: beforeOld });
  if (fresh.triage) {
    delete fresh.triage;
    log(fresh, { at, event: 'triaged', before: beforeFresh, note: `confirmed as a request that supersedes ${old.id}` });
  }
  return { old, fresh };
}

/**
 * The user withdrew an earlier request ("don't bother with X"). Records their own words as the reason.
 * `fromId` is the item that holds the withdrawal message itself; it is removed, since it is not work.
 * @param {any} doc @param {string} idInput @param {string} quote @param {string} at @param {string} [fromId]
 */
export function withdraw(doc, idInput, quote, at, fromId) {
  const item = getItem(doc, idInput);
  const from = fromId ? getItem(doc, fromId) : null;
  const words = (quote ?? from?.text ?? '').replace(/\s+/g, ' ').trim();
  if (words.length < 3) throw new UserError('withdraw needs the user\'s own words: --quote "<what they said>"');
  if (from && from.id === item.id) throw new UserError('an item cannot withdraw itself');
  if (item.triage) throw new UserError(`${item.id} is waiting for triage; decide it first ("fixledger new ${item.id}")`);
  const reason = `withdrawn by the user: "${words.slice(0, 200)}"`;
  const before = snap(item);
  item.wontfixReason = reason;
  setStatus(item, 'wontfix', at, 'withdrawn', { note: reason.slice(0, 250), before });
  if (from) {
    doc.items = doc.items.filter((i) => i.id !== from.id);
    doc.removed ??= [];
    doc.removed.push({ id: from.id, text: from.text, raw: from.history?.find((h) => h.event === 'added')?.raw ?? from.triage?.original ?? from.text, item: structuredClone(from), at, reason: `recorded as the withdrawal of ${item.id}` });
  }
  return { item, from };
}

/** @param {any} doc @param {string} idInput @param {string} at @param {string} [note] */
export function reopen(doc, idInput, at, note) {
  const item = getItem(doc, idInput);
  if (item.status === 'open') throw new UserError(`${item.id} is already open`);
  const before = snap(item);
  delete item.wontfixReason;
  delete item.supersededBy;
  setStatus(item, 'open', at, 'reopened', { ...(note ? { note } : {}), before });
  return item;
}

// ---------------------------------------------------------------- verify

/**
 * @param {any} doc
 * @param {string[]|undefined} only item ids and/or statuses
 */
export function selectItems(doc, only) {
  if (!only || only.length === 0) return doc.items;
  const ids = new Set();
  const statuses = new Set();
  for (const tok of only.flatMap((o) => o.split(',')).map((s) => s.trim()).filter(Boolean)) {
    if (/^(fb-?)?\d+$/i.test(tok)) {
      const id = normaliseId(tok);
      if (!doc.items.some((i) => i.id === id)) throw new UserError(`--only: no item ${id}`);
      ids.add(id);
    } else if (STATUSES.includes(tok.toLowerCase())) statuses.add(tok.toLowerCase());
    else throw new UserError(`--only: "${tok}" is neither an item id nor a status (${STATUSES.join(', ')})`);
  }
  return doc.items.filter((i) => ids.has(i.id) || statuses.has(i.status));
}

/**
 * Counts by status, plus suspect.
 * @param {any} doc
 */
export function summarize(doc) {
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0]));
  let suspect = 0;
  let triage = 0;
  let openNoCheck = 0;
  for (const it of doc.items) {
    counts[it.status] += 1;
    if (it.suspect && it.status !== 'wontfix') suspect += 1;
    if (it.triage) triage += 1;
    if (it.status === 'open' && !it.check) openNoCheck += 1;
  }
  return { ...counts, suspect, triage, openNoCheck, total: doc.items.length };
}

/**
 * @typedef {{id: string, outcome: 'pass'|'fail'|'skip'|'none', detail: string, output?: string, from: string, to: string, check?: string}} VerifyResult
 */

/**
 * Run every check (or the --only subset), update statuses, record the build.
 * @param {any} doc
 * @param {{
 *   root: string, build: string, at: string, only?: string[], timeoutS?: number,
 *   verbose?: boolean, dryRun?: boolean, log?: (line: string) => void,
 *   onResult?: (r: VerifyResult) => void, env?: NodeJS.ProcessEnv
 * }} opts
 */
export async function verify(doc, opts) {
  const selected = selectItems(doc, opts.only);
  /** @type {VerifyResult[]} */
  const results = [];
  const newlyRegressed = [];
  const skipped = [];
  for (const item of selected) {
    if (item.status === 'wontfix') continue;
    const before = snap(item);
    if (!item.check) {
      // claimed without a check can never be "done"
      const to = item.status === 'claimed' ? 'unchecked' : item.status;
      const from = item.status;
      if (!opts.dryRun && to !== from) setStatus(item, to, opts.at, 'unchecked', { build: opts.build, before });
      const r = { id: item.id, outcome: /** @type {const} */ ('none'), detail: 'no check', from, to: opts.dryRun ? from : to };
      results.push(r);
      opts.onResult?.(r);
      continue;
    }
    if (opts.dryRun) {
      const r = { id: item.id, outcome: /** @type {const} */ ('none'), detail: 'dry run, not executed', from: item.status, to: item.status, check: describeCheck(item.check) };
      results.push(r);
      opts.onResult?.(r);
      continue;
    }
    const res = await runCheck(item.check, {
      root: opts.root,
      timeoutS: opts.timeoutS,
      env: { ...opts.env, FIXLEDGER_ITEM: item.id, FIXLEDGER_BUILD: opts.build },
      log: opts.verbose ? opts.log : undefined,
    });
    res.detail = redact(res.detail);
    // a sweep written before the last claim cannot prove that fix
    if (res.reportAt) {
      const claimedAt = [...item.history].reverse().find((h) => h.event === 'claimed')?.at;
      if (claimedAt && Date.parse(res.reportAt) < Date.parse(claimedAt)) res.detail = `WARNING: the screensweep report is older than the last claim (${claimedAt.slice(0, 16).replace('T', ' ')} UTC), run screensweep again. ${res.detail}`;
    }
    const from = item.status;
    let to = afterCheck(from, res.outcome);
    // A human raised this item again after it passed: a passing check alone does not undo that. It
    // needs a new claim (after a fix) before it counts as verified again.
    if (from === 'open' && item.suspect && res.outcome === 'pass') {
      to = 'open';
      res.detail = `${res.detail} (still open: raised again, needs a new claim)`;
    }
    // Reported broken by the user after it was verified: a failing check confirms it (a new regression);
    // a passing check means the check and the user disagree, which is the one case where the check may be wrong.
    let reportedFail = false;
    if (from === 'regressed' && item.reported && res.outcome !== 'skip') {
      delete item.reported;
      if (res.outcome === 'fail') {
        reportedFail = true;
        res.detail = `${res.detail} (confirmed: reported broken and the check fails)`;
      }
      else {
        to = 'open';
        item.suspect = true;
        res.detail = `check passes but you reported it broken: the check may be testing the wrong thing (${res.detail}; still open, needs a new claim)`;
      }
    }
    item.lastCheck = { build: opts.build, outcome: res.outcome, detail: res.detail.slice(0, 300) };
    if (res.outcome === 'pass') item.verifiedBuild = opts.build;
    if (to !== from) {
      setStatus(item, to, opts.at, res.outcome === 'pass' ? 'verified' : to === 'regressed' ? 'regressed' : 'failed', { build: opts.build, note: res.detail.slice(0, 200), before });
    }
    if ((from === 'verified' && to === 'regressed') || reportedFail) newlyRegressed.push(item.id);
    if (res.outcome === 'skip') skipped.push(item.id);
    const r = { id: item.id, outcome: res.outcome, detail: res.detail, output: res.output, from, to, check: describeCheck(item.check) };
    results.push(r);
    opts.onResult?.(r);
  }

  const summary = summarize(doc);
  if (!opts.only?.length && !opts.dryRun) {
    const record = {
      label: opts.build,
      at: opts.at,
      verified: summary.verified,
      failing: summary.failing,
      regressed: summary.regressed,
      unchecked: summary.unchecked,
      claimed: summary.claimed,
      open: summary.open,
      wontfix: summary.wontfix,
      suspect: summary.suspect,
      newlyRegressed,
      skipped,
    };
    const idx = doc.builds.findIndex((b) => b.label === opts.build);
    if (idx >= 0) {
      record.newlyRegressed = [...new Set([...(doc.builds[idx].newlyRegressed ?? []), ...newlyRegressed])];
      doc.builds[idx] = record;
    } else doc.builds.push(record);
  }
  return { results, summary, newlyRegressed, skipped };
}

/**
 * Whether a verify run should fail CI.
 * @param {ReturnType<typeof summarize>} summary
 * @param {{skipped: string[]}} run
 * @param {{allowSkips?: boolean, allowUnchecked?: boolean}} [opts]
 */
export function ciFailures(summary, run, opts = {}) {
  /** @type {string[]} */
  const reasons = [];
  if (summary.regressed) reasons.push(`${summary.regressed} regressed`);
  if (summary.failing) reasons.push(`${summary.failing} failing`);
  if (summary.unchecked) reasons.push(`${summary.unchecked} claimed without a check`);
  if (summary.suspect) reasons.push(`${summary.suspect} verified but re-raised`);
  if (summary.triage) reasons.push(`${summary.triage} need triage ("fixledger triage")`);
  if (!opts.allowUnchecked && summary.openNoCheck) reasons.push(`${summary.openNoCheck} open without a check`);
  if (!opts.allowSkips && run.skipped.length) reasons.push(`${run.skipped.length} check(s) could not run (skipped)`);
  return reasons;
}
