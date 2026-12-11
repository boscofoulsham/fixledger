// Tables: the second of the two input forms of `fixledger add`. A table is a .csv or .tsv file, or any input with --csv, and the
// request column(s) are named with --column "<header>". Nothing is guessed: no header detection, no metadata columns, no
// question wording. The helpers here read records (quotes may span lines), match header names, read one status word and mask
// email addresses.

const EMAIL_ANYWHERE = /[^\s@,;<>"()]{1,64}@[^\s@,;<>"()]{1,255}\.[A-Za-z]{2,}/g;

/** An email address with its local part masked: ana.brook@example.com becomes a***@example.com. @param {string} s */
export function maskEmails(s) {
  const t = String(s);
  if (!t.includes('@')) return t;
  return t.replace(EMAIL_ANYWHERE, (m) => `${m[0]}***${m.slice(m.lastIndexOf('@'))}`);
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
const CLOSED_WORD = /^(?:closed|done|resolved|fixed|complete|completed)$|^(?:won'?t|wont) ?(?:fix|do)$|^duplicate$/i;
const START_WORD = /^(?:closed|done|resolved|fixed|complete|completed|duplicate|won'?t ?(?:fix|do)|wont ?(?:fix|do))\b/i;

/** The rule for a status column, as one sentence fragment: README, the agent instructions and `add --help` all print this text. */
export function closedRule() {
  const words = `${CLOSED_WORDS.slice(0, -1).join(', ')} or ${CLOSED_WORDS.at(-1)}`;
  return `${words}, as the whole cell (capitals, quote marks and apostrophes of any kind, the marks . ! : ; , and brackets of any kind, emoji with their skin tones and flags, check marks, and a trailing date, time or version, with or without "in", "on", "at", "by" or "since" before it, such as ${DATE_FORMS.join(', ')} do not matter; a question mark or any other word keeps the row an item, flagged with that text)`;
}

/** Curly, corner, full-width and other apostrophes and quotes become the plain ones, so "Won’t fix" is "Won't fix". @param {string} s */
const fold = (s) => String(s).replace(/[’‘ʼ´`′‛＇]/g, "'").replace(/[“”„‟＂]/g, '"');
// emoji, skin-tone modifiers, flags (regional indicators), joiners, variation selectors and the check marks that are not emoji
const MARKS = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|[\u2713\u2714\u2705\u2611]/gu;
// every opening, closing, initial and final quotation mark and bracket of any script: « » ‹ › ‚ „ 「 」 『 』 ( ) [ ] { } 〈 〉 and so on
const BRACKETS = /[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/gu;
/** The cell without emoji, brackets and quote marks of any script, and without straight quotes around it. @param {string} cell */
const tidy = (cell) => fold(cell).replace(MARKS, ' ').replace(BRACKETS, ' ').replace(/\s+/g, ' ').trim().replace(/^["'\s]+|["'\s]+$/g, '');
/** The status cell starts with a closed word but says more, or is unsure of it ("Done - not for me", "Resolved?"). @param {string} cell */
export const startsClosed = (cell) => START_WORD.test(tidy(cell));

const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
// a date, a time or a version at the end of the cell: "Dec 8, 2026", "8 Dec", "8th Dec", "8-Dec-2026", "8/12", "08.12.", "2026-12-08", "10:42 AM", "v2", "1.3.0", "2.0.1-beta"
const TRAILING = new RegExp(`(?:\\s*[-–,:]\\s*|\\s+)(?:(?:in|on|at|by|since|as of)\\s+)?(?:${MON}\\s+${DAY}(?:,?\\s+\\d{2,4})?|${DAY}[\\s-]+${MON}(?:[\\s,-]+\\d{2,4})?|\\d{1,4}[/.-]\\d{1,2}(?:[/.-]\\d{1,4})?\\.?|\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[ap]m)?|v\\d+(?:\\.\\d+)*(?:-[a-z0-9.]+)?|\\d+(?:\\.\\d+)+(?:-[a-z0-9.]+)?)\\s*$`, 'i');
/** The forms the rule text lists, for the tests and the README. */
export const DATE_FORMS = ['Dec 8, 2026', '8 Dec', '8th Dec', '8-Dec-2026', '8/12', '12/8/26', '08.12.', '2026-12-08', '10:42 AM', 'v2', '1.3.0', '2.0.1-beta'];

/**
 * Does the WHOLE status cell say closed? See closedRule() for what is ignored. Anything else counts: another word ("Done - not
 * for me", "Closed (still broken on iPad)") or a question mark ("Resolved?"), so a status the tester was unsure of never closes a
 * row. @param {string} cell
 */
export function wholeClosedWord(cell) {
  let t = tidy(cell);
  for (let n = 0; n < 3; n++) t = t.replace(TRAILING, '').trim();
  t = t.replace(/[.!:;,"]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '');
  return CLOSED_WORD.test(t);
}
