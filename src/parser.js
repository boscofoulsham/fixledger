/* eslint-disable no-irregular-whitespace -- the patterns below name the odd spaces on purpose */
// The two input forms of `fixledger add`.
//
//   A plain list: one request per line. A leading list marker (- * + • 1. 1) and a checkbox) is taken off, blank lines are
//   ignored, and "## Section" headings set the place context (tags) of the lines below them. Every other line is an item. There is
//   no chat, email, header, quote or confirmation parsing: messy feedback is converted into this list first (the instructions
//   fixledger writes for the coding agent say how). A line that looks like a pasted chat or email is still added, with one warning.
//
//   A table (parseTable): a .csv or .tsv file, or --csv, with the request column(s) named with --column. Nothing is guessed.
//
// Every non-blank line leaves a trace: an item (the line as typed is kept when it differs from the text), or an entry in `skipped`
// with the reason.

import { maskEmails, readRecords, wholeClosedWord, startsClosed } from './tables.js';
import { UserError } from './util.js';

// a whole escape sequence (colour, cursor, title) goes first, so no "[31m" is left behind
// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;?]*[!-/]*[@-~]|\u001b\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)|\u009b[0-9;?]*[!-/]*[@-~]/g;
// the other control characters go too (tab and line breaks stay)
// eslint-disable-next-line no-control-regex
export const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const ZERO_WIDTH = /[​-‏⁠﻿]/g;
const ODD_SPACES = /[  -   　]/g;

/** @param {string} s */
export function clean(s) {
  return s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/\s+/g, ' ').trim();
}

