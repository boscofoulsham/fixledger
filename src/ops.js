// Core operations on a ledger document. No I/O except running checks in verify().

import { runCheck, checkProblem, describeCheck, redact } from './checks.js';
import { createHash } from 'node:crypto';
import { AUTO_THRESHOLD, CandidateIndex, MAX_CANDIDATES, TRIAGE_THRESHOLD, buildWeights, normalise, rankCandidates } from './match.js';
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
  if (!item) throw new UserError(`no item ${id} in the ledger (see "fixledger list")`);
  return item;
}

/** @param {any} item @param {HistoryEntry} entry */
function log(item, entry) {
  item.history.push(entry);
}

/** @param {any} item @param {string} to @param {string} at @param {string} event @param {Partial<HistoryEntry>} [extra] */
function setStatus(item, to, at, event, extra = {}) {
  const from = item.status;
  item.status = to;
  log(item, { at, event, ...extra, ...(from !== to ? { from, to } : {}) });
}

// ---------------------------------------------------------------- add

/**
 * @typedef {{
 *   action: 'added'|'re-raised'|'needs-triage'|'already-imported'|'merged'|'confirmed',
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

const MAX_ALIASES = 6;
/** Once a ledger holds more than twice this many items, one new item is compared with the best-sharing 80 only. */
const NEAR_LIMIT = 80;
/** A triage candidate this close, with nothing but a negation against it, is reported as a likely repeat at add time. */
const LIKELY_SCORE = 0.8;
/** An earlier item of the same list is a triage candidate from this score up (or through a rare shared word). */
const BATCH_CANDIDATE_SCORE = 0.65;

/**
 * Record that the human raised an existing item again.
 * @param {any} item @param {{text: string, detail?: string[], source: string, at: string}} m
 */
