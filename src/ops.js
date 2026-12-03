// Core operations on a ledger document. No I/O except running checks in verify().

import { runCheck, checkProblem, describeCheck } from './checks.js';
import { findMatch, DEFAULT_THRESHOLD } from './match.js';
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
 *   action: 'added'|'re-raised'|'already-imported'|'merged',
 *   id: string, text: string, raised?: number, matchedText?: string, score?: number,
 *   status?: string, message: string, wasStatus?: string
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

/**
 * Add parsed items to the ledger, de-duplicating against existing items.
 * Mutates `doc` unless `dryRun`.
 * @param {any} doc
 * @param {import('./parser.js').ParsedItem[]} parsed
 * @param {{source: string, at: string, threshold?: number, dryRun?: boolean, extraTags?: string[]}} opts
 * @returns {AddOutcome[]}
 */
export function addItems(doc, parsed, opts) {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const work = opts.dryRun ? structuredClone(doc) : doc;
  /** @type {AddOutcome[]} */
  const out = [];
  /** ids created in this batch -> merging inside a list is not a re-raise */
  const batchIds = new Set();
  for (const p of parsed) {
    const tags = [...new Set([...p.tags, ...(opts.extraTags ?? [])])];
    const match = findMatch(p.text, work.items, threshold);
    if (match) {
      const item = match.item;
      const sameBatch = batchIds.has(item.id);
      const alreadyImported = item.source === opts.source || item.history.some((h) => h.event === 're-raised' && h.source === opts.source);
      if (sameBatch) {
        out.push({ action: 'merged', id: item.id, text: p.text, matchedText: item.text, score: match.score, message: `${item.id} duplicate within this list, merged` });
        continue;
      }
      if (alreadyImported) {
        out.push({ action: 'already-imported', id: item.id, text: p.text, matchedText: item.text, score: match.score, message: `${item.id} already imported from ${opts.source}` });
        continue;
      }
      const wasStatus = item.status;
      item.raised += 1;
      for (const d of p.detail) if (!item.detail.includes(d)) item.detail.push(d);
      const next = afterReraise(wasStatus);
      if (wasStatus === 'verified' || (wasStatus === 'claimed' && item.check)) item.suspect = true;
      log(item, { at: opts.at, event: 're-raised', source: opts.source, note: `raised ${ordinal(item.raised)} time: ${p.text}`.slice(0, 300), ...(next !== wasStatus ? { from: wasStatus, to: next } : {}) });
      item.status = next;
      out.push({
        action: 're-raised',
        id: item.id,
        text: p.text,
        matchedText: item.text,
        score: match.score,
        raised: item.raised,
        wasStatus,
        status: next,
        message: `${item.id} re-raised (${ordinal(item.raised)} time) — ${reraiseNote(item, wasStatus)}`,
      });
      continue;
    }
    const id = formatId(work.nextId++);
    batchIds.add(id);
    work.items.push({
      id,
      text: p.text,
      detail: [...p.detail],
      tags,
      source: opts.source,
      created: opts.at,
      status: 'open',
      raised: 1,
      history: [{ at: opts.at, event: 'added', source: opts.source, ...(p.checked ? { note: 'pasted as ticked; still unverified' } : {}) }],
    });
    out.push({ action: 'added', id, text: p.text, status: 'open', message: `${id} added` });
  }
  return out;
}

// ---------------------------------------------------------------- check / claim / wontfix / reopen

/**
 * Attach (or replace) a check.
 * @param {any} doc @param {string} idInput @param {any} check @param {string} at
 */
export function setCheck(doc, idInput, check, at) {
  const problem = checkProblem(check);
  if (problem) throw new UserError(problem);
  const item = getItem(doc, idInput);
  const replaced = Boolean(item.check);
  item.check = check;
  delete item.lastCheck;
  delete item.suspect;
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
  for (const it of doc.items) {
    counts[it.status] += 1;
    if (it.suspect && it.status !== 'wontfix') suspect += 1;
  }
  return { ...counts, suspect, total: doc.items.length };
}

/**
 * @typedef {{id: string, outcome: 'pass'|'fail'|'skip'|'none', detail: string, from: string, to: string, check?: string}} VerifyResult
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
    const from = item.status;
    const to = afterCheck(from, res.outcome);
    item.lastCheck = { build: opts.build, outcome: res.outcome, detail: res.detail.slice(0, 300) };
    if (res.outcome === 'pass') item.verifiedBuild = opts.build;
    if (to !== from) {
      setStatus(item, to, opts.at, res.outcome === 'pass' ? 'verified' : to === 'regressed' ? 'regressed' : 'failed', { build: opts.build, note: res.detail.slice(0, 200) });
    }
    if (from === 'verified' && to === 'regressed') newlyRegressed.push(item.id);
    if (res.outcome === 'skip') skipped.push(item.id);
    const r = { id: item.id, outcome: res.outcome, detail: res.detail, from, to, check: describeCheck(item.check) };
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
 * @param {{allowSkips?: boolean}} [opts]
 */
export function ciFailures(summary, run, opts = {}) {
  /** @type {string[]} */
  const reasons = [];
  if (summary.regressed) reasons.push(`${summary.regressed} regressed`);
  if (summary.failing) reasons.push(`${summary.failing} failing`);
  if (summary.unchecked) reasons.push(`${summary.unchecked} claimed without a check`);
  if (summary.suspect) reasons.push(`${summary.suspect} verified but re-raised`);
  if (!opts.allowSkips && run.skipped.length) reasons.push(`${run.skipped.length} check(s) could not run (skipped)`);
  return reasons;
}
