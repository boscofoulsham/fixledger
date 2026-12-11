// Tables: the second of the two input forms of `fixledger add`. A table is a .csv or .tsv file, or any input with --csv, and the
// request column(s) are named with --column "<header>". Nothing is guessed: no header detection, no metadata columns, no
// question wording. The helpers here read records (quotes may span lines), match header names, read one status word and mask
// email addresses.

// local@domain in any shape: a plain or quoted local part (any letters, plus tags), a dotted domain whose last label may be
// non-ASCII or punycode, or an IP literal; the full-width at sign counts. The local part starts after a backslash, slash or colon
// ("C:\\Users\\cara@example.com" masks cara, not the path).
const HOST = String.raw`[\p{L}\p{N}-]+`;
const EMAIL_ANYWHERE = new RegExp(
  String.raw`("[^"\r\n]{1,64}"|(?:[^\s@＠﹫,;<>"()\\[\]]|\([^()@\s]{0,30}\)){1,64})([@＠﹫])((?:${HOST}(?:\.${HOST})*\.[\p{L}\p{N}-]{2,})|\[(?:IPv6:)?[0-9A-Fa-f:.]{2,45}\]|[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?)`,
  'gu',
);

/** Cut what is not part of the address off the front of a matched local part: a mailto: prefix, a "?cc=" style query key, and the
 * separator that joins this address to the one just before it. Everything else (& = # / | ? : and (comments)) belongs to the local
 * part and is masked with it. @param {string} local @param {boolean} joined */
function splitLocal(local, joined) {
  let head = '';
  let rest = local;
  if (joined) {
    head = rest.slice(0, 1);
    rest = rest.slice(1);
  }
  const lead = (joined ? /^(?:mailto:|[?&]?[\w-]+=)/i : /^(?:mailto:|[?&][\w-]+=)/i).exec(rest);
  if (lead) {
    head += lead[0];
    rest = rest.slice(lead[0].length);
  }
  // a URL or an absolute path in front of the address, or a "Label:" word, is not part of the address: only the last piece is
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest) || rest.startsWith('/') || /^[A-Z][A-Za-z]*:/.test(rest)) {
    const i = Math.max(...[...'/?&=:#'].map((c) => rest.lastIndexOf(c)));
    if (i >= 0) {
      head += rest.slice(0, i + 1);
      rest = rest.slice(i + 1);
    }
  }
  return { head, rest };
}

/** An email address with its local part masked: ana.brook@example.com becomes a***@example.com. @param {string} s */
export function maskEmails(s) {
  const t = String(s);
  if (!/[@\uff20\ufe6b]/.test(t)) return t;
  return t.replace(EMAIL_ANYWHERE, (m, local, at, domain, offset) => {
    const prev = t.slice(0, offset);
    const joined = local[0] !== '"' && /[\p{L}\p{N}-]$/u.test(prev) && /[@＠﹫][^\s@]*$/u.test(prev) && /^[/|&?#=:]/.test(local);
    const { head, rest } = splitLocal(local, joined);
    if (rest === '') return m;
    if (rest[0] === '"') return `${head}"${rest[1]}***"${at}${domain}`;
    return `${head}${rest[0]}***${at}${domain}`;
  });
}

/** Mask every string inside a value (objects and arrays are walked, a copy is returned). @param {any} v @param {(path: string[]) => boolean} [skip] */
export function maskDeep(v, skip, path = []) {
  if (typeof v === 'string') return maskEmails(v);
  if (Array.isArray(v)) return v.map((x, i) => maskDeep(x, skip, [...path, String(i)]));
  if (v && typeof v === 'object') {
    if (skip?.(path)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x, skip, [...path, k])]));
  }
  return v;
}

/**
 * Split the text into records of cells. A double quote opens a quoted cell only at the start of a cell; inside it a doubled quote is
 * a quote and a line break stays in the cell (one cell, one item). Each record keeps the physical lines it came from.
 * @param {string} text @param {string} sep "," or a tab
 * @returns {{cells: string[], line: number, endLine: number, raw: string}[]}
 */
