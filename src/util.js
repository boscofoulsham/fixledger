// Small shared helpers: errors, colour, time, text formatting.

export class UserError extends Error {
  /**
   * @param {string} message
   * @param {number} [code] process exit code (2 = usage / user error)
   */
  constructor(message, code = 2) {
    super(message);
    this.name = 'UserError';
    this.code = code;
  }
}

/**
 * Colour is on only for a TTY, never when NO_COLOR is set (non-empty),
 * unless FORCE_COLOR is set. https://no-color.org
 * @param {{isTTY?: boolean}} stream
 * @param {NodeJS.ProcessEnv} env
 */
export function colourEnabled(stream, env = process.env) {
  if (env.NO_COLOR) return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true;
  return Boolean(stream && stream.isTTY) && env.TERM !== 'dumb';
}

const CODES = { red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, grey: 90, bold: 1, dim: 2 };

/** @param {boolean} enabled */
export function makePaint(enabled) {
  /** @param {keyof typeof CODES} name @param {string} text */
  return (name, text) => (enabled ? `\u001b[${CODES[name]}m${text}\u001b[0m` : text);
}

/** Current time as ISO-8601 without milliseconds. FIXLEDGER_NOW overrides (used by tests). */
export function nowIso(env = process.env) {
  const d = env.FIXLEDGER_NOW ? new Date(env.FIXLEDGER_NOW) : new Date();
  if (Number.isNaN(d.getTime())) throw new UserError(`FIXLEDGER_NOW is not a valid date: ${env.FIXLEDGER_NOW}`);
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

/** Truncate to max characters with an ellipsis. */
export function truncate(s, max) {
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

export function pad(s, n) {
  const len = [...s].length;
  return len >= n ? s : s + ' '.repeat(n - len);
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
