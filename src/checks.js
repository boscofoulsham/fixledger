// Check runners: cmd, grep, http, screensweep.
// Each runner resolves to { outcome: 'pass'|'fail'|'skip', detail: string } and never throws
// for an ordinary failing check. A check that cannot run (bad config) is a 'fail' with the reason.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const CHECK_TYPES = ['cmd', 'grep', 'http', 'screensweep'];
export const DEFAULT_CMD_TIMEOUT_S = 120;
export const DEFAULT_HTTP_TIMEOUT_S = 10;
export const DEFAULT_SCREENSWEEP_REPORT = '.screensweep/report.json';
// Ids screensweep uses for issues and notes, current and older names. The list is a spelling aid: an id the
// report itself contains is also accepted.
export const SCREENSWEEP_CHECK_IDS = ['overflow', 'overlap', 'cutoff', 'tap-target', 'contrast', 'console-error', 'flicker', 'revert', 'dead-loop', 'flow', 'visual-diff', 'content', 'judge', 'clipped', 'unreachable', 'sticky', 'covered', 'sideways', 'background', 'loop', 'no-change'];
// Newer reports list anything that needs a judgement under "notes", some of it under a new name.
const SCREENSWEEP_NOTE_NAMES = { cutoff: ['cutoff', 'unreachable', 'clipped'], overlap: ['overlap', 'covered'], 'dead-loop': ['dead-loop', 'loop'] };
/** @param {any} report */
const idsIn = (report) => [
  ...arr(report?.issues).map((i) => String(pick(i, ['check', 'checkId', 'id', 'type']))),
  ...arr(report?.notes).map((n) => String(pick(n, ['kind']))),
];
// Checks screensweep reports once per route, on one state ("content" compares dark with light across all sizes
// and is written on a single dark state), so a state in the check cannot be matched against them.
const SCREENSWEEP_ROUTE_LEVEL = new Set(['content']);
/**
 * Why a --no-issue id is refused, or null. An id is valid if fixledger knows it from screensweep or the report itself
 * has an issue with it (`seen`). Anything else is almost always a typo, and a typo would pass for ever.
 * @param {string} id @param {string[]} [seen]
 */
export function unknownScreensweepId(id, seen = []) {
  if (SCREENSWEEP_CHECK_IDS.includes(id) || seen.includes(id)) return null;
  const valid = [...new Set([...SCREENSWEEP_CHECK_IDS, ...seen])];
  return `unknown screensweep check id "${id}". Valid ids: ${valid.join(', ')}. (--allow-unknown-id accepts an id from a screensweep version fixledger does not know)`;
}
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_WALK_FILES = 50000;

/**
 * @typedef {{outcome: 'pass'|'fail'|'skip', detail: string, output?: string, reportAt?: string}} CheckResult
 * @typedef {{root: string, timeoutS?: number, env?: NodeJS.ProcessEnv, log?: (line: string) => void}} CheckContext
 */

/** Child processes still running (killed if fixledger is interrupted). */
const activeChildren = new Set();
export function killActiveChildren() {
  for (const child of activeChildren) killTree(child);
}
/** @param {import('node:child_process').ChildProcess} child */
function killTree(child) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/** One-line human description of a check. */
/**
 * What a check actually runs, as a list of keys (one per leaf): an `all` is flattened and duplicates dropped, a command is trimmed
 * and its whitespace collapsed, and options that do not change what runs (the timeout) are left out. Two checks with the same keys
 * are the same check, however they were typed or combined.
 * @param {any} check @returns {string[]}
 */
export function checkKeys(check) {
  if (!check) return [];
  if (check.type === 'all') return [...new Set((check.checks ?? []).flatMap(checkKeys))].sort();
  return [JSON.stringify(canonical(check))];
}

/** A string as typed, with the spaces that do not matter taken out. @param {any} v */
const tidy = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : v);
/** A path or glob: trimmed, forward slashes, "." and doubled separators and a trailing slash removed. @param {any} v */
const tidyPath = (v) => {
  if (typeof v !== 'string') return v;
  const t = tidy(v).replace(/\\/g, '/');
  if (!t) return t;
  const n = path.posix.normalize(t);
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
};
/** A route: trimmed, no trailing slash except the root. @param {any} v */
const tidyRoute = (v) => (typeof v === 'string' ? tidy(v).replace(/(.)\/+$/, '$1') : v);
/** A URL as the request it makes: lower-case scheme and host, default port dropped, no fragment, percent-encoding normalised, no trailing slash. @param {any} v */
const tidyUrl = (v) => {
  if (typeof v !== 'string') return v;
  try {
    const u = new URL(tidy(v));
    u.hash = '';
    u.pathname = u.pathname.replace(/%[0-9a-f]{2}/gi, (m) => {
      const c = String.fromCharCode(parseInt(m.slice(1), 16));
      return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
    });
    const out = u.href.replace(/\?$/, '');
    return out.replace(/\/(?=$|\?)/, '');
  } catch {
    return tidy(v);
  }
};
/** A list of strings in no particular order, each tidied, duplicates dropped. @param {any} v */
const tidyList = (v) => (Array.isArray(v) ? [...new Set(v.map(tidy))].sort() : v);