export function readRecords(text, sep) {
  const records = [];
  let cells = [];
  let cur = '';
  let quoted = false;
  let atStart = true;
  let line = 1;
  let startLine = 1;
  let from = 0;
  const flush = (end, i) => {
    cells.push(cur);
    const raw = text.slice(from, end).replace(/\r$/, '');
    if (raw.trim()) records.push({ cells: cells.map((c) => c.replace(/\s+/g, ' ').trim()), line: startLine, endLine: line, raw });
    cells = [];
    cur = '';
    atStart = true;
    from = i + 1;
    startLine = line + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else {
        if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line += 1;
        cur += c;
      }
    } else if (c === '"' && atStart) {
      quoted = true;
      atStart = false;
    } else if (c === sep) {
      cells.push(cur);
      cur = '';
      atStart = true;
    } else if (c === '\r' && text[i + 1] === '\n') {
      // the line feed that follows ends the record
    } else if (c === '\n' || c === '\r') {
      flush(i, i);
      line += 1;
      startLine = line;
    } else {
      cur += c;
      atStart = false;
    }
  }
  if (cur !== '' || cells.length > 0 || text.slice(from).trim()) flush(text.length, text.length);
  // a quote that never closes swallows the rest of the file into one cell: the caller warns
  Object.defineProperty(records, 'unclosedQuote', { value: quoted });
  return records;
}

