import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/** @param {string} cwd @param {string[]} args @returns {string|null} */
function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim();
  } catch {
    return null;
  }
}

/** Current HEAD commit hash, or null outside a repo / with no commits. */
export function gitHead(cwd) {
  const h = git(cwd, ['rev-parse', 'HEAD']);
  return h && /^[0-9a-f]{7,64}$/.test(h) ? h : null;
}

/** True when the working tree has uncommitted changes (null if unknown). */
export function gitDirty(cwd) {
  const s = git(cwd, ['status', '--porcelain']);
  return s === null ? null : s.length > 0;
}

/** Top-level directory of the git repo containing cwd (real path), or null. */
export function gitTopLevel(cwd) {
  const t = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!t) return null;
  try {
    return fs.realpathSync(t);
  } catch {
    return t;
  }
}
