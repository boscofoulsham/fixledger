// CSV and tab-separated tables in a paste: form exports (Glint Forms, Tally, Typeform) and tracker exports (Trackr, Linear,
// Boardly, Glint Sheets).
//
// A header row is recognised by its shape, not by one column name: three or more short, non-empty cells that do not look like
// data, followed by rows with the same number of cells, plus one piece of evidence that it is a header (known column names, a
// question mark, an id or timestamp first column, or a column of dates, emails, numbers or ids in the rows below).
//
// Which columns are metadata is decided by the VALUES in the column, never by the wording of the question. A cell is skipped as
// metadata only when it is itself metadata-shaped (an email, a date, a number or rating, an id, a device or OS string, a person's
// name in a column that is about a person, a yes/no, a status word) or a short answer that repeats down an enum-like column.
// Every other cell with letters in it is an item (or, in a tracker, detail of the row's request when it is a short label).
// The wording of a question can only ADD a flag ("answer to a context question"), or veto an enum column; it never hides a cell.
//
// Formats: Glint Forms and Tally export CSV with one question per column; Trackr, Linear and Boardly export one row per issue or
// card. https://support.glint.com/docs/answer/139706 (Forms responses to Sheets),
// https://formtally.example/help/export-data, https://support.trackrco.com/trackr-software-cloud/docs/export-issues/

import { contentSigns } from './shapes.js';