/**
 * The effective configuration of one check: defaults filled in, strings tidied, paths normalised, the timeout left out. Whatever
 * is the same here runs the same, however the flags were spelled.
 * @param {any} c
 */
export function canonical(c) {
  switch (c.type) {
    case 'cmd':
      return { type: 'cmd', cmd: tidy(c.cmd) };
    case 'grep':
      return {
        type: 'grep',
        glob: tidyPath(c.glob),
        contains: tidy(c.contains) ?? null,
        notContains: tidy(c.notContains) ?? null,
        regex: Boolean(c.regex),
        ignoreCase: Boolean(c.ignoreCase),
        all: Boolean(c.all),
        allowNoFiles: Boolean(c.allowNoFiles),
      };
    case 'http':
      return {
        type: 'http',
        url: tidyUrl(c.url),
        expectStatus: String(c.expectStatus ?? 200).trim().toLowerCase(),
        bodyContains: tidyList(c.bodyContains) ?? [],
        bodyNotContains: tidyList(c.bodyNotContains) ?? [],
      };
    case 'screensweep':
      return {
        type: 'screensweep',
        route: tidyRoute(c.route),
        state: tidy(c.state) ?? null,
        noIssue: tidy(c.noIssue) ?? null,
        textVisible: tidy(c.textVisible) ?? null,
        anyState: Boolean(c.anyState),
        allowUnknownId: Boolean(c.allowUnknownId),
        report: tidyPath(c.report ?? DEFAULT_SCREENSWEEP_REPORT),
      };
    default: {
      const rest = { ...c };
      delete rest.timeout;
      return rest;
    }
  }
}

export function describeCheck(check) {
  if (!check) return 'none';
  switch (check.type) {
    case 'cmd':
      return `cmd: ${check.cmd}`;
    case 'grep': {
      const parts = [];
      const q = (v) => (check.regex ? `/${v}/${check.ignoreCase ? 'i' : ''}` : `${JSON.stringify(v)}${check.ignoreCase ? ' (ignoring case)' : ''}`);
      if (check.contains !== undefined) parts.push(`contains ${q(check.contains)}${check.all ? ' in every file' : ''}`);
      if (check.notContains !== undefined) parts.push(`not-contains ${q(check.notContains)}`);
      return `grep: ${check.glob} ${parts.join(' and ')}`;
    }
    case 'http': {
      const parts = [`status ${check.expectStatus ?? 200}`];
      for (const b of check.bodyContains ?? []) parts.push(`body contains ${JSON.stringify(b)}`);
      for (const b of check.bodyNotContains ?? []) parts.push(`body lacks ${JSON.stringify(b)}`);
      return `http: GET ${check.url} -> ${parts.join(', ')}`;
    }
    case 'screensweep': {
      const where = check.state ? `${check.route}:${check.state}` : check.route;
      const what = check.noIssue ? `no "${check.noIssue}" issue` : `text visible ${JSON.stringify(check.textVisible)}${check.anyState ? ' in any state' : ' in every state'}`;
      return `screensweep: ${where} -> ${what}`;
    }
    case 'all':
      return `all of (${(check.checks ?? []).map(describeCheck).join('; ')})`;
    default:
      return `unknown check type ${JSON.stringify(check.type)}`;
  }
}

/**
 * Validate a check object (from the CLI or a loaded ledger). Returns an error string or null.
 * @param {any} c
 */
