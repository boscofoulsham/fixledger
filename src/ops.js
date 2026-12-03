// Core operations on a ledger document. No I/O except running checks in verify().

import { runCheck, checkProblem, describeCheck, redact } from './checks.js';
import { createHash } from 'node:crypto';
import { AUTO_THRESHOLD, CandidateIndex, MAX_CANDIDATES, TRIAGE_THRESHOLD, buildWeights, rankCandidates } from './match.js';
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
 *   action: 'added'|'re-raised'|'needs-triage'|'already-imported'|'merged',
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
      return item.check ? 'it was marked verified, so its check may be too weak' : 'it was marked verified';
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
  const next = afterReraise(wasStatus);
  if (wasStatus === 'verified' || (wasStatus === 'claimed' && item.check)) item.suspect = true;
  log(item, { at: m.at, event: 're-raised', source: m.source, note: `raised ${ordinal(item.raised)} time: ${m.text}`.slice(0, 300), ...(next !== wasStatus ? { from: wasStatus, to: next } : {}) });
  item.status = next;
  return wasStatus;
}

/** Stable hash of a parsed list, whitespace- and case-insensitive. */
export function listHash(parsed) {
  const body = parsed.map((p) => `${p.text.toLowerCase().replace(/\s+/g, ' ')}\u0001${p.detail.join('\u0002').toLowerCase()}`).join('\n');
  return createHash('sha256').update(body).digest('hex').slice(0, 20);
}

/**
 * Add parsed items to the ledger. Items that match an existing item with high confidence are
 * recorded as re-raised; items with plausible candidates are added and flagged for triage
 * (`item.triage`); the rest are added as new. The same list (by content) is never imported twice.
 * Mutates `doc` unless `dryRun`.
 * @param {any} doc
 * @param {import('./parser.js').ParsedItem[]} parsed
 * @param {{source: string, at: string, dryRun?: boolean, extraTags?: string[], reimport?: boolean, autoThreshold?: number, triageThreshold?: number}} opts
 * @returns {{outcomes: AddOutcome[], hash: string, duplicateOf: any|null}}
 */
export function addItems(doc, parsed, opts) {
  const work = opts.dryRun ? structuredClone(doc) : doc;
  work.imports ??= [];
  const hash = listHash(parsed);
  const prior = work.imports.find((i) => i.hash === hash);
  if (prior && !opts.reimport) {
    return {
      hash,
      duplicateOf: prior,
      outcomes: parsed.map((p) => ({ action: /** @type {const} */ ('already-imported'), id: '', text: p.text, message: `already imported (this exact list was added as "${prior.source}" at ${prior.at})` })),
    };
  }
  const weights = buildWeights([...work.items.map((i) => i.text), ...parsed.map((p) => p.text)]);
  const index = new CandidateIndex(work.items);
  /** @type {AddOutcome[]} */
  const out = [];
  const batchIds = new Set();
  for (const p of parsed) {
    const tags = [...new Set([...p.tags, ...(opts.extraTags ?? [])])];
    const near = index.query(p.text, NEAR_LIMIT);
    const batch = near.filter((i) => batchIds.has(i.id));
    const inBatch = rankCandidates(p.text, batch, { weights, tags, minScore: opts.triageThreshold ?? TRIAGE_THRESHOLD, limit: 1 })[0];
    if (inBatch?.auto) {
      out.push({ action: 'merged', id: inBatch.item.id, text: p.text, matchedText: inBatch.item.text, score: inBatch.score, message: `${inBatch.item.id} duplicate within this list, merged` });
      continue;
    }
    const pool = near.filter((i) => !batchIds.has(i.id));
    const ranked = rankCandidates(p.text, pool, { weights, tags, minScore: opts.triageThreshold ?? TRIAGE_THRESHOLD, index });
    const top = ranked[0];
    if (top?.auto && top.score >= (opts.autoThreshold ?? AUTO_THRESHOLD)) {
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
    if (candidates.length) item.triage = { at: opts.at, candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, why: why(c) })) };
    work.items.push(item);
    index.add(item);
    if (candidates.length) {
      out.push({
        action: 'needs-triage',
        id,
        text: p.text,
        status: 'open',
        candidates: candidates.map((c) => ({ id: c.item.id, score: c.score, text: c.item.text, blockers: c.blockers, shared: c.shared, why: why(c) })),
        message: `${id} added; needs triage: might be a re-raise of ${candidates.map((c) => c.item.id).join(', ')}`,
      });
    } else out.push({ action: 'added', id, text: p.text, status: 'open', message: `${id} added` });
  }
  if (!opts.dryRun) work.imports.push({ hash, at: opts.at, source: opts.source, items: parsed.length });
  return { outcomes: out, hash, duplicateOf: null };
}

/** One-line reason shown next to a candidate. */
export function why(c) {
  const flags = c.blockers.filter((b) => /^possible/.test(b));
  if (flags.length) return flags.join('; ');
  if (c.shared?.length && c.score < TRIAGE_THRESHOLD + 0.12) return `shares only: ${c.shared.slice(0, 3).join(', ')}`;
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
  if (opts.dryRun) return items;
  const gone = new Set(items.map((i) => i.id));
  doc.items = doc.items.filter((i) => !gone.has(i.id));
  doc.removed ??= [];
  for (const it of items) doc.removed.push({ id: it.id, text: it.text, at: opts.at, reason: opts.reason?.trim() || 'removed by hand' });
  return items;
}

// ---------------------------------------------------------------- check / claim / wontfix / reopen

/**
 * Attach (or replace) a check.
 * @param {any} doc @param {string} idInput @param {any} check @param {string} at
 */
export function setCheck(doc, idInput, check, at, opts = {}) {
  const problem = checkProblem(check);
  if (problem) throw new UserError(problem);
  const item = getItem(doc, idInput);
  const replaced = Boolean(item.check);
  if (replaced && !opts.force) {
    throw new UserError(`${item.id} already has a check (${describeCheck(item.check)}). Replacing it needs --force. A "*" re-raise marker is only cleared by "fixledger check ${item.id} --confirm".`);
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

/** @param {any} doc @param {string} idInput @param {string} at @param {string} [note] */
export function reopen(doc, idInput, at, note) {
  const item = getItem(doc, idInput);
  if (item.status === 'open') throw new UserError(`${item.id} is already open`);
  delete item.wontfixReason;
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
    const from = item.status;
    let to = afterCheck(from, res.outcome);
    // A human raised this item again after it passed: a passing check alone does not undo that. It
    // needs a new claim (after a fix) before it counts as verified again.
    if (from === 'open' && item.suspect && res.outcome === 'pass') {
      to = 'open';
      res.detail = `${res.detail} (still open: raised again, needs a new claim)`;
    }
    item.lastCheck = { build: opts.build, outcome: res.outcome, detail: res.detail.slice(0, 300) };
    if (res.outcome === 'pass') item.verifiedBuild = opts.build;
    if (to !== from) {
      setStatus(item, to, opts.at, res.outcome === 'pass' ? 'verified' : to === 'regressed' ? 'regressed' : 'failed', { build: opts.build, note: res.detail.slice(0, 200) });
    }
    if (from === 'verified' && to === 'regressed') newlyRegressed.push(item.id);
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