/** @param {string} s */
export function slugTag(s) {
  return clean(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

const MARKER = /^(?:[-*+•]|\d{1,4}[.)])(?:\s+|$)/;
const CHECKBOX = /^\[[ xX]\]\s+/;
// only "## " and deeper are headings: a line that starts with a single "# " ("# of sets resets to 3") is a request
const HEADING = /^(#{2,6})\s+(.*?)\s*#*\s*$/;

// What a pasted chat, e-mail or ticket looks like, to warn (never to skip). The README prints this list.
const DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*';
const CLOCK = '\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[AaPp][Mm])?';
export const PASTED_PATTERNS = [
  ['a bracketed or leading date and time: [07.12.26 19:04], 12/07/2026, 19:04', /^\[?\d{1,2}[./]\d{1,2}[./]\d{2,4},?\s+\d{1,2}:\d{2}/],
  ['a bracketed clock time: [19:04]', /^\[\d{1,2}:\d{2}/],
  ['a name before a bracketed date and time', /^\S.{0,40}\s\[\d{1,2}[./]\d{1,2}[./]\d{2,4}[ ,]+\d{1,2}:\d{2}/],
  ['a name followed by a time on its own line (Slack, Teams, transcripts): Hollis Varga 10:42 AM', new RegExp(`^\\p{Lu}[\\p{L}.'-]*(?: \\p{Lu}[\\p{L}.'-]*){0,3},?\\s+${CLOCK}$`, 'u')],
  ['a day name or Today/Yesterday with a time (Messages): Today 18:03, Tue 6:03 PM', new RegExp(`^(?:Today|Yesterday|${DAY})(?:,?\\s+(?:at\\s+)?)${CLOCK}$`, 'i')],
  ['a delivery receipt: Delivered, Read 18:31', /^(?:Delivered|Read(?:\s+\d{1,2}:\d{2}.*)?)$/],
  ['a name and a date with a time (help desks): Noor Halvey - Dec 9, 2026 08:14', /^.{1,60}\s[—–-]\s*[A-Z][a-z]{2} \d{1,2},? \d{4}(?: at)?,? \d{1,2}:\d{2}/],
  ['a ticket header: Ticket #, Status:, Priority:, Requester:, Assignee:, Reporter:', /^(?:Ticket\s*#|(?:Status|Priority|Requester|Assignee|Reporter|Created|Updated):)/i],
  ['a GitHub issue copy: "opened this issue", "<name> commented", Labels, Assignees', /\bopened this (?:issue|pull request)\b|^\S+ commented\b|^(?:Labels|Assignees)$/],
  ['a bare clock line (Android Messages): 12:41 PM', /^\d{1,2}:\d{2}(?:\s?[ap]m)?$/i],
  ['a name, a dot and a date or age (Intercom, Figma, forums): Wren Abara · 9 Dec 10:02, Bea Lund · 2d', /^.{1,60}\s·\s(?:\d{1,2} [A-Z][a-z]{2}\b.*|\d+\s?(?:s|m|h|d|w|mo|y)\b.*|(?:today|yesterday)\b.*)$/i],
  ['a comment footer or vote count: Reply · Resolve, ▲ 14 ▼', /^(?:Reply\s·\s.*|[▲△]\s?\d+\s?[▼▽])$/],
  ['a speaker label for you: You:', /^You:\s/],
  ['a Zoom chat line: 10:02:15 From Name to Everyone:', /^\d{1,2}:\d{2}:\d{2}\s+From\s+.+\s+to\s+.+:?$/i],
  ['a Telegram line: Name, [9 Dec 2026 at 21:14]:', /^.{1,60},\s\[\d{1,2} [A-Z][a-z]{2} \d{4} at \d{1,2}:\d{2}\]:?$/],
  ['a Mastodon footer: 2h · Reply · Boost, 45m · 2 boosts', /^\d+\s?(?:s|m|h|d|w)\s·\s.*(?:Reply|Boost|boosts?|favourites?)\b.*$/],
  ['a comment time (Google Docs): 10:14 AM Dec 9', /^\d{1,2}:\d{2}\s?[AP]M\s[A-Z][a-z]{2}\s\d{1,2}$/],
  ['a card line (Trello): Name  9 Dec at 14:02, Checklist 1/3', /^(?:Checklist\s\d+\/\d+|.{1,40}\s\d{1,2} [A-Z][a-z]{2} at \d{1,2}:\d{2})$/],
  ['an age line (Hacker News, Asana): 4 hours ago | next [–], Name  2 days ago', /^(?:\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,2}\s+)?\d+ (?:minutes?|hours?|days?|weeks?) ago(?:\s*\|.*)?$/u],
  ['a short-video comment footer: 2d  Reply, ♡ 214', /^(?:\d+[smhdw]\s+Reply|♡\s?\d+.*)$/],
  ['an e-mail reply line: On ... wrote:', /^On .{6,120}\bwrote:?$/],
  ['a forwarded or original message banner', /^-{2,}\s*(?:original|forwarded) message\s*-{2,}$/i],
  ['a > quote', /^>/],
  ['an e-mail header: From:, Sent:, To:, Cc:, Subject:, Date:, Reply-To:', /^(?:From|Sent|To|Cc|Subject|Date|Reply-To):\s/],
  ['a mobile signature: Sent from my iPhone', /^Sent from my \w+/i],
  ['a Google Forms response view: Survey title - Response 4 of 9, Submitted 9 Dec 2026, 18:22', /^.{1,80}\s[\u2014\u2013-]\s(?:Response|Submission)\s\d+\sof\s\d+$|^Submitted\s\d{1,2}\s[A-Z][a-z]{2}\s\d{4}/],
  ['a voting board: \u25b2 31 Title, Planned \u00b7 9 comments (also Open, Under review, In progress)', /^\u25b2\s?\d+\s|^(?:Planned|Open|Under review|In progress)\s\u00b7\s\d+\scomments?$/],
  ['a spreadsheet pasted as tab-separated rows (a UAT sheet): four or more cells on one line', /^[^\t]*(?:\t[^\t]*){3,}$/],
  ['a WebVTT transcript: WEBVTT, 00:00:01.000 --> 00:00:04.500, <v Name>', /^WEBVTT\b|^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s-->\s|^<v\s[^>]+>/],
  ['a JSON export of comments: "comment": "...", "body": "...", "created_at": "..."', /^\s*"(?:comment|body|message|created_at|reporter)"\s*:/],
  ['a notes checklist: \u2610 or \u2611 before each line', /^[\u2610\u2611\u2612]\s/],
  ['an AI meeting summary: Meeting summary for ..., Quick recap, Next steps, Summary, Action items', /^(?:Meeting summary for\s.+|(?:Quick recap|Next steps|Summary|Action items))$/],
  ['a message board line with the month first: Name \u00b7 Dec 10 \u00b7 9:14am', /^.{1,60}\s\u00b7\s[A-Z][a-z]{2}\s\d{1,2}(?:\s\u00b7\s\d{1,2}:\d{2}\s?[ap]m)?$/i],
  ['an IRC log: 19:00 <nick> text, 19:00 -!- joins, --- Log opened', /^\d{1,2}:\d{2}\s+(?:<[^>]+>\s|-!-\s|\*\s)|^---\s+Log (?:opened|closed)\b/],
  ['a Word comments export: [MR1] Name, date, Anchored text:', /^\s*\[[A-Z]{2}\d+(?:R\d+)?\]\s|^Anchored text:/],
  ['a Logseq or Roam outline: collapsed:: true, id:: ..., SCHEDULED:', /^\s*(?:collapsed|id)::\s|^\s*SCHEDULED:\s*</],
  ['a newline-delimited JSON log: {"ts": ...}', /^\{"(?:ts|time|timestamp|session)"\s*:/],
  ['an Android SMS backup (XML): <sms ... body="...">', /^\s*<sms\b/],
  ['a raw HTML e-mail: <br> twice or at an end of a line, <blockquote>', /<br\s*\/?>.*<br\s*\/?>|<br\s*\/?>\s*$|^\s*<br\s*\/?>|^\s*<blockquote\b|<\/blockquote>\s*$/i],
  ['an Org-mode outline: ** TODO, :PROPERTIES:', /^\*{2,} (?:TODO|DONE|WAITING)\b|^\s*:PROPERTIES:\s*$|^\s*(?:SCHEDULED|CLOSED|DEADLINE):\s*[<[]/],
  ['a Confluence wiki table: ||Heading||Heading||', /^\|\|.*\|\|\s*$/],
  ['a TestFlight or App Store Connect copy: Feedback, Comment, Screenshot, Dec 9, 2026 at 7:41 PM, iOS 18.2, Battery 64%, Connection Type', /^(?:Feedback|Comment|Screenshots?)$|^[A-Z][a-z]{2} \d{1,2}, \d{4} at \d{1,2}:\d{2}\s?[AP]M$|^(?:iOS|iPadOS|Android) \d+(?:\.\d+)*$|^(?:Battery \d+%|Connection Type\b.*)$/],
];
const PASTED = PASTED_PATTERNS.map(([, re]) => re);

/** @param {string} t */
const looksPasted = (t) => PASTED.some((r) => r.test(t));

/**
 * @typedef {{text: string, detail: string[], tags: string[], checked: boolean|null, line: number, unsure?: string, original?: string, raw?: string, gated?: boolean}} ParsedItem
 * @typedef {{line: number, text: string, raw: string, reason: string, confirmed?: boolean, closed?: boolean, closedValue?: string, subject?: string}} SkippedLine
 */

/** Email addresses are masked in everything that is stored or shown. @param {any} o */
function maskAll(o) {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (typeof v === 'string') o[k] = maskEmails(v);
    else if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === 'string') v[i] = maskEmails(x); else if (x && typeof x === 'object') maskAll(x); });
    else if (v && typeof v === 'object') maskAll(v);
  }
}

/**
 * Parse a plain list.
 * @param {string} input
 * @returns {{items: ParsedItem[], skipped: SkippedLine[], headings: {line: number, text: string, items: number}[], lineCount: number, warning?: string}}
 */
export function parseList(input) {
  // eslint-disable-next-line no-control-regex
  const lines = String(input).replace(/^﻿/, '').replace(/[\u000b\u000c\u0085\u2028\u2029]/g, '\n').replace(ESCAPES, '').replace(CONTROL, '').split(/\r\n|\r|\n/);
  /** @type {ParsedItem[]} */
  const items = [];
  /** @type {SkippedLine[]} */
  const skipped = [];
  const headingList = [];
  /** @type {{level: number, slug: string, heading: any}[]} */
  let stack = [];
  let lineCount = 0;
  let pasted = 0;
  lines.forEach((rawLine, idx) => {
    const typed = rawLine.trim();
    if (!clean(typed)) return;
    lineCount += 1;
    const n = idx + 1;
    const h = typed.match(HEADING);
    if (h) {
      // addresses are masked before the title becomes a tag, so the tag cannot carry one
      const title = maskEmails(clean(h[2]));
      const heading = { line: n, text: typed, items: 0 };
      headingList.push(heading);
      stack = stack.filter((x) => x.level < h[1].length);
      const slug = slugTag(title);
      stack.push({ level: h[1].length, slug, heading });
      return;
    }
    if (looksPasted(typed)) pasted += 1;
    let rest = typed.replace(MARKER, '');
    rest = rest.replace(CHECKBOX, '');
    const text = clean(rest);
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) {
      skipped.push({ line: n, text: typed, raw: typed, reason: 'no text (punctuation only, or an empty marker)' });
      return;
    }
    for (const x of stack) x.heading.items += 1;
    const item = { text, detail: [], tags: stack.map((x) => x.slug).filter(Boolean), checked: null, line: n };
    if (typed !== text) item.raw = typed;
    items.push(item);
  });
  const out = { items, skipped, headings: headingList, lineCount };
  maskAll(out);
  if (pasted > 0) {
    out.warning = `${pasted} ${pasted === 1 ? 'line looks' : 'lines look'} like a pasted chat or email (a time stamp, "On ... wrote:", a ">" quote). ${pasted === 1 ? 'It was' : 'They were'} added as ${pasted === 1 ? 'an item' : 'items'} like every other line. Messy feedback should be converted into one request per line first: the instructions that "fixledger init --agent" writes for your coding agent say how`;
  }
  return out;
}

/**
 * Parse a table: the cells of the named column(s) are the items.
 * @param {string} input
 * @param {{sep?: string, columns: string[], statusColumn?: string}} opts
 * @returns {{items: ParsedItem[], skipped: SkippedLine[], headings: [], lineCount: number, headers: string[], warning?: string}}
 */
export function parseTable(input, opts) {
  const text = String(input).replace(/^﻿/, '').replace(ESCAPES, '').replace(CONTROL, '');
  const first = text.split(/\r\n|\r|\n/).find((l) => l.trim()) ?? '';
  const count = (ch) => first.split(ch).length - 1;
  const semicolons = !opts.sep && count(';') > count(',') && count(';') > count('\t');
  const sep = opts.sep ?? (semicolons ? ';' : count('\t') > count(',') ? '\t' : ',');
  const records = readRecords(text, sep);
  const lineCount = text.split(/\r\n|\r|\n/).filter((l) => l.trim()).length;
  /** @type {ParsedItem[]} */
  const items = [];
  /** @type {SkippedLine[]} */
  const skipped = [];
  if (records.length === 0) return { items, skipped, headings: [], lineCount, headers: [] };
  const head = records[0];
  const headers = head.cells;
  const find = (name) => {
    const want = clean(name).toLowerCase();
    return headers.map((c, i) => [c, i]).filter(([c]) => clean(c).toLowerCase() === want).map(([, i]) => i);
  };
  const need = (name, flag) => {
    const at = find(name);
    if (at.length === 0) throw new UserError(`no column "${maskEmails(name)}" in the header row (${flag}). The columns are: ${headers.map((c) => `"${maskEmails(c)}"`).join(', ')}`);
    return at;
  };
  if (opts.columns.length === 0) throw new UserError(`a table needs --column "<header>" for each column that holds requests, and only when each cell is one request: a form whose answers can hold several requests is converted to a plain list first, one request per line (the agent instructions that "fixledger init --agent" writes say how). The columns are: ${headers.map((c) => `"${maskEmails(c)}"`).join(', ')}`);
  const cols = [...new Set(opts.columns.flatMap((c) => need(c, '--column')))];
  const statusAt = opts.statusColumn ? need(opts.statusColumn, '--status-column')[0] : -1;
  const lineSkip = (rec, reason, extra = {}) => skipped.push({ line: rec.line, text: rec.raw.split('\n')[0], raw: rec.raw, reason, ...extra });
  lineSkip(head, 'table header row (not a request)');
  for (const rec of records.slice(1)) {
    const status = statusAt >= 0 ? (rec.cells[statusAt] ?? '') : '';
    const closed = statusAt >= 0 && wholeClosedWord(status);
    const flag = statusAt >= 0 && !closed && startsClosed(status) ? `the status cell says "${status.slice(0, 60)}": closed, or still a request?` : undefined;
    let any = false;
    for (const i of cols) {
      const cell = clean(rec.cells[i] ?? '');
      if (!cell) {
        lineSkip(rec, `empty cell in column "${headers[i]}"`);
        continue;
      }
      any = true;
      if (closed) {
        lineSkip(rec, `closed row of a table (${status.trim()})`, { text: cell, confirmed: true, subject: cell, closed: true, closedValue: status.trim() });
        continue;
      }
      const item = { text: cell, detail: [], tags: [], checked: null, line: rec.line, raw: rec.raw, ...(flag ? { unsure: flag, original: cell, gated: true } : {}) };
      items.push(item);
    }
    void any;
  }
  const out = { items, skipped, headings: [], lineCount, headers };
  const notes = [];
  if (semicolons) notes.push('the first row is separated by semicolons, so the table was read that way');
  if (records.unclosedQuote) notes.push('a quote mark is never closed, so the rest of the file after it may be one cell');
  const wide = records.slice(1).filter((r) => r.cells.length > headers.length).length;
  if (wide) notes.push(`${wide} ${wide === 1 ? 'row has' : 'rows have'} more cells than the header row (an unquoted comma in a cell?), so a cell may be cut short`);
  if (notes.length) out.warning = `Check the table: ${notes.join('; ')}`;
  maskAll(out);
  return out;
}
