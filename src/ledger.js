// Ledger storage: .fixledger/ledger.json (source of truth) and LEDGER.md (generated view).
// Stable key order, items sorted by id, atomic writes, lock file with stale-lock handling.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maskDeep } from './tables.js';
import { UserError } from './util.js';
import { killActiveChildren } from './checks.js';
import { STATUS_ORDER } from './status.js';

export const SCHEMA_VERSION = 1;
export const DIR_NAME = '.fixledger';

/** @param {string} root */
export function ledgerPaths(root) {
  const dir = path.join(root, DIR_NAME);
  return {
    dir,
    ledger: path.join(dir, 'ledger.json'),
    md: path.join(dir, 'LEDGER.md'),
    config: path.join(dir, 'config.json'),
    lock: path.join(dir, 'ledger.lock'),
  };
}

/**
 * Walk up from `start` looking for .fixledger/ledger.json.
 * @param {string} start
 * @returns {string|null} the directory containing .fixledger
 */
export function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(ledgerPaths(dir).ledger)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** @returns {any} */
export function emptyLedger() {
  return { version: SCHEMA_VERSION, nextId: 1, items: [], builds: [], imports: [], removed: [] };
}

/** @param {number} n */
export function formatId(n) {
  return `FB-${String(n).padStart(3, '0')}`;
}

/** @param {string} id @returns {number} */
export function idNumber(id) {
  const m = /^FB-(\d+)$/i.exec(id);
  return m ? Number(m[1]) : NaN;
}

/** Normalise user input like "fb-7" or "7" to "FB-007". */
export function normaliseId(input) {
  const s = String(input).trim();
  const m = /^(?:fb-?)?(\d+)$/i.exec(s);
  if (!m) throw new UserError(`not an item id: "${input}" (expected something like FB-007)`);
  return formatId(Number(m[1]));
}

/** @param {any} doc */
export function validate(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new UserError('ledger.json must contain a JSON object');
  if (typeof doc.version !== 'number') throw new UserError('ledger.json has no numeric "version" field');
  if (doc.version > SCHEMA_VERSION) {
    throw new UserError(`ledger.json is version ${doc.version}, but this fixledger only understands version ${SCHEMA_VERSION}. Upgrade fixledger.`);
  }
  if (!Array.isArray(doc.items)) throw new UserError('ledger.json: "items" must be an array');
  for (const key of ['builds', 'imports', 'removed']) {
    if (doc[key] !== undefined && !Array.isArray(doc[key])) throw new UserError(`ledger.json: "${key}" must be an array`);
  }
  const seen = new Set();
  const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  for (const it of doc.items) {
    if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !/^FB-\d+$/.test(it.id)) throw new UserError(`ledger.json: item with bad id ${JSON.stringify(it?.id)}`);
    if (seen.has(it.id)) throw new UserError(`ledger.json: duplicate item id ${it.id}`);
    seen.add(it.id);
    if (typeof it.text !== 'string') throw new UserError(`ledger.json: ${it.id} has no text`);
    if (typeof it.status !== 'string') throw new UserError(`ledger.json: ${it.id} has no status`);
    if (!STATUS_ORDER.includes(it.status)) throw new UserError(`ledger.json: ${it.id} has unknown status "${it.status}"`);
    it.history ??= [];
    it.tags ??= [];
    it.detail ??= [];
    it.raised ??= 1;
    if (!Array.isArray(it.history) || !it.history.every((h) => h && typeof h === 'object' && !Array.isArray(h))) throw new UserError(`ledger.json: ${it.id}: "history" must be an array of objects`);
    if (!isStringArray(it.tags)) throw new UserError(`ledger.json: ${it.id}: "tags" must be an array of strings`);
    if (!isStringArray(it.detail)) throw new UserError(`ledger.json: ${it.id}: "detail" must be an array of strings`);
    if (it.aliases !== undefined && !isStringArray(it.aliases)) throw new UserError(`ledger.json: ${it.id}: "aliases" must be an array of strings`);
    if (typeof it.raised !== 'number' || !Number.isInteger(it.raised) || it.raised < 1) throw new UserError(`ledger.json: ${it.id}: "raised" must be a whole number >= 1`);
    if (it.check !== undefined && (!it.check || typeof it.check !== 'object' || Array.isArray(it.check))) throw new UserError(`ledger.json: ${it.id}: "check" must be an object`);
    if (it.triage !== undefined && (!it.triage || !Array.isArray(it.triage.candidates))) throw new UserError(`ledger.json: ${it.id}: "triage" must have a "candidates" array`);
  }
  doc.builds ??= [];
  doc.imports ??= [];
  doc.removed ??= [];
  const maxId = Math.max(0, ...doc.items.map((it) => idNumber(it.id)), ...doc.removed.map((r) => idNumber(String(r?.id))).filter(Number.isFinite));
  if (typeof doc.nextId !== 'number' || doc.nextId <= maxId) doc.nextId = maxId + 1;
  return doc;
}