export function applyReraise(item, m) {
  const wasStatus = item.status;
  item.raised += 1;
  item.aliases ??= [];
  if (m.text !== item.text && !item.aliases.includes(m.text)) item.aliases.push(m.text);
  if (item.aliases.length > MAX_ALIASES) item.aliases = item.aliases.slice(-MAX_ALIASES);
  for (const d of m.detail ?? []) if (!item.detail.includes(d)) item.detail.push(d);
  // A verified item the user says is broken again is "regressed (reported)": the user's word is the
  // evidence until `verify` runs its check (which then confirms it, or shows the check passes).
  const reported = wasStatus === 'verified' && Boolean(item.check);
  const next = reported ? 'regressed' : afterReraise(wasStatus);
  if (reported) item.reported = true;
  else if (wasStatus === 'verified' || (wasStatus === 'claimed' && item.check)) item.suspect = true;
  log(item, { at: m.at, event: 're-raised', source: m.source, note: `${reported ? 'reported broken, ' : ''}raised ${ordinal(item.raised)} time: ${m.text}`.slice(0, 300), ...(next !== wasStatus ? { from: wasStatus, to: next } : {}) });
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

/**
 * Add parsed items to the ledger. Items identical to an existing item (same words in the same order, after
 * case, punctuation and emoji are folded) are recorded as re-raised; everything with a plausible candidate is
 * added and flagged for triage (`item.triage`); the rest are added as new. A paste that is byte-identical to one
 * imported earlier the same day is not imported again (a double paste); anything else is processed, so "Still
 * broken:" above the same items, or the same message on a later day, records the repeat.
 * Mutates `doc` unless `dryRun`.
 * @param {any} doc
 * @param {import('./parser.js').ParsedItem[]} parsed
 * @param {{source: string, at: string, dryRun?: boolean, extraTags?: string[], reimport?: boolean, rawText?: string, confirmed?: {line: number, text: string}[], autoThreshold?: number, triageThreshold?: number}} opts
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
  for (const p of parsed) {
    const tags = [...new Set([...p.tags, ...(opts.extraTags ?? [])])];
    const near = index.query(p.text, NEAR_LIMIT);
    // A line under a bare "Done" or "Sorted" heading confirms an item that is already tracked; it never changes a status.
    // If it matches nothing it stays an ordinary, flagged item: it may be a request.
    if (p.confirmUnder) {
      const hit = rankCandidates(confirmSubject(p.text), near.filter((i) => !batchIds.has(i.id)), { weights, minScore: 0.5, limit: 1 })[0];
      if (hit) {
        out.push({ action: 'confirmed', id: hit.item.id, text: p.text, score: hit.score, status: hit.item.status, message: `${hit.item.id} confirmed working by the user (under "${p.confirmUnder}"); no status change` });
        continue;
      }
    }
    const batch = near.filter((i) => batchIds.has(i.id));
    const inBatch = rankCandidates(p.text, batch, { weights, tags, minScore: opts.triageThreshold ?? TRIAGE_THRESHOLD, limit: 1 })[0];
    if (inBatch?.auto && !p.unsure) {
      out.push({ action: 'merged', id: inBatch.item.id, text: p.text, matchedText: inBatch.item.text, score: inBatch.score, message: `${inBatch.item.id} duplicate within this list, merged` });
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
    const top = ranked[0];
    if (!p.unsure && top?.auto && top.score >= (opts.autoThreshold ?? AUTO_THRESHOLD)) {
      const item = top.item;
      const wasStatus = applyReraise(item, { text: p.text, detail: p.detail, source: opts.source, at: opts.at });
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
    const candidates = ranked.slice(0, MAX_CANDIDATES);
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
      history: [{ at: opts.at, event: 'added', source: opts.source }],
    };
    if (candidates.length || p.unsure) item.triage = { at: opts.at, candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, why: whyOf(c) })), ...(p.unsure ? { unsure: p.unsure, original: p.original ?? p.text } : {}) };
    work.items.push(item);
    index.add(item);
    if (candidates.length || p.unsure) {
      const lead = candidates[0];
      const likely = !p.unsure && lead && lead.score >= LIKELY_SCORE && lead.blockers.every((b) => /^negation/.test(b)) ? { id: lead.item.id, score: lead.score, raised: (lead.item.raised ?? 1) + 1, status: lead.item.status } : undefined;
      out.push({
        action: 'needs-triage',
        ...(p.unsure ? { unsure: p.unsure } : {}),
        ...(likely ? { likely } : {}),
        id,
        text: p.text,
        status: 'open',
        candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, text: c.item.text, blockers: c.blockers, shared: c.shared, why: whyOf(c) })),
        message: `${id} added; needs triage: might be a re-raise of ${candidates.map((c) => c.item.id).join(', ')}`,
      });
    } else out.push({ action: 'added', id, text: p.text, status: 'open', message: `${id} added` });
  }
  if (!opts.dryRun) work.imports.push({ hash, at: opts.at, source: opts.source, items: parsed.length });
  return { outcomes: out, hash, duplicateOf: null, confirmed };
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
 * @param {any} doc @param {{line: number, text: string}[]} lines
 */
export function matchConfirmations(doc, lines) {
  if (lines.length === 0) return [];
  const index = new CandidateIndex(doc.items);
  const weights = buildWeights(doc.items.map((i) => i.text));
  return lines.map((l) => {
    const subject = confirmSubject(l.text);
    const top = rankCandidates(subject, index.query(subject, NEAR_LIMIT), { weights, minScore: 0.5, limit: 1 })[0];
    return { line: l.line, text: l.text, match: top ? { id: top.item.id, status: top.item.status, score: top.score } : null };
  });
}

/** One-line reason shown next to a candidate. */
export function why(c) {
  const flags = c.blockers.filter((b) => /^possible/.test(b));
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
  const wasStatus = applyReraise(target, { text: item.text, detail: item.detail, source: item.source, at });
  target.raised += extra;
  for (const a of item.aliases ?? []) if (a !== target.text && !target.aliases.includes(a)) target.aliases.push(a);
  doc.items = doc.items.filter((i) => i.id !== item.id);
  doc.removed ??= [];
  doc.removed.push({ id: item.id, text: item.text, at, reason: `linked to ${target.id}` });
  return { target, wasStatus, removed: item };
}

/**
 * Confirm a triage item is a distinct request.
 * @param {any} doc @param {string} idInput @param {string} at
 */
export function confirmNew(doc, idInput, at) {
  const item = getItem(doc, idInput);
  if (!item.triage) throw new UserError(`${item.id} is not waiting for triage`);
  delete item.triage;
  log(item, { at, event: 'triaged', note: 'confirmed as a distinct request' });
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
  for (const it of items) doc.removed.push({ id: it.id, text: it.text, at: opts.at, reason: opts.reason?.trim() || 'removed by hand', ...(it.detail?.length ? { detail: it.detail } : {}) });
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
  item.check = check;
  delete item.lastCheck;
  const to = afterCheckSet(item.status);
  log(item, { at, event: replaced ? 'check-replaced' : 'check-set', note: describeCheck(check).slice(0, 300), ...(to !== item.status ? { from: item.status, to } : {}) });
  item.status = to;
  return { item, replaced };
}

/** @param {any} doc @param {string} idInput @param {string} at */
export function removeCheck(doc, idInput, at) {
  const item = getItem(doc, idInput);
  if (!item.check) throw new UserError(`${item.id} has no check`);
  delete item.check;
  delete item.lastCheck;
  const to = afterCheckRemoved(item.status);
  log(item, { at, event: 'check-removed', ...(to !== item.status ? { from: item.status, to } : {}) });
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
  log(item, { at: opts.at, event: 'claimed', ...(opts.note ? { note: opts.note } : {}), ...(commit ? { commit } : {}), ...(!noop && to !== item.status ? { from: item.status, to } : {}) });
  item.status = to;
  return { item, noop };
}

/** @param {any} doc @param {string} idInput @param {string} reason @param {string} at */
export function wontfix(doc, idInput, reason, at) {
  if (!reason || !reason.trim()) throw new UserError('wontfix needs a reason: --reason "..."');
  const item = getItem(doc, idInput);
  item.wontfixReason = reason.trim();
  setStatus(item, 'wontfix', at, 'wontfix', { note: reason.trim() });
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
  old.wontfixReason = reason;
  old.supersededBy = fresh.id;
  setStatus(old, 'wontfix', at, 'superseded', { note: reason.slice(0, 250) });
  if (fresh.triage) {
    delete fresh.triage;
    log(fresh, { at, event: 'triaged', note: `confirmed as a request that supersedes ${old.id}` });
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
  item.wontfixReason = reason;
  setStatus(item, 'wontfix', at, 'withdrawn', { note: reason.slice(0, 250) });
  if (from) {
    doc.items = doc.items.filter((i) => i.id !== from.id);
    doc.removed ??= [];
    doc.removed.push({ id: from.id, text: from.text, at, reason: `recorded as the withdrawal of ${item.id}` });
  }
  return { item, from };
}

/** @param {any} doc @param {string} idInput @param {string} at @param {string} [note] */
export function reopen(doc, idInput, at, note) {
  const item = getItem(doc, idInput);
  if (item.status === 'open') throw new UserError(`${item.id} is already open`);
  delete item.wontfixReason;
  delete item.supersededBy;
  setStatus(item, 'open', at, 'reopened', note ? { note } : {});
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
    if (!item.check) {
      // claimed without a check can never be "done"
      const to = item.status === 'claimed' ? 'unchecked' : item.status;
      const from = item.status;
      if (!opts.dryRun && to !== from) setStatus(item, to, opts.at, 'unchecked', { build: opts.build });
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
      setStatus(item, to, opts.at, res.outcome === 'pass' ? 'verified' : to === 'regressed' ? 'regressed' : 'failed', { build: opts.build, note: res.detail.slice(0, 200) });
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
