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

const CLOSED_WORD = /^(?:closed|done|resolved|fixed|completed?)$|^(?:won'?t|wont) ?(?:fix|do)$|^duplicate$/i;
const START_WORD = /^(?:closed|done|resolved|fixed|completed?|duplicate|won'?t ?(?:fix|do)|wont ?(?:fix|do))\b/i;
/** Curly and other apostrophes and quotes become the plain ones, so "Won’t fix" is "Won't fix". @param {string} s */
const fold = (s) => String(s).replace(/[’‘ʼ´`′]/g, "'").replace(/[“”„]/g, '"');
/** The status cell starts with a closed word but says more, or is unsure of it ("Done - not for me", "Resolved?"). @param {string} cell */
export const startsClosed = (cell) => START_WORD.test(fold(cell).trim());

/**
 * Does the WHOLE status cell say closed? Capitals, curly or straight apostrophes and quotes, the marks . ! : ; , ( ) [ ], emoji and
 * a trailing date or version do not count. Anything else does: another word ("Done - not for me", "Closed (still broken on iPad)")
 * or a question mark ("Resolved?"), so a status the tester was unsure of never closes a row. @param {string} cell
 */
export function wholeClosedWord(cell) {
  let t = fold(cell).trim().replace(/\s*[-–,(]?\s*\(?(?:v?\d+(?:\.\d+)+|\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|\d{1,2}\s+[A-Za-z]{3,9}\.?(?:\s+\d{2,4})?)\)?\s*$/, '');
  t = t.replace(/[.!:;,()[\]"]+/g, ' ').replace(/\p{Extended_Pictographic}|️/gu, ' ').replace(/\s+/g, ' ').trim();
  return CLOSED_WORD.test(t);
}