/** @param {string} root */
export function loadConfig(root) {
  const p = ledgerPaths(root).config;
  if (!fs.existsSync(p)) return {};
  try {
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('not an object');
    if (cfg.matchThreshold !== undefined && !(cfg.matchThreshold > 0 && cfg.matchThreshold <= 1)) throw new Error('matchThreshold must be in (0, 1]');
    if (cfg.timeoutSeconds !== undefined && !(cfg.timeoutSeconds > 0)) throw new Error('timeoutSeconds must be positive');
    return cfg;
  } catch (e) {
    throw new UserError(`.fixledger/config.json: ${/** @type {Error} */ (e).message}`);
  }
}

/** @param {string} root */
export function loadLedger(root) {
  const p = ledgerPaths(root).ledger;
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch {
    throw new UserError(`no ledger at ${p}. Run "fixledger init" first.`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    throw new UserError(`${p} is not valid JSON (${/** @type {Error} */ (e).message}). Restore it from git, or fix the syntax.`);
  }
  return validate(doc);
}

const TOP_ORDER = ['version', 'nextId', 'items', 'builds', 'imports', 'removed'];
const ITEM_ORDER = ['id', 'text', 'detail', 'tags', 'aliases', 'source', 'created', 'status', 'raised', 'suspect', 'suspectCheck', 'reported', 'supersededBy', 'triage', 'check', 'lastCheck', 'verifiedBuild', 'wontfixReason', 'history'];
const CHECK_ORDER = ['type', 'checks', 'cmd', 'glob', 'contains', 'notContains', 'regex', 'ignoreCase', 'all', 'allowNoFiles', 'url', 'expectStatus', 'bodyContains', 'bodyNotContains', 'route', 'state', 'noIssue', 'textVisible', 'anyState', 'report', 'timeout'];
const HISTORY_ORDER = ['at', 'event', 'build', 'source', 'commit', 'note', 'from', 'to'];
const LAST_ORDER = ['build', 'outcome', 'detail'];
const BUILD_ORDER = ['label', 'at', 'verified', 'failing', 'regressed', 'unchecked', 'claimed', 'open', 'wontfix', 'suspect', 'triage', 'newlyRegressed', 'skipped'];

/** @param {any} obj @param {string[]} order */
function ordered(obj, order) {
  const out = {};
  for (const k of order) if (obj[k] !== undefined) out[k] = obj[k];
  for (const k of Object.keys(obj).sort()) if (!(k in out) && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** Canonical JSON text for a ledger document. */
export function serialize(doc) {
  const items = [...doc.items]
    .sort((a, b) => idNumber(a.id) - idNumber(b.id))
    .map((it) => {
      const o = ordered(it, ITEM_ORDER);
      if (o.check) o.check = ordered(o.check, CHECK_ORDER);
      if (o.lastCheck) o.lastCheck = ordered(o.lastCheck, LAST_ORDER);
      o.history = (it.history ?? []).map((h) => ordered(h, HISTORY_ORDER));
      return o;
    });
  const out = ordered({ ...doc, items, builds: (doc.builds ?? []).map((b) => ordered(b, BUILD_ORDER)) }, TOP_ORDER);
  if (!out.imports?.length) delete out.imports;
  if (!out.removed?.length) delete out.removed;
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * Atomic write: temp file in the same directory, fsync, rename.
 * @param {string} file @param {string} content
 */
export function atomicWrite(file, content) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o644);
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Write ledger.json (only if the content changed) and regenerate LEDGER.md.
 * @param {string} root @param {any} doc @param {(doc: any) => string} renderMd
 */
export function saveLedger(root, doc, renderMd) {
  const p = ledgerPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  // email addresses are masked in everything stored; a check defines code and is stored as written
  const text = serialize(maskDeep(doc, (path) => path.includes('check')));
  let existing = null;
  try {
    existing = fs.readFileSync(p.ledger, 'utf8');
  } catch {
    /* new ledger */
  }
  if (existing !== text) atomicWrite(p.ledger, text);
  const md = renderMd(JSON.parse(text));
  let existingMd = null;
  try {
    existingMd = fs.readFileSync(p.md, 'utf8');
  } catch {
    /* none yet */
  }
  if (existingMd !== md) atomicWrite(p.md, md);
}

// ---------------------------------------------------------------- locking
//
// The lock is a file created with O_EXCL (exclusive create). A lock whose owner has died is
// "stale" and must be taken over without two processes both succeeding. Takeover is serialised by
// a second exclusive file (`ledger.lock.takeover`): only its holder may remove a stale lock, and it
// re-checks staleness while holding it. The stale file is first renamed away and its content
// compared with what was judged stale, so a lock that was replaced in the meantime is never deleted.

const STALE_FOREIGN_HOST_MS = 60 * 60 * 1000;
const STALE_UNREADABLE_MS = 10 * 60 * 1000;
const TAKEOVER_STALE_MS = 30 * 1000;
const DEFAULT_WAIT_MS = 5000;

/** @param {number} pid */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/** @param {string} file */
function readSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Is the lock file stale? A lock is stale when its process is gone (same host), or it is old
 * and from another host, or it is unreadable and old.
 * @param {string} lockFile
 */
export function lockIsStale(lockFile) {
  let info = null;
  let mtime = Date.now();
  try {
    mtime = fs.statSync(lockFile).mtimeMs;
    info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  } catch {
    /* unreadable */
  }
  if (!info || typeof info.pid !== 'number') return Date.now() - mtime > STALE_UNREADABLE_MS;
  if (info.host && info.host !== os.hostname()) return Date.now() - mtime > STALE_FOREIGN_HOST_MS;
  return !pidAlive(info.pid);
}

/**
 * Remove a stale lock safely. Returns true if it removed one.
 * @param {string} lock
 */
function takeOverStale(lock) {
  const mutex = `${lock}.takeover`;
  try {
    fs.writeFileSync(mutex, `${process.pid}\n`, { flag: 'wx' });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e;
    try {
      if (Date.now() - fs.statSync(mutex).mtimeMs > TAKEOVER_STALE_MS) fs.rmSync(mutex, { force: true });
    } catch {
      /* gone already */
    }
    return false;
  }
  try {
    const before = readSafe(lock);
    if (before === null || !lockIsStale(lock)) return false;
    const grave = `${lock}.stale.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.renameSync(lock, grave);
    } catch {
      return false;
    }
    const moved = readSafe(grave);
    if (moved !== before) {
      // We moved a lock that is not the one we judged stale; put it back if the slot is free.
      try {
        fs.linkSync(grave, lock);
      } catch {
        /* someone else has a lock now; that one wins */
      }
      fs.rmSync(grave, { force: true });
      return false;
    }
    fs.rmSync(grave, { force: true });
    return true;
  } finally {
    fs.rmSync(mutex, { force: true });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `fn` holding the ledger lock. Waits up to `waitMs` for another live process to finish,
 * then refuses.
 * @template T
 * @param {string} root
 * @param {() => Promise<T>|T} fn
 * @param {(msg: string) => void} [warn]
 * @param {{waitMs?: number}} [opts]
 * @returns {Promise<T>}
 */
export async function withLock(root, fn, warn = () => {}, opts = {}) {
  const { lock, dir } = ledgerPaths(root);
  fs.mkdirSync(dir, { recursive: true });
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const body = `${JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString(), token })}\n`;
  const deadline = Date.now() + (opts.waitMs ?? DEFAULT_WAIT_MS);
  let acquired = false;
  let warned = false;
  while (!acquired) {
    try {
      fs.writeFileSync(lock, body, { flag: 'wx' });
      acquired = true;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e;
      if (lockIsStale(lock)) {
        if (takeOverStale(lock) && !warned) {
          warned = true;
          warn('removed a stale ledger lock left by a process that is no longer running');
        }
        continue;
      }
      if (Date.now() >= deadline) {
        let who = '';
        try {
          const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
          who = info?.pid === undefined ? ' (the lock file is unreadable)' : ` (pid ${info.pid} on ${info.host}, since ${info.at})`;
        } catch {
          /* unreadable lock */
        }
        throw new UserError(`the ledger is locked by another fixledger process${who}. Waited ${Math.round((opts.waitMs ?? DEFAULT_WAIT_MS) / 1000)}s. If you are sure nothing is running, delete ${path.relative(process.cwd(), lock) || lock}.`);
      }
      await sleep(20 + Math.floor(Math.random() * 40));
    }
  }
  const release = () => {
    try {
      const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
      if (info.token === token) fs.rmSync(lock, { force: true });
    } catch {
      /* already gone */
    }
  };
  const onSignal = (sig) => {
    killActiveChildren();
    release();
    process.exit(sig === 'SIGINT' ? 130 : sig === 'SIGHUP' ? 129 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('SIGHUP', onSignal);
  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGHUP', onSignal);
    release();
  }
}