export function checkProblem(c) {
  if (!c || typeof c !== 'object') return 'check must be an object';
  switch (c.type) {
    case 'cmd':
      if (typeof c.cmd !== 'string' || !c.cmd.trim()) return 'cmd check needs a non-empty command';
      return timeoutProblem(c);
    case 'grep': {
      if (typeof c.glob !== 'string' || !c.glob.trim()) return 'grep check needs a file glob';
      const g = c.glob.replace(/\\/g, '/');
      if (path.isAbsolute(g) || /^[a-zA-Z]:/.test(g)) return `glob must be relative to the repo root: ${c.glob}`;
      if (g.split('/').includes('..')) return `glob must not contain "..": ${c.glob}`;
      if (c.contains === undefined && c.notContains === undefined) return 'grep check needs --contains and/or --not-contains';
      for (const k of ['contains', 'notContains']) {
        if (c[k] !== undefined) {
          if (typeof c[k] !== 'string' || c[k] === '') return `${k} must be a non-empty regular expression`;
          if (c.regex) {
            try {
              new RegExp(c[k]);
            } catch (e) {
              return `invalid regular expression for ${k}: ${/** @type {Error} */ (e).message}`;
            }
          }
        }
      }
      return null;
    }
    case 'http': {
      let u;
      try {
        u = new URL(c.url);
      } catch {
        return `not a valid URL: ${c.url}`;
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return `URL must be http or https: ${c.url}`;
      if (c.expectStatus !== undefined && !/^([1-5]\d\d|[1-5]xx)$/i.test(String(c.expectStatus))) {
        return `expect-status must be like 200 or 2xx, got ${c.expectStatus}`;
      }
      return timeoutProblem(c);
    }
    case 'screensweep':
      if (typeof c.route !== 'string' || !c.route.startsWith('/')) return 'screensweep route must start with "/"';
      if ((c.noIssue === undefined) === (c.textVisible === undefined)) return 'screensweep check needs exactly one of --no-issue or --text-visible';
      if (c.anyState && c.textVisible === undefined) return '--any-state only applies to --text-visible';
      if (c.allowUnknownId && c.noIssue === undefined) return '--allow-unknown-id only applies to --no-issue';
      return null;
    case 'all': {
      if (!Array.isArray(c.checks) || c.checks.length < 2) return 'an "all" check needs at least two checks';
      for (const sub of c.checks) {
        if (sub?.type === 'all') return 'checks cannot be nested';
        const p = checkProblem(sub);
        if (p) return p;
      }
      return null;
    }
    default:
      return `unknown check type ${JSON.stringify(c.type)}`;
  }
}

function timeoutProblem(c) {
  if (c.timeout !== undefined && !(typeof c.timeout === 'number' && c.timeout > 0 && Number.isFinite(c.timeout))) {
    return 'timeout must be a positive number of seconds';
  }
  return null;
}

/**
 * @param {any} check
 * @param {CheckContext} ctx
 * @returns {Promise<CheckResult>}
 */
export async function runCheck(check, ctx) {
  const problem = checkProblem(check);
  if (problem) return { outcome: 'fail', detail: `invalid check: ${problem}` };
  try {
    switch (check.type) {
      case 'cmd':
        return await runCmd(check, ctx);
      case 'grep':
        return runGrep(check, ctx);
      case 'http':
        return await runHttp(check, ctx);
      case 'all':
        return await runAll(check, ctx);
      default:
        return withReportTime(runScreensweep(check, ctx), check, ctx);
    }
  } catch (e) {
    return { outcome: 'fail', detail: `check could not run: ${/** @type {Error} */ (e).message}` };
  }
}

/**
 * Several checks on one item: every one must pass. A failing one decides the result; skipped ones
 * only matter when nothing failed.
 * @returns {Promise<CheckResult>}
 */
async function runAll(check, ctx) {
  /** @type {CheckResult[]} */
  const results = [];
  for (const sub of check.checks) results.push(await runCheck(sub, ctx));
  const failed = results.findIndex((r) => r.outcome === 'fail');
  const total = results.length;
  const passed = results.filter((r) => r.outcome === 'pass').length;
  if (failed >= 0) {
    const r = results[failed];
    return { outcome: 'fail', detail: `check ${failed + 1} of ${total} failed (${passed} passed): ${r.detail}`, ...(r.output ? { output: r.output } : {}) };
  }
  const skipped = results.findIndex((r) => r.outcome === 'skip');
  if (skipped >= 0) return { outcome: 'skip', detail: `check ${skipped + 1} of ${total} was skipped: ${results[skipped].detail}` };
  return { outcome: 'pass', detail: `all ${total} checks passed` };
}

// ---------------------------------------------------------------- cmd

/** Hide values that look like secrets before output is stored in the (committed) ledger. */
export function redact(line) {
  return line
    .replace(/\b([\w.-]*(?:token|secret|passw(?:or)?d|passwd|pwd|api[_-]?key|apikey|auth|credential|private[_-]?key|[_-]key|access[_-]?key)[\w.-]*)(\s*[=:]\s*)(?:(?:Bearer|Basic)\s+)?["']?[^\s"']+["']?/gi, '$1$2[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [redacted]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[redacted]@');
}

/**
 * The line of a failed command's output most likely to say why: the last line that looks like an
 * error, else the last line. Test runners end with a summary, so the last line alone misleads.
 * @param {string[]} lines
 */
export function errorLine(lines) {
  const recent = lines.slice(-60);
  for (let i = recent.length - 1; i >= 0; i--) {
    if (/\b(?:error|fail(?:ed|ure|ing)?|not ok|assert\w*|exception|cannot|can't|could not|no such|not found|missing|expected|unexpected|enoent|denied|undefined|typeerror|syntaxerror)\b/i.test(recent[i]) && !/^\s*#\s*(?:fail|pass|cancelled|skipped|todo|tests|suites|duration_ms)\b/i.test(recent[i])) return recent[i].trim();
  }
  return (recent.at(-1) ?? '').trim();
}

const MAX_MARKS = 60;
/** Lines that say what failed (case-sensitive, so a summary such as "# fail 0" does not count). */
const FAIL_MARK = /(?:\bnot ok\b|\bAssertionError\b|\bassert\w*\(|\bError:|\bexpected:|\bactual:|\bExpected\b.*\b(?:but|to)\b|✖|✘|\bFAIL(?:ED)?\b|\bFAILURES?\b|\bException\b|\bTraceback\b|\bpanic:|\bfatal:)/;

/** @returns {Promise<CheckResult>} */
function runCmd(check, ctx) {
  const timeoutS = check.timeout ?? ctx.timeoutS ?? DEFAULT_CMD_TIMEOUT_S;
  ctx.log?.(`$ ${check.cmd}`);
  return new Promise((resolve) => {
    let tail = '';
    let timedOut = false;
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(check.cmd, {
      shell: true,
      cwd: ctx.root,
      env: { ...process.env, ...ctx.env, FIXLEDGER_ROOT: ctx.root },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    activeChildren.add(child);
    // Besides the tail, keep the lines around failure markers: test runners print the failing
    // assertion early and a summary last, so the tail alone misses the reason.
    const marks = [];
    let partial = '';
    let after = 0;
    const onData = (buf) => {
      const chunk = buf.toString('utf8');
      tail = (tail + chunk).slice(-4000);
      const parts = (partial + chunk).split('\n');
      partial = parts.pop().slice(-300);
      for (const raw of parts) {
        const l = raw.trimEnd();
        if (!l.trim() || marks.length >= MAX_MARKS) continue;
        if (FAIL_MARK.test(l)) {
          marks.push(l.slice(0, 200));
          after = 3;
        } else if (after > 0) {
          marks.push(l.slice(0, 200));
          after -= 1;
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutS * 1000);
    child.on('error', (e) => {
      activeChildren.delete(child);
      finish({ outcome: 'fail', detail: `could not start: ${e.message}` });
    });
    child.on('close', (code, signal) => {
      activeChildren.delete(child);
      if (timedOut) return finish({ outcome: 'fail', detail: `timed out after ${timeoutS}s` });
      if (code === 0) return finish({ outcome: 'pass', detail: 'exit 0' });
      const lines = redact(tail).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
      const why = signal ? `killed by ${signal}` : `exit ${code}`;
      const markLines = redact(marks.join('\n')).split('\n').filter((l) => l.trim());
      const hint = errorLine(markLines.length ? markLines : lines);
      const last = lines.slice(-6);
      const shown = markLines.filter((l) => !last.includes(l)).slice(0, 18);
      const output = [...shown, ...(shown.length ? ['...'] : []), ...(shown.length ? last : lines.slice(-12))].join('\n').slice(-2500);
      return finish({ outcome: 'fail', detail: hint ? `${why}: ${hint.slice(0, 200)}` : why, output });
    });
  });
}

// ---------------------------------------------------------------- grep

/**
 * Convert a glob to a RegExp over posix-style relative paths.
 * Supports **, *, ?, [abc], {a,b}. Anything else is literal.
 * @param {string} glob
 */
export function globToRegExp(glob) {
  const g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  let braceDepth = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = g.indexOf(']', i + 2);
      if (end === -1) re += '\\[';
      else {
        let body = g.slice(i + 1, end);
        if (body[0] === '!') body = `^${body.slice(1)}`;
        re += `[${body.replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else if (c === '{') {
      braceDepth += 1;
      re += '(?:';
    } else if (c === '}' && braceDepth > 0) {
      braceDepth -= 1;
      re += ')';
    } else if (c === ',' && braceDepth > 0) re += '|';
    else re += c.replace(/[.+^$()|\\/]/g, '\\$&');
  }
  if (braceDepth > 0) throw new Error(`unbalanced { in glob: ${glob}`);
  return new RegExp(`^${re}$`);
}

/**
 * Files under root matching the glob. Does not follow symlinks; skips .git and node_modules
 * and dot-directories unless the glob names them.
 * @param {string} root
 * @param {string} glob
 * @returns {string[]} posix relative paths, sorted
 */
export function expandGlob(root, glob) {
  const g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  const re = globToRegExp(g);
  const allowDot = /(^|\/)\./.test(g);
  const allowNm = g.includes('node_modules');
  const segs = g.split('/');
  const firstMagic = segs.findIndex((s) => /[*?[{]/.test(s));
  const prefix = (firstMagic === -1 ? segs.slice(0, -1) : segs.slice(0, firstMagic)).join('/');
  /** @type {string[]} */
  const out = [];
  let visited = 0;
  /** @param {string} rel */
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++visited > MAX_WALK_FILES) throw new Error(`glob walked more than ${MAX_WALK_FILES} entries; narrow it`);
      if (e.isSymbolicLink()) continue;
      if (e.name === '.git' || (e.name.startsWith('.') && !allowDot) || (e.name === 'node_modules' && !allowNm)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(childRel);
      else if (e.isFile() && re.test(childRel)) out.push(childRel);
    }
  };
  walk(prefix);
  return out.sort();
}

function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

/** @returns {CheckResult} */
function runGrep(check, ctx) {
  const files = expandGlob(ctx.root, check.glob);
  if (files.length === 0) {
    if (check.allowNoFiles && check.contains === undefined) return { outcome: 'pass', detail: `no files match ${check.glob} (allowed)` };
    return { outcome: 'fail', detail: `no files match ${check.glob}` };
  }
  const ci = Boolean(check.ignoreCase);
  const flags = `m${ci ? 'i' : ''}`;
  // Literal by default: UI text such as "Price: $0.00" or "Save (draft)" must match as written.
  /** @param {string} pattern @returns {(text: string) => number} index of the first match or -1 */
  const finder = (pattern) => {
    if (check.regex) {
      const re = new RegExp(pattern, flags);
      return (text) => text.search(re);
    }
    const needle = ci ? pattern.toLowerCase() : pattern;
    return (text) => (ci ? text.toLowerCase() : text).indexOf(needle);
  };
  const findContains = check.contains !== undefined ? finder(check.contains) : null;
  const findNot = check.notContains !== undefined ? finder(check.notContains) : null;
  let readable = 0;
  let skipped = 0;
  const withMatch = [];
  const withoutMatch = [];
  for (const rel of files) {
    const abs = path.join(ctx.root, rel);
    let buf;
    try {
      if (fs.statSync(abs).size > MAX_FILE_BYTES) {
        skipped += 1;
        continue;
      }
      buf = fs.readFileSync(abs);
    } catch {
      skipped += 1;
      continue;
    }
    if (isBinary(buf)) {
      skipped += 1;
      continue;
    }
    readable += 1;
    const text = buf.toString('utf8');
    if (findNot) {
      const at = findNot(text);
      if (at >= 0) {
        const line = text.slice(0, at).split('\n').length;
        return { outcome: 'fail', detail: `forbidden text found at ${rel}:${line}` };
      }
    }
    if (findContains) (findContains(text) >= 0 ? withMatch : withoutMatch).push(rel);
  }
  if (readable === 0) return { outcome: 'fail', detail: `${files.length} file(s) matched ${check.glob} but none could be searched (binary, too large or unreadable)` };
  const note = skipped ? ` (${skipped} skipped: binary/large)` : '';
  if (findContains) {
    if (check.all && withoutMatch.length > 0) return { outcome: 'fail', detail: `text missing from ${withoutMatch[0]}${withoutMatch.length > 1 ? ` and ${withoutMatch.length - 1} more` : ''}` };
    if (!check.all && withMatch.length === 0) return { outcome: 'fail', detail: `text not found in ${readable} file(s)${note}` };
  }
  const bits = [];
  if (findContains) bits.push(`found in ${withMatch.length}/${readable} file(s)`);
  if (findNot) bits.push(`absent from ${readable} file(s)`);
  return { outcome: 'pass', detail: bits.join(', ') + note };
}

// ---------------------------------------------------------------- http

/** @param {string|number|undefined} expect @param {number} status */
function statusMatches(expect, status) {
  const e = String(expect ?? 200).toLowerCase();
  if (e.endsWith('xx')) return Math.floor(status / 100) === Number(e[0]);
  return status === Number(e);
}

// Uses the global fetch of Node >= 18: https://nodejs.org/api/globals.html#fetch
/** @returns {Promise<CheckResult>} */
async function runHttp(check, ctx) {
  const timeoutS = check.timeout ?? DEFAULT_HTTP_TIMEOUT_S;
  ctx.log?.(`GET ${check.url}`);
  let res;
  try {
    res = await fetch(check.url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutS * 1000), headers: { 'user-agent': 'fixledger' } });
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return { outcome: 'fail', detail: `no response within ${timeoutS}s` };
    return { outcome: 'fail', detail: `request failed: ${err.cause?.code ?? err.cause?.message ?? err.message}` };
  }
  if (!statusMatches(check.expectStatus, res.status)) {
    await res.body?.cancel().catch(() => {});
    return { outcome: 'fail', detail: `status ${res.status}, expected ${check.expectStatus ?? 200}` };
  }
  const wantsBody = (check.bodyContains?.length ?? 0) + (check.bodyNotContains?.length ?? 0) > 0;
  if (!wantsBody) {
    await res.body?.cancel().catch(() => {});
    return { outcome: 'pass', detail: `status ${res.status}` };
  }
  let body = '';
  try {
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      body += decoder.decode(value, { stream: true });
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        break;
      }
    }
  } catch (e) {
    return { outcome: 'fail', detail: `could not read body: ${/** @type {Error} */ (e).message}` };
  }
  for (const s of check.bodyContains ?? []) {
    if (!body.includes(s)) return { outcome: 'fail', detail: `status ${res.status}, but body does not contain ${JSON.stringify(s)}` };
  }
  for (const s of check.bodyNotContains ?? []) {
    if (body.includes(s)) return { outcome: 'fail', detail: `status ${res.status}, but body contains ${JSON.stringify(s)}` };
  }
  return { outcome: 'pass', detail: `status ${res.status}, body matches` };
}

// ---------------------------------------------------------------- screensweep

/**
 * "(report from 3 days ago)" when the report says when it was written, so a result is never silently based on an old
 * sweep. `ctx.now` pins the clock for tests. @param {any} report @param {string} _what @param {{now?: Date}} ctx
 */
function reportAge(report, _what, ctx) {
  const at = typeof report.generatedAt === 'string' ? Date.parse(report.generatedAt) : NaN;
  if (Number.isNaN(at)) return '';
  const secs = Math.max(0, ((ctx.now ?? new Date()).getTime() - at) / 1000);
  const text = secs < 90 ? 'just now' : secs < 5400 ? `${Math.round(secs / 60)} min ago` : secs < 172800 ? `${Math.round(secs / 3600)} h ago` : `${Math.round(secs / 86400)} days ago`;
  return ` (screensweep report written ${text}, ${String(report.generatedAt).slice(0, 16).replace('T', ' ')} UTC)`;
}

// Subset of report.json this check reads (documented in the README). Everything else is ignored.
// Shape as written by screensweep 0.1.0 (read from its src/report.js and src/sweep.js, 3 Dec 2026):
//   {
//     "screens": [ { "screen": "Settings", "path": "/settings", "state": "dark/small/default-text" } ],
//     "issues":  [ { "check": "overflow", "path": "/settings", "state": "dark/small/default-text",
//                    "severity": "high", "message": "...", "isNew": true } ]
//   }
// "route" is accepted as an alias for "path", and screens may carry "texts": [...] (screensweep
// does not write it) so that --text-visible can work with other producers.

/** @param {any} v */
const arr = (v) => (Array.isArray(v) ? v : []);
/** @param {any} o @param {string[]} keys */
const pick = (o, keys) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

/**
 * Does a screen state match the requested one? screensweep writes states as "theme/viewport/text", for
 * example "dark/small/default-text": each requested segment must equal one whole segment, so "large-text"
 * does not match "large/default-text". States written with other separators fall back to word matching.
 * @param {string} want @param {string|undefined} have
 */
export function stateMatches(want, have) {
  if (!want) return true;
  if (have === undefined) return false;
  if (String(have).includes('/')) {
    const segs = new Set(String(have).toLowerCase().split('/').map((x) => x.trim()));
    return String(want).toLowerCase().split('/').map((x) => x.trim()).filter(Boolean).every((t) => segs.has(t));
  }
  const h = new Set(String(have).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return String(want).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every((t) => h.has(t));
}

/** @param {string} a @param {string|undefined} b */
function sameRoute(a, b) {
  if (b === undefined) return false;
  const norm = (r) => (r.length > 1 ? r.replace(/\/+$/, '') : r);
  return norm(String(a)) === norm(String(b));
}

/** The report's own timestamp, so verify can warn when the sweep is older than the last claim. */
function withReportTime(res, check, ctx) {
  const t = reportTimeOf(check, ctx);
  return t ? { ...res, reportAt: t } : res;
}

/** @returns {string|null} ISO time the report says it was generated, or null */
function reportTimeOf(check, ctx) {
  try {
    const r = JSON.parse(fs.readFileSync(path.resolve(ctx.root, check.report ?? DEFAULT_SCREENSWEEP_REPORT), 'utf8'));
    const t = typeof r.generatedAt === 'string' ? Date.parse(r.generatedAt) : NaN;
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  } catch {
    return null;
  }
}

/** Check ids the screensweep report at `rel` actually contains (empty when there is no readable report). */
export function reportCheckIds(root, rel = DEFAULT_SCREENSWEEP_REPORT) {
  try {
    const r = JSON.parse(fs.readFileSync(path.resolve(root, rel), 'utf8'));
    return idsIn(r);
  } catch {
    return [];
  }
}

/** @returns {CheckResult} */
function runScreensweep(check, ctx) {
  const rel = check.report ?? DEFAULT_SCREENSWEEP_REPORT;
  const abs = path.resolve(ctx.root, rel);
  const relToRoot = path.relative(ctx.root, abs);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    return { outcome: 'fail', detail: `report path must be inside the repo: ${rel}` };
  }
  let raw;
  try {
    raw = fs.readFileSync(abs, 'utf8');
  } catch {
    return { outcome: 'skip', detail: `no screensweep report at ${rel} (run screensweep first)` };
  }
  let report;
  try {
    report = JSON.parse(raw);
  } catch (e) {
    return { outcome: 'skip', detail: `${rel} is not valid JSON: ${/** @type {Error} */ (e).message}` };
  }
  if (!report || typeof report !== 'object') return { outcome: 'skip', detail: `${rel} has an unexpected shape` };
  const noScreens = arr(report.screens).length === 0;
  const screens = arr(report.screens).filter((s) => sameRoute(check.route, pick(s, ['route', 'path', 'screen'])) && stateMatches(check.state ?? '', pick(s, ['state', 'stateId'])));
  const seenIds = idsIn(report);
  const unknown = check.noIssue !== undefined ? unknownScreensweepId(check.noIssue, seenIds) : null;
  // a misspelt id (--no-issue overflw) would pass for ever, so it fails and lists the valid ids, unless the user said it is intended
  if (unknown && !check.allowUnknownId) return { outcome: 'fail', detail: unknown };
  const age = reportAge(report, check.noIssue === undefined ? 'text' : 'issues', ctx);
  if (check.noIssue !== undefined) {
    const routeLevel = SCREENSWEEP_ROUTE_LEVEL.has(check.noIssue);
    const hits = arr(report.issues).filter((i) => {
      const id = pick(i, ['check', 'checkId', 'id', 'type']);
      return String(id) === check.noIssue && sameRoute(check.route, pick(i, ['route', 'path', 'screen'])) && (routeLevel || stateMatches(check.state ?? '', pick(i, ['state', 'stateId'])));
    });
    const note = routeLevel && check.state ? ` (screensweep reports "${check.noIssue}" once per route, so the state :${check.state} was not used to filter)` : '';
    if (hits.length > 0) {
      const msg = pick(hits[0], ['message', 'summary']) ?? '';
      const states = [...new Set(hits.map((h) => String(pick(h, ['state', 'stateId']) ?? '(no state)')))];
      return { outcome: 'fail', detail: `${hits.length} "${check.noIssue}" issue(s) on ${check.route} in ${states.length} state(s) (${states.slice(0, 4).join(', ')}${states.length > 4 ? ', ...' : ''})${msg ? `: ${String(msg).slice(0, 120)}` : ''}${note}` };
    }
    // A note is something screensweep saw but did not judge, so it is neither a pass nor a fail.
    const kinds = SCREENSWEEP_NOTE_NAMES[check.noIssue] ?? [check.noIssue];
    const notes = arr(report.notes).filter((n) => kinds.includes(String(pick(n, ['kind']))) && sameRoute(check.route, pick(n, ['path', 'route', 'screen'])) && (routeLevel || stateMatches(check.state ?? '', pick(n, ['state', 'stateId']))));
    if (notes.length > 0) {
      const seenText = String(pick(notes[0], ['observed', 'message']) ?? '').slice(0, 160);
      return { outcome: 'skip', detail: `${notes.length} "${pick(notes[0], ['kind'])}" note(s) on ${check.route} need a person or agent to judge${seenText ? `: ${seenText}` : ''}${note}` };
    }
    // From here the answer would be "pass", which is only honest if the report covers the screen
    // and the check id is one the report could have produced.
    if (noScreens) return { outcome: 'skip', detail: `${rel} lists no screens, so it cannot confirm that ${check.route} was swept (empty or not a screensweep report)` };
    if (screens.length === 0) return { outcome: 'skip', detail: `report does not cover ${check.route}${check.state ? `:${check.state}` : ''}` };
    return { outcome: 'pass', detail: `${unknown ? `WARNING: ${unknown}. ` : ''}no "${check.noIssue}" issue on ${check.route}${note}${age}` };
  }
  // text visible
  if (noScreens) return { outcome: 'skip', detail: `${rel} lists no screens, so it cannot confirm visible text` };
  if (screens.length === 0) return { outcome: 'skip', detail: `report does not cover ${check.route}${check.state ? `:${check.state}` : ''}` };
  const want = String(check.textVisible);
  const withText = screens.filter((sc) => pick(sc, ['visibleText', 'texts', 'text']) !== undefined);
  if (withText.length === 0) return { outcome: 'skip', detail: `${rel} records no page text (visibleText) for ${check.route}${check.state ? `:${check.state}` : ''}; use --no-issue instead` };
  const has = (sc) => [].concat(pick(sc, ['visibleText', 'texts', 'text'])).some((t) => String(t).includes(want));
  const label = (sc) => String(pick(sc, ['state', 'stateId']) ?? '(no state)');
  // "visible" also means readable: a screen whose report lists a contrast issue that quotes the text does not count
  const contrastIssues = arr(report.issues).filter((i) => String(pick(i, ['check', 'checkId', 'id', 'type'])) === 'contrast' && sameRoute(check.route, pick(i, ['route', 'path', 'screen'])));
  const hasContrastData = arr(report.issues).some((i) => String(pick(i, ['check', 'checkId', 'id', 'type'])) === 'contrast') || report.checks?.includes?.('contrast');
  const lowContrast = (sc) => contrastIssues.some((i) => stateMatches(String(pick(sc, ['state', 'stateId']) ?? ''), pick(i, ['state', 'stateId'])) && [pick(i, ['text']), pick(i, ['message', 'summary'])].some((t) => t !== undefined && String(t).includes(want)));
  const readable = (sc) => has(sc) && !lowContrast(sc);
  const seen = withText.filter(readable);
  const contrastNote = hasContrastData ? '' : ' (contrast not checked: the report has no contrast data; pair with --no-issue contrast)';
  if (check.anyState) {
    if (seen.length > 0) return { outcome: 'pass', detail: `text ${JSON.stringify(want)} visible on ${check.route} in ${seen.length} of ${withText.length} state(s) (--any-state)${contrastNote}${age}` };
    const present = withText.filter(has).length;
    return { outcome: 'fail', detail: present > 0 ? `text ${JSON.stringify(want)} is on ${check.route} but fails the contrast check in all ${present} state(s) where it appears` : `text ${JSON.stringify(want)} not visible on ${check.route} in any of ${withText.length} state(s)` };
  }
  if (seen.length === withText.length) return { outcome: 'pass', detail: `text ${JSON.stringify(want)} visible on ${check.route} in all ${withText.length} state(s)${contrastNote}${age}` };
  const lowc = withText.filter((sc) => has(sc) && lowContrast(sc)).map(label);
  if (lowc.length > 0 && withText.filter((sc) => !has(sc)).length === 0) {
    return { outcome: 'fail', detail: `text ${JSON.stringify(want)} is on ${check.route} but fails the contrast check in ${lowc.length} of ${withText.length} state(s), e.g. ${lowc.slice(0, 3).join(', ')}` };
  }
  const missing = withText.filter((sc) => !readable(sc)).map(label);
  return { outcome: 'fail', detail: `text ${JSON.stringify(want)} missing on ${check.route} in ${missing.length} of ${withText.length} state(s), e.g. ${missing.slice(0, 3).join(', ')}` };
}