/** @param {string} line @param {string} sep */
export function splitCells(line, sep) {
  if (sep === '\t') return line.split('\t').map((x) => x.trim());
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

export const HEADER_WORDS = new Set(
  ('summary title description subject issue issue-key key id status priority assignee reporter type issue-type t created updated labels sprint resolution ' +
    'completed-at created-at last-modified section/column assignee-email task-id card-name list-name card-id closed-at resolved-at updated-at start-date tags notes component components epic epic-link story-points due-date fix-version fix-versions severity owner name state team project cycle estimate points creator completed canceled archived url parent identifier').split(' '),
);
const TEXT_COLUMNS = ['summary', 'title', 'subject', 'description', 'name', 'issue', 'card-name'];
const DONE_DATE_COLUMNS = new Set(['completed', 'completed-at', 'completed-on', 'date-completed', 'closed-at', 'resolved-at']);
const FORM_FIRST = /^(?:timestamp|date|submitted(?: at)?|submission date|time|created(?: at)?|submission id|respondent id|response id|entry id|response|id|#|no\.?|ticket|key|issue key)$/i;
const NOT_FIXED = /\b(?:won'?t (?:do|fix)|wont ?(?:do|fix)|duplicate|cannot reproduce|can'?t reproduce|invalid|not a bug|declined|obsolete|incomplete|cancell?ed|rejected|as designed|works as intended)\b/i;
const CLOSED_STATUS = /^(?:closed|done|resolved|fixed|released|complete[d]?|verified|shipped|won'?t (?:do|fix)|wont ?(?:do|fix)|duplicate|invalid|cancell?ed|rejected|declined|obsolete)(?: ?[-–(].*)?$/i;
const STATUS_VOCAB = new Set(
  ("open new todo to-do to do doing in-progress in progress wip in-review in review review testing in-testing done closed fixed resolved complete completed released verified shipped won't-fix won't fix wont-fix wont fix won't-do won't do wont-do duplicate invalid cannot-reproduce cannot reproduce can't-reproduce needs-info needs info need-info blocked on-hold on hold backlog inbox triaged reopened re-opened planned cancelled canceled rejected declined accepted ready icebox later queued obsolete ready-for-review selected-for-development").split(' '),
);
const statusWord = (v) => STATUS_VOCAB.has(v.trim().toLowerCase().replace(/\s+/g, ' ')) || STATUS_VOCAB.has(v.trim().toLowerCase().replace(/\s+/g, '-'));

// ---- value shapes -------------------------------------------------------------------------------------------------------
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[A-Za-z]{2,}$/;
export const EMAIL_ANYWHERE = /[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[A-Za-z]{2,}/g;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s?[AaPp]\.?[Mm]\.?)?(?:\s?(?:GMT|UTC|BST|CET|CEST|EST|EDT|PST|PDT|Z)(?:[+-]\d{1,2}(?::?\d{2})?)?)?`;
const DATE_SHAPES = [
  new RegExp(String.raw`^\d{4}-\d{2}-\d{2}(?:[T ]${TIME}(?:Z|[+-]\d{2}:?\d{2})?)?$`),
  new RegExp(String.raw`^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}(?:,?\s+${TIME})?$`),
  new RegExp(String.raw`^\d{4}[/.]\d{1,2}[/.]\d{1,2}(?:,?\s+${TIME})?$`),
  new RegExp(String.raw`^(?:\d{1,2}\s+(?:${MONTHS})\.?,?\s+\d{2,4}|(?:${MONTHS})\.?\s+\d{1,2},?\s+\d{2,4})(?:,?\s+(?:at\s+)?${TIME})?$`, 'i'),
  new RegExp(`^${TIME}$`),
];
const NUMBER = /^[-+]?\d+(?:[.,]\d+)?\s*(?:\/\s*\d+|%|stars?|out of \d+|pts?|points?)?$/i;
const VERSION = /^v?\d+(?:\.\d+){1,3}(?:\s*\(\d+\))?$/i;
const ID = /^(?:#\d+|[A-Za-z]{1,6}-\d+|(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{5,16}|\d{4,})$/;
export const LINE_BREAK = ' ⏎ ';
const NO_ANSWER = /^(?:honestly |really |just |no, |nope, )?(?:nothing(?: really| else| much| at all| to (?:add|report)| for now)?|none(?: really)?|n\/?a|nope(?: nothing)?|nil|all good|all fine|no complaints|not really|no feedback|no comments?|no thanks|no thank you)[.!]*$/i;
const YESNO = /^(?:yes|no|y|n|true|false|n\/a|na|none|null|-|—|–)$/i;
const DEVICE_WORDS = new Set(
  'iphone ipad ipod orb watch pixel galaxy android ios ipados watchos macos mac laptop windows linux chrome chromium firefox safari edge samsung handset desktop laptop tablet phone mobile web browser app generation gen pro max plus mini se air ultra lite fold flip xl fe and the th rd nd st'.split(' '),
);
const MODEL = /^[A-Za-z]{0,3}\d+[A-Za-z0-9.]*$/;
const PERSON_HEAD = /\b(?:name|reported by|reporter|assignee|assigned to|author|creator|owner|tester|from|who|by|user|respondent|submitted by)\b/i;
const REQUEST_HEAD = /\b(?:feature|add|change|improv\w*|wrong|problem|issue|bug|feedback|suggest\w*|idea|want|wish|request|missing|fix|anything|else|other|comment\w*|happened|like|dislike|hate|love|broke\w*|annoy\w*|notes?|steps|describe|tell)\b/i;

/** The kind of metadata a single cell is shaped like, or null. @param {string} v */
export function cellShape(v) {
  const t = v.trim();
  if (!t) return null;
  if (EMAIL.test(t)) return 'email';
  if (DATE_SHAPES.some((r) => r.test(t))) return 'date';
  if (NUMBER.test(t) || VERSION.test(t)) return 'number';
  if (YESNO.test(t)) return 'yesno';
  if (NO_ANSWER.test(t)) return 'none';
  if (ID.test(t) && !/\s/.test(t)) return 'id';
  if (statusWord(t)) return 'status';
  const words = t.split(/[\s·,/|]+/).filter(Boolean);
  if (words.length > 0 && words.length <= 9 && /[A-Za-z]/.test(t) && words.every((w) => DEVICE_WORDS.has(w.toLowerCase().replace(/[()]/g, '')) || MODEL.test(w.replace(/[()]/g, '')) || /^\(?\d+(?:st|nd|rd|th)\)?$/i.test(w)) && words.some((w) => DEVICE_WORDS.has(w.toLowerCase().replace(/[()]/g, '')) && !['and', 'the', 'app', 'plus', 'max', 'pro', 'mini', 'air', 'ultra', 'lite', 'th', 'rd', 'nd', 'st', 'generation', 'gen', 'se', 'fold', 'flip', 'xl', 'fe'].includes(w.toLowerCase()))) return 'device';
  return null;
}

/** Is the text short, plain and free of anything that sounds like a request or a problem? @param {string} v @param {(t: string) => boolean} signal */
function plainShort(v, signal) {
  const t = v.trim();
  return t.length > 0 && t.length <= 30 && t.split(/\s+/).length <= 3 && /^[\p{L}\p{N} '’&/.()-]+$/u.test(t) && !signal(t) && contentSigns(t) === null;
}

// ---- header detection ---------------------------------------------------------------------------------------------------
/** A row of cells that could be a header: nothing in it looks like data or like a sentence. @param {string[]} cells */
function headerShape(cells) {
  if (cells.length < 3 || cells.length > 40) return false;
  let letters = 0;
  for (const c of cells) {
    if (!c || c.length > 100) return false;
    if (c.split(/\s+/).length > 12) return false;
    if (['email', 'date', 'number', 'id'].includes(cellShape(c) ?? '')) return false;
    if (/[.!]$/.test(c)) return false;
    if (/\p{L}/u.test(c) || c === '#') letters += 1;
  }
  return letters >= cells.length && new Set(cells.map((c) => c.toLowerCase())).size >= cells.length - 1;
}

/**
 * Is `lines[i]` the header row of a table? @param {string[]} lines @param {number} i
 * @returns {null|{sep: string, cells: string[], form: boolean}}
 */
export function headerAt(lines, i) {
  const line = (lines[i] ?? '').trim();
  if (!line || /^>/.test(line)) return null;
  for (const sep of ['\t', ',']) {
    if (!line.includes(sep)) continue;
    const cells = splitCells(line, sep);
    if (!headerShape(cells)) continue;
    const cols = cells.map((c) => c.toLowerCase().replace(/\s+/g, '-'));
    const known = cols.filter((c) => HEADER_WORDS.has(c)).length;
    const knownRule = cols.every((c) => c.length <= 24) && known >= 2 && (known >= cols.length * 0.6 || (known >= 3 && cols.some((c) => TEXT_COLUMNS.includes(c))));
    const question = cells.some((c) => /\?\s*$/.test(c));
    const firstCol = FORM_FIRST.test(cells[0]) && cells.every((c) => c.length <= 80) && (/^(?:timestamp|date|submitted|submission date|time|created)/i.test(cells[0]) || question || known >= 1 || cells.length >= 4);
    let dataEvidence = false;
    if (!knownRule && !firstCol && !question) {
      // the rows below: the next non-blank line has the same number of cells, and one column is dates, emails, numbers or ids
      for (let j = i + 1; j < lines.length && j <= i + 4; j++) {
        if (!lines[j].trim()) continue;
        const rc = splitCells(lines[j].trim(), sep);
        if (rc.length === cells.length && rc.some((c) => ['date', 'email', 'number', 'id'].includes(cellShape(c) ?? '')) && cells.reduce((n, c) => n + c.split(/\s+/).length, 0) / cells.length <= 5) dataEvidence = true;
        break;
      }
    }
    if (!(knownRule || firstCol || question || dataEvidence)) continue;
    const form = question || /^(?:timestamp|submitted|submission|respondent|response)/i.test(cells[0]);
    return { sep, cells, form };
  }
  return null;
}

/**
 * Every table of a paste: header lines, and the rows under each (the following lines with the same number of cells). Also lone CSV
 * rows with no header, which are never one raw item. @param {string[]} lines
 */
export function detectTables(lines) {
  /** @type {Map<number, any>} */
  const headerLines = new Map();
  /** @type {Map<number, {T: any, cells: string[]}>} */
  const rowLines = new Map();
  const nb = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  for (let k = 0; k < nb.length; k++) {
    const i = nb[k];
    const h = headerAt(lines, i);
    if (!h) {
      const loose = looseCsvRow(lines[i].trim());
      if (loose) rowLines.set(i, { T: loose.T, cells: loose.cells });
      continue;
    }
    const rows = [];
    let j = k + 1;
    for (; j < nb.length; j++) {
      const c = splitCells(lines[nb[j]].trim(), h.sep);
      if (c.length !== h.cells.length || /^>/.test(lines[nb[j]].trim())) break;
      rows.push({ idx: nb[j], cells: c });
    }
    const T = analyse(h, rows.map((r) => r.cells));
    headerLines.set(i, T);
    for (const r of rows) rowLines.set(r.idx, { T, cells: r.cells });
    k = j - 1;
  }
  return { headerLines, rowLines };
}

/** A CSV row with no header above it: four or more cells and a date or an email among them. @param {string} line */
function looseCsvRow(line) {
  if (!line.includes(',') || /^>/.test(line)) return null;
  const cells = splitCells(line, ',');
  if (cells.length < 4) return null;
  const shaped = cells.filter((c) => ['date', 'email'].includes(cellShape(c) ?? '')).length;
  if (shaped === 0 || cells.filter((c) => /\p{L}{3}/u.test(c) && !cellShape(c)).length === 0) return null;
  return { cells, T: { loose: true, sep: ',', heads: cells.map(() => ''), cols: cells.map(() => ''), form: true, cellsN: cells.length, meta: cells.map(() => ({ meta: false, enum: false })), status: -1, primary: -1 } };
}

// ---- columns ------------------------------------------------------------------------------------------------------------
/**
 * Decide, from the values, which columns are metadata. @param {{sep: string, cells: string[], form: boolean}} h @param {string[][]} rows
 */
function analyse(h, rows) {
  const heads = h.cells;
  const cols = heads.map((c) => c.toLowerCase().replace(/\s+/g, '-'));
  const k = heads.length;
  // anything that sounds like a request or a problem keeps a cell out of an enum column
  const signal = (t) => /\b(?:not|no|never|can'?t|won'?t|doesn'?t|don'?t|isn'?t|still|again|broken|crash\w*|missing|wrong|slow|please|add|fix|want|need|should|could|would|wish|more|less|too|stuck|fail\w*|freez\w*|hang\w*|lag\w*|better|worse)\b|n't|[?!]/i.test(t);
  const meta = [];
  for (let j = 0; j < k; j++) {
    const vals = rows.map((r) => (r[j] ?? '').trim()).filter(Boolean);
    const shapes = vals.map((v) => cellShape(v));
    const shaped = shapes.filter(Boolean).length;
    const personHead = PERSON_HEAD.test(heads[j]);
    const isName = (v) => personHead && v.split(/\s+/).length <= 3 && v.length <= 40 && v.split(/\s+/).every((x) => /^\p{Lu}[\p{L}'’.-]*$/u.test(x));
    // short answers that repeat down the column ("Guest list", "Menu", "Shopping split")
    const counts = new Map();
    for (const v of vals) counts.set(v.toLowerCase(), (counts.get(v.toLowerCase()) ?? 0) + 1);
    const repeated = vals.filter((v) => (counts.get(v.toLowerCase()) ?? 0) >= 2).length;
    const enumOk = vals.length >= 2 && repeated * 2 >= vals.length && vals.every((v) => plainShort(v, signal)) && !REQUEST_HEAD.test(heads[j]);
    const metaCount = vals.filter((v, x) => shapes[x] || isName(v) || (enumOk && plainShort(v, signal))).length;
    const col = vals.length > 0 && metaCount * 10 >= vals.length * 7 && (shaped > 0 || enumOk || (personHead && vals.every(isName)) || vals.every((v) => isName(v)));
    meta.push({ meta: col, enum: enumOk, name: personHead, isName, values: vals.length });
  }
  // a status column: most of its cells are status words
  let status = -1;
  for (let j = 0; j < k; j++) {
    const vals = rows.map((r) => (r[j] ?? '').trim()).filter(Boolean);
    if (vals.length > 0 && vals.length >= 2 && vals.filter(statusWord).length * 10 >= vals.length * 6) {
      status = j;
      break;
    }
  }
  if (status < 0) status = ['status', 'list-name', 'state', 'stage'].map((c) => cols.indexOf(c)).find((i) => i >= 0) ?? -1;
  const freeNonMeta = [];
  for (let j = 0; j < k; j++) if (j !== status && !meta[j].meta) freeNonMeta.push(j);
  // the column that holds the request itself: a title-like heading first, else the longest answers
  const TITLEISH = /^(?:summary|title|subject|issue|card-name|name|what'?s-wrong|what-went-wrong|what-happened|problem|bug|feedback|request|description|what-is-wrong|what-was-wrong)/i;
  const avg = (j) => rows.reduce((n, r) => n + (r[j] ?? '').length, 0) / Math.max(1, rows.length);
  let primary = freeNonMeta.find((j) => TITLEISH.test(cols[j]) && !/^description/.test(cols[j]));
  if (primary === undefined) primary = freeNonMeta.find((j) => /^(?:summary|title|subject|issue|card-name|name)$/.test(cols[j]));
  if (primary === undefined && !h.form) primary = [...freeNonMeta].sort((a, b) => avg(b) - avg(a))[0];
  if (primary === undefined && freeNonMeta.length > 0) primary = freeNonMeta[0];
  const titleCol = primary !== undefined && /^(?:summary|title|subject|issue|card-name|name)$/.test(cols[primary]);
  return {
    sep: h.sep, heads, cols, form: h.form, meta, free: freeNonMeta, primary: primary ?? -1, titleCol, status,
    completed: cols.findIndex((c) => DONE_DATE_COLUMNS.has(c)), resolution: cols.indexOf('resolution'), cellsN: k, signal,
  };
}

const CONTEXT_Q = /\b(?:what were you doing|what were you trying|where were you|when did|describe|steps|context|how did you|which screen|which part|what screen|what page|which page|using)\b/i;
/** Does the question ask for the setting rather than for a problem or a wish? Used only to add a flag. @param {string} h */
export function isContextQuestion(h) {
  return CONTEXT_Q.test(h);
}

/**
 * What one row of a table says: the closed state, the free-text cells (the request first), the short labels that are detail of it.
 * @param {any} T @param {string[]} cells
 */
export function rowOf(T, cells) {
  const get = (j) => (cells[j] ?? '').trim();
  const stat = T.status >= 0 ? get(T.status) : '';
  const done = T.completed >= 0 ? get(T.completed) : '';
  const reso = T.resolution >= 0 ? get(T.resolution) : '';
  const byStatus = stat && CLOSED_STATUS.test(stat);
  const byDate = done && !/^(?:no|false|n\/a|-|0)$/i.test(done);
  const closed = byStatus ? `Status: ${stat}` : byDate ? `Completed: ${done}` : '';
  const notFixed = NOT_FIXED.test(`${stat} ${reso}`);
  const display = cells.map((c) => c).join(T.sep === '\t' ? '\t' : ',').replace(EMAIL_ANYWHERE, '<email>');
  /** @type {{text: string, header: string, col: number}[]} */
  const cands = [];
  /** @type {string[]} */
  const details = [];
  for (let j = 0; j < T.cellsN; j++) {
    const whole = get(j);
    if (!whole || !/\p{L}/u.test(whole) || j === T.status) continue;
    // a quoted cell that runs over several lines holds one answer per line
    for (const v of whole.split(LINE_BREAK).map((x) => x.trim()).filter(Boolean)) {
      if (!/\p{L}/u.test(v)) continue;
      if (T.loose) {
        if (!cellShape(v)) cands.push({ text: v, header: '', col: j });
        continue;
      }
      const m = T.meta[j];
      if (m.meta && (cellShape(v) || m.isName?.(v) || (m.enum && plainShort(v, T.signal)))) continue;
      // a cell that is itself an email, a date, a number, an id or a device string is not an answer, whatever its column
      if (cellShape(v)) continue;
      cands.push({ text: v, header: T.heads[j], col: j });
    }
  }
  // the request first: the primary column, else the leftmost answer
  const p = cands.findIndex((c) => c.col === T.primary);
  if (p > 0) cands.unshift(...cands.splice(p, 1));
  const primaryIsTitle = p >= 0 && !T.form && !T.loose;
  // in a tracker (not a form) a short label next to the title ("Screen: Reminders", "Labels: money") is detail of the request
  let rest = cands.slice(1);
  if (!T.form && !T.loose && cands.length > 0 && cands[0].col === T.primary) {
    const keep = [];
    for (const c of rest) {
      if (plainShort(c.text, T.signal)) details.push(`${c.header}: ${c.text}`);
      else keep.push(c);
    }
    rest = keep;
  }
  return { closed, fixed: !notFixed, display, text: cands[0]?.text ?? '', header: cands[0]?.header ?? '', extra: rest, details, multi: cands.length >= 2 && T.form, form: Boolean(T.form), titleCell: Boolean(primaryIsTitle), loose: Boolean(T.loose), hasCands: cands.length > 0 };
}

// ---- feedback metadata lines ----------------------------------------------------------------------------------------------
// What an App Store Connect / TestFlight feedback entry carries around the comment, copied from the web page or the mail:
// "Feedback from Odette Marsh", "Tidewatch 1.4 (88)", "iPhone · iOS 18.2", "Submitted 3 Dec 2026 at 07:41",
// "Jonas Pike · 1 Dec 2026 at 19:04", a bare email address, "Screenshot feedback". Only the whole line in one of these shapes counts.
const APP_VERSION = /^[\p{L}\p{N}][\p{L}\p{N}' &.+-]{0,40}?\s+v?\d+(?:\.\d+){1,3}\s*\(\d+\)$/u;
const EXTRA_PIECE = /^(?:battery\s+\d+%|\d+%\s+battery|wi-?fi|cellular|lte|5g|4g|3g|offline|online|charging|portrait|landscape|dark mode|light mode|[a-z]{2}[-_][A-Za-z]{2})$/i;
const PERSON = String.raw`\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*){0,3}`;
const FEEDBACK_LABEL = new RegExp(String.raw`^(?:(?:screenshot|crash|beta|app|tester|build) feedback\s*:?|feedback from\s+(?:${PERSON}|\S+@\S+))$`, 'iu');
const DATE_LEAD = /^(?:submitted|sent|received|date|posted|on)\s*:?\s+/i;
/** 'label' | 'email' | 'version' | 'device' | 'date' | 'name-date' when the whole line is feedback metadata, else null. @param {string} s */
export function feedbackMetaLine(s) {
  const t = s.trim();
  if (!t || t.length > 120) return null;
  if (FEEDBACK_LABEL.test(t)) return 'label';
  if (EMAIL.test(t)) return 'email';
  const pieces = t.split(/\s+[·•|]\s+/);
  const pieceOk = (p, i) => (i === 0 && APP_VERSION.test(p)) || cellShape(p) === 'device' || EXTRA_PIECE.test(p);
  if (pieces.every(pieceOk) && (pieces.length > 1 || APP_VERSION.test(t))) return APP_VERSION.test(pieces[0]) ? 'version' : 'device';
  const dateOnly = (x) => {
    const d = x.replace(DATE_LEAD, '').replace(/\s+at\s+/i, ' ').replace(/,\s*(?=\d{1,2}:)/, ' ');
    return DATE_SHAPES.some((r) => r.test(d.trim()));
  };
  if (DATE_LEAD.test(t) && dateOnly(t)) return 'date';
  const nd = t.match(new RegExp(String.raw`^(${PERSON})\s+[·•|–-]\s+(.+)$`, 'u'));
  if (nd && dateOnly(nd[2])) return 'name-date';
  return null;
}
