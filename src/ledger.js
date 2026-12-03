// Ledger storage: .fixledger/ledger.json (source of truth) and LEDGER.md (generated view).
// Stable key order, items sorted by id, atomic writes, lock file with stale-lock handling.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  return { version: SCHEMA_VERSION, nextId: 1, items: [], builds: [] };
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
  const seen = new Set();
  for (const it of doc.items) {
    if (!it || typeof it.id !== 'string' || !/^FB-\d+$/.test(it.id)) throw new UserError(`ledger.json: item with bad id ${JSON.stringify(it?.id)}`);
    if (seen.has(it.id)) throw new UserError(`ledger.json: duplicate item id ${it.id}`);
    seen.add(it.id);
    if (typeof it.text !== 'string') throw new UserError(`ledger.json: ${it.id} has no text`);
    if (typeof it.status !== 'string') throw new UserError(`ledger.json: ${it.id} has no status`);
    if (!STATUS_ORDER.includes(it.status)) throw new UserError(`ledger.json: ${it.id} has unknown status "${it.status}"`);
    it.history ??= [];
    it.tags ??= [];
    it.detail ??= [];
    it.raised ??= 1;
  }
  doc.builds ??= [];
  const maxId = doc.items.reduce((m, it) => Math.max(m, idNumber(it.id)), 0);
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

const TOP_ORDER = ['version', 'nextId', 'items', 'builds'];
const ITEM_ORDER = ['id', 'text', 'detail', 'tags', 'source', 'created', 'status', 'raised', 'suspect', 'check', 'lastCheck', 'verifiedBuild', 'wontfixReason', 'history'];
const CHECK_ORDER = ['type', 'cmd', 'glob', 'contains', 'notContains', 'ignoreCase', 'all', 'allowNoFiles', 'url', 'expectStatus', 'bodyContains', 'bodyNotContains', 'route', 'state', 'noIssue', 'textVisible', 'report', 'timeout'];
const HISTORY_ORDER = ['at', 'event', 'build', 'source', 'commit', 'note', 'from', 'to'];
const LAST_ORDER = ['build', 'outcome', 'detail'];
const BUILD_ORDER = ['label', 'at', 'verified', 'failing', 'regressed', 'unchecked', 'claimed', 'open', 'wontfix', 'suspect', 'newlyRegressed', 'skipped'];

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
  const text = serialize(doc);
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

const STALE_FOREIGN_HOST_MS = 60 * 60 * 1000;
const STALE_UNREADABLE_MS = 10 * 60 * 1000;

/** @param {number} pid */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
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
 * Run `fn` holding the ledger lock. Refuses if another live process holds it.
 * @template T
 * @param {string} root
 * @param {() => Promise<T>|T} fn
 * @param {(msg: string) => void} [warn]
 * @returns {Promise<T>}
 */
export async function withLock(root, fn, warn = () => {}) {
  const { lock, dir } = ledgerPaths(root);
  fs.mkdirSync(dir, { recursive: true });
  const body = `${JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() })}\n`;
  let acquired = false;
  for (let attempt = 0; attempt < 2 && !acquired; attempt++) {
    try {
      fs.writeFileSync(lock, body, { flag: 'wx' });
      acquired = true;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e;
      if (attempt === 0 && lockIsStale(lock)) {
        warn('removed a stale ledger lock left by a process that is no longer running');
        fs.rmSync(lock, { force: true });
        continue;
      }
      let who = '';
      try {
        const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
        who = ` (pid ${info.pid} on ${info.host}, since ${info.at})`;
      } catch {
        /* unreadable lock */
      }
      throw new UserError(`the ledger is locked by another fixledger process${who}. Wait for it to finish; if you are sure nothing is running, delete ${path.relative(process.cwd(), lock) || lock}.`);
    }
  }
  const release = () => {
    try {
      const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
      if (info.pid === process.pid) fs.rmSync(lock, { force: true });
    } catch {
      /* already gone */
    }
  };
  const onSignal = (sig) => {
    killActiveChildren();
    release();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    release();
  }
}
