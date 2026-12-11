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
const CLOSED_WORD = /^(?:closed|done|resolved|fixed|complete|completed)$|^(?:won'?t|wont)[ _-]?(?:fix|do)$|^duplicate$/i;
const START_WORD = /^(?:closed|done|resolved|fixed|complete|completed|duplicate|won'?t[ _-]?(?:fix|do)|wont[ _-]?(?:fix|do))\b/i;

/** The rule for a status column, as one sentence fragment: README, the agent instructions and `add --help` all print this text. */
export function closedRule() {
  const words = `${CLOSED_WORDS.slice(0, -1).join(', ')} or ${CLOSED_WORDS.at(-1)}`;
  return `${words}, as the whole cell (capitals, quote marks and apostrophes of any kind, the marks . ! : ; , and brackets of any kind, only these marks beside the word: ${POSITIVE_MARKS.join(' ')} (with skin tones), so any other emoji or symbol, a question mark, a cross, an empty box or a sad or unlisted emoticon included, keeps the row an item; the happy emoticons are ${HAPPY_EMOTICONS.join(' ')}, and up to three trailing dates, times or versions, each in exactly one of these forms, with or without "in", "on", "at", "by" or "since" before it, and a hyphen, en dash, em dash, comma or colon before it: ${DATE_FORMS.join(', ')}, do not matter; a two-part version such as 1.4 (57) only after "in" or "since"; any other date or time ("14h00", "Fixed in build 57") keeps the row an item; a question mark or any other word keeps the row an item, flagged with that text)`;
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

const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const WEEKDAY = '(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?,?\\s+)?';
const YEAR = "(?:\\d{4}|'\\d{2})";
// the only trailing forms that are ignored (DATE_FORMS lists one of each; anything else keeps the row flagged)
const TRAILING_FORMS = [
  `${WEEKDAY}${MON}\\s+${DAY}(?:,?\\s+${YEAR})?`, // Dec 8, 2026   Tue Dec 8
  `${WEEKDAY}${DAY}\\.?[\\s-]+${MON}(?:[\\s,-]+${YEAR})?`, // 8 Dec   8th Dec   8. Dec   8-Dec-2026   Tue 8 Dec   8 Dec '26
  '\\d{4}-\\d{2}-\\d{2}[T ]\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:\\s?(?:z|utc|[+-]\\d{2}:?\\d{2}))?', // 2026-12-08T10:42Z
  '\\d{1,2}/(?:1[0-2])(?:/\\d{2,4})?|\\d{1,2}/\\d{1,2}/\\d{2,4}|\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2,4})?|\\d{4}-\\d{2}-\\d{2}', // 8/12   12/8/26   08.12.   2026-12-08 (not 1/2: a fraction)
  '\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[ap]m)?|\\d{1,2}\\s?[ap]m', // 10:42 AM   2pm
  'v\\d+(?:\\.\\d+)*(?:-[a-z0-9.]+)?(?:\\s+\\d+)?|\\d+(?:\\.\\d+){2,}(?:-[a-z0-9.]+)?(?:\\s+\\d+)?', // v2   1.3.0   2.0.1-beta   1.4.1 (57); a bare 50.5 is a number
];
const TRAILING = new RegExp(`(?:\\s*[-–—,:]\\s*|\\s+)(?:(?:in|on|at|by|since)\\s+)?(?:${TRAILING_FORMS.join('|')})\\s*$`, 'i');
// a two-part version (1.4, optionally with a build number) only after "in" or "since"; alone it could be a number
const TRAILING_VERSION = /(?:\s*[-–—,:]\s*|\s+)(?:in|since)\s+v?\d+\.\d+(?:\s+\d+)?\s*$/i;
/** One example of each trailing form that is ignored, for the tests and the rule text. */
export const DATE_FORMS = ['Dec 8, 2026', '8 Dec', '8th Dec', '8. Dec', '8-Dec-2026', "8 Dec '26", 'Tue 8 Dec', '8/12', '12/8/26', '08.12.', '2026-12-08', '2026-12-08T10:42Z', '10:42 AM', '2pm', 'v2', '1.3.0', '2.0.1-beta', '1.4.1 (57)'];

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
  let t = tidy(raw);
  for (let n = 0; n < 3; n++) t = t.replace(TRAILING, '').replace(TRAILING_VERSION, '').trim();
  t = t.replace(/[.!:;,"]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '');
  return CLOSED_WORD.test(t);
}