/** The words that close a row when they are the whole status cell. The regexes below accept exactly these. */
export const CLOSED_WORDS = ['Done', 'Closed', 'Fixed', 'Resolved', 'Complete', 'Completed', "Won't fix", "Won't do", 'Wontfix', 'Duplicate'];
const START_WORD = /^(?:closed|done|resolved|fixed|complete|completed|duplicate|won'?t[ _-]?(?:fix|do)|wont[ _-]?(?:fix|do))\b/i;

/** The rule for a status column, as one sentence fragment: README, the agent instructions and `add --help` all print this text. */
export function closedRule() {
  const words = `${CLOSED_WORDS.slice(0, -1).join(', ')} or ${CLOSED_WORDS.at(-1)}`;
  return `${words}, as the whole cell (capitals, quote marks and apostrophes of any kind, the marks . ! : ; , and brackets of any kind, only these marks beside the word: ${POSITIVE_MARKS.join(' ')} (with skin tones), so any other emoji or symbol, a question mark, a cross, an empty box or a sad or unlisted emoticon included, keeps the row an item; the happy emoticons are ${HAPPY_EMOTICONS.join(' ')}, and up to three trailing dates, times or versions, each read as a whole token that must be a real date, time or version (month and weekday names are whole words, the day exists in that month, hours and minutes are valid) in exactly one of these forms, with or without "in", "on", "at", "by" or "since" before it, and a hyphen, en dash, em dash, comma or colon before it: ${DATE_FORMS.join(', ')}, do not matter; a two-part version such as 1.4 (57) (the last entry of the list) only after "in" or "since"; any other date or time ("14h00", "Fixed in build 57") keeps the row an item; a question mark or any other word keeps the row an item, flagged with that text)`;
}

/** Curly, corner, full-width and other apostrophes and quotes become the plain ones, so "Won’t fix" is "Won't fix". @param {string} s */
const fold = (s) => String(s).replace(/[’‘ʼ´`′‛＇]/g, "'").replace(/[“”„‟＂]/g, '"');
/** The only marks that may stand beside a closed word: each says "done" (with skin tones and the variation selector). Any other emoji or symbol keeps the row an item. */
export const POSITIVE_MARKS = ['\u2705', '\u2714', '\u2611', '\u2713', '\u{1f44d}', '\u{1f389}', '\u{1f64c}'];
const MARKS = new RegExp(`[${POSITIVE_MARKS.join('')}]|\\p{Emoji_Modifier}|\\u200d|\\ufe0f|\\ufe0e`, 'gu');
// every opening, closing, initial and final quotation mark and bracket of any script: « » ‹ › ‚ „ 「 」 『 』 ( ) [ ] { } 〈 〉 and so on
const BRACKETS = /[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/gu;
/** The cell without emoji, brackets and quote marks of any script, and without straight quotes around it. @param {string} cell */
const tidy = (cell) => fold(cell).replace(MARKS, ' ').replace(BRACKETS, ' ').replace(/"/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["'\s]+|["'\s]+$/g, '');
/** The status cell starts with a closed word but says more, or is unsure of it ("Done - not for me", "Resolved?"). @param {string} cell */
export const startsClosed = (cell) => START_WORD.test(tidy(cell));

// Trailing dates, times and versions. Each form is a complete token (or run of tokens) with its own check that the numbers are real:
// months and weekdays are whole words, a day exists in its month, a time is a time. wholeClosedWord() reads them from the front, one
// at a time, and the row closes only if every one of them is a complete, valid match. The rule text lists one example of each form.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![a-z])';
const WEEKDAY = '(?:(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\\.?,?\\s+)?';
const monthNo = (name) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const dayOk = (d, m) => m >= 1 && m <= 12 && d >= 1 && d <= DAYS_IN[m - 1];
// two numbers that may be day and month in either order
const pairOk = (a, b) => dayOk(a, b) || dayOk(b, a);
const yearOk = (y) => y >= 1900 && y <= 2100;
const timeOk = (h, mi, sec, ampm) => (ampm ? h >= 1 && h <= 12 : h <= 23) && mi <= 59 && (sec === undefined || sec <= 59);
const num = (x) => (x === undefined ? undefined : Number(x));
/** @type {{example: string, unlisted?: boolean, re: RegExp, ok: (m: RegExpExecArray) => boolean, prefix?: RegExp}[]} */
const TRAILING_FORMS = [
  { example: 'Dec 8, 2026', re: new RegExp(`^${WEEKDAY}${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(?:(\\d{4})|'(\\d{2})))?`, 'i'), ok: (m) => dayOk(Number(m[2]), monthNo(m[1])) && (m[3] === undefined || yearOk(Number(m[3]))) },
  { example: 'Dec 8th', re: new RegExp(`^${WEEKDAY}${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)(?![a-z0-9])`, 'i'), ok: (m) => dayOk(Number(m[2]), monthNo(m[1])) },
  { example: '8 Dec', re: new RegExp(`^${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?\\.?[\\s-]+${MON}(?:[\\s,-]+(?:(\\d{4})|'(\\d{2})))?`, 'i'), ok: (m) => dayOk(Number(m[1]), monthNo(m[2])) && (m[3] === undefined || yearOk(Number(m[3]))) },
  { example: '8 December 2026', re: new RegExp(`^${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}\\s+(\\d{4})`, 'i'), ok: (m) => dayOk(Number(m[1]), monthNo(m[2])) && yearOk(Number(m[3])) },
  { example: '2026-12-08T10:42Z', re: /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s?(?:z|utc|[+-]\d{2}:?\d{2}))?/i, ok: (m) => yearOk(Number(m[1])) && dayOk(Number(m[3]), Number(m[2])) && timeOk(Number(m[4]), Number(m[5]), num(m[6]), false) },
  { example: '2026-12-08', re: /^(\d{4})-(\d{2})-(\d{2})(?![\d:])/, ok: (m) => yearOk(Number(m[1])) && dayOk(Number(m[3]), Number(m[2])) },
  { example: '8/12', re: /^(\d{1,2})\/(1[0-2])(?![\d/])/, ok: (m) => dayOk(Number(m[1]), Number(m[2])) },
  { example: '12/8/26', re: /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/, ok: (m) => pairOk(Number(m[1]), Number(m[2])) && (m[3].length === 2 || yearOk(Number(m[3]))) },
  { example: '08.12.', re: /^(\d{1,2})\.(\d{1,2})\.(?:(\d{4}|\d{2})(?![\d.]))?/, ok: (m) => pairOk(Number(m[1]), Number(m[2])) && (m[3] === undefined || m[3].length === 2 || yearOk(Number(m[3]))) },
  { example: '10:42 AM', re: /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s?([ap]m))?(?![a-z\d])/i, ok: (m) => timeOk(Number(m[1]), Number(m[2]), num(m[3]), Boolean(m[4])) },
  { example: '2pm', re: /^(\d{1,2})\s?([ap]m)(?![a-z\d])/i, ok: (m) => timeOk(Number(m[1]), 0, undefined, true) },
  { example: 'v2', re: /^v\d+(?:\.\d+)*(?:-[a-z0-9.]+)?(?:\s+\d+)?(?![a-z\d.])/i, ok: () => true },
  { example: '1.4.1 (57)', re: /^\d+(?:\.\d+){2,}(?:-[a-z0-9.]+)?(?:\s+\d+)?(?![a-z\d.])/i, ok: () => true },
  { example: '1.4 (57)', unlisted: true, re: /^v?\d+\.\d+(?:\s+\d+)?(?![a-z\d.])/i, ok: () => true, prefix: /^(?:in|since)$/i },
];
const PREFIXES = /^(in|on|at|by|since)\s+/i;
/** Read up to three trailing forms, each a complete valid match. @param {string} rest */
function trailingOk(rest) {
  let r = rest;
  for (let n = 0; n < 3; n++) {
    r = r.replace(/^[\s.!:;,"'–—-]+/, '');
    if (r === '') return true;
    const pre = PREFIXES.exec(r);
    const word = pre?.[1];
    if (pre) r = r.slice(pre[0].length);
    let hit = null;
    for (const f of TRAILING_FORMS) {
      if (f.prefix && !(word && f.prefix.test(word))) continue;
      const m = f.re.exec(r);
      if (m && f.ok(m) && (!hit || m[0].length > hit.length)) hit = m[0];
    }
    if (!hit) return false;
    r = r.slice(hit.length);
    if (r !== '' && !/^[\s.!:;,"'–—-]/.test(r)) return false;
  }
  return r.replace(/^[\s.!:;,"'–—-]+/, '') === '';
}
/** One example of each trailing form that is ignored, for the tests and the rule text. */
export const DATE_FORMS = TRAILING_FORMS.filter((f) => !f.unlisted).map((f) => f.example);
const CLOSED_START = /^(?:closed|done|resolved|fixed|completed|complete|duplicate|won'?t[ _-]?(?:fix|do)|wont[ _-]?(?:fix|do))(?![\p{L}\p{N}])/iu;

/** Happy emoticons that may stand beside a closed word (anything else made of : ; = and a bracket keeps the row an item). */
export const HAPPY_EMOTICONS = [':)', ':-)', ';)', ';-)', '=)', ':D', '(:'];
const HAPPY = new RegExp(HAPPY_EMOTICONS.map((e) => e.replace(/[()]/g, '\\$&')).join('|'), 'g');
// any other emoticon, and an empty box ("[ ]", "( )"): not a closed status
const EMOTICON = /[:;=][-'^o]?[([{\\/|<>sSpPoO@*]|[)\]}/\\|>][-']?[:;=]/;
const EMPTY_BOX = /[[(]\s*[\])]/;

/**
 * Does the WHOLE status cell say closed? See closedRule() for what is ignored. Anything else counts: another word ("Done - not
 * for me", "Closed (still broken on iPad)") or a question mark ("Resolved?"), so a status the tester was unsure of never closes a
 * row. @param {string} cell
 */
export function wholeClosedWord(cell) {
  const raw = String(cell).replace(HAPPY, ' ');
  if (EMOTICON.test(raw) || EMPTY_BOX.test(raw)) return false;
  const t = tidy(raw);
  const head = CLOSED_START.exec(t);
  return head !== null && trailingOk(t.slice(head[0].length));
}
