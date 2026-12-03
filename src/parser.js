// Parses a pasted feedback list into atomic items.
//
// Recognised (all conservative; anything unrecognised is treated as a plain item):
//   bullets        - * + • ‣ ◦ ▪ ● ○ – — ·      (marker must be followed by a space)
//   numbered       1. 1) (1) a. a) (a) (iv)
//   checkboxes     [ ] [x] [-] ☐ ☑ ☒ ✓ ✔        (alone or after a bullet/number)
//   plain lines    each non-empty line is one item
//   nested bullets deeper-indented bullets become `detail` of the item above
//   wrapped lines  a deeper-indented plain line directly under an item continues it
//   headings       "# Heading", "**Heading**", or a short plain line ending in ":" -> tags
//                  (bold and colon headings rank like "##": they replace the previous one)
//   noise          greetings, "here's my feedback:", sign-offs, separators are skipped

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;
const ODD_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** @param {string} s */
export function clean(s) {
  return s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/\s+/g, ' ').trim();
}

const BULLET = /^[-*+•‣◦▪●○–—·]\s+/;
const NUMBERED = /^(?:\(?\d{1,4}[.)]|\(?[A-Za-z][.)]|\((?:[ivxIVX]{1,5})\))\s+/;
const CHECKBOX = /^\[([ xX_\-✓✔])\]\s*/;
const CHECK_GLYPH = /^([☐☑☒✓✔])\s*/;
const SEPARATOR = /^([-*_=~#])(\s*\1){2,}$/;
const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const BOLD_HEADING = /^(?:\*\*|__)(.+?)(?:\*\*|__):?$/;

const FEEDBACK_WORDS =
  '(?:feedback|notes?|list|changes|issues|things|fixes|items|bugs|tweaks|comments|points|thoughts|requests|updates)';
const GREETING_PREFIX = /^(?:hi|hello|hey|hiya|dear|yo|good (?:morning|afternoon|evening))(?:\s+[A-Za-z]{2,15})?\s*[,!:;]\s*/i;
const GREETING_ONLY =
  /^(?:hi|hello|hey|hiya|dear|yo|morning|evening|afternoon|good (?:morning|afternoon|evening))(?:\s+(?:there|all|team|everyone|folks|[A-Za-z]{2,15}))?\s*[,!.:;-]*$/i;
const SIGNOFF =
  /^(?:thanks|thank you|thx|cheers|ta|many thanks|regards|kind regards|best regards|best wishes|best|sincerely|warm regards|speak soon|talk soon)(?:\s+(?:so much|a lot|a ton|again|in advance|all|everyone|team|claude|mate))*\s*(?:[,!.:;-]+\s*[A-Za-z]{2,15})?\s*[,!.:;-]*$/i;
const CLOSING = /^(?:please\s+)?let me know\b/i;
const INTRO_HERE = new RegExp(
  `^(?:here(?:'s|’s| is| are)|below (?:is|are)|these are)\\s+(?:(?:my|the|our|some|a|all|another|more|few|list|of|from|for|on|build|round|batch|\\d+)\\s+)*${FEEDBACK_WORDS}\\b.*$`,
  'i',
);
const INTRO_TITLE = new RegExp(
  `^(?:(?:build|round|v)\\s*\\S+\\s+)?${FEEDBACK_WORDS}(?:\\s+(?:from|for|on|after|round|build|v)\\b.*|\\s*\\d*)$`,
  'i',
);
const INTRO_ASK =
  /^(?:please|pls|can you|could you)\s+(?:fix|do|change|handle|look at|address)\s+(?:the following|these|those|all of these|everything below|the below)\b.*$/i;

/**
 * Returns a reason string when the (plain, unmarked) line is conversational filler.
 * @param {string} line cleaned text
 * @param {boolean} afterSignoff true if the previous line was a sign-off
 * @returns {string|null}
 */
export function noiseReason(line, afterSignoff = false) {
  const t = line.trim();
  const words = t.split(/\s+/).length;
  if (GREETING_ONLY.test(t)) return 'greeting';
  if (SIGNOFF.test(t)) return 'sign-off';
  if (afterSignoff && words === 1) return 'sign-off name';
  if (words <= 14 && CLOSING.test(t)) return 'closing';
  const bare = t.replace(/[\s:.!]+$/, '');
  if (words <= 14 && !bare.includes(':')) {
    if (INTRO_HERE.test(bare) || INTRO_ASK.test(bare) || (words <= 8 && INTRO_TITLE.test(bare))) return 'intro';
  }
  if (t.endsWith(':') && words <= 14 && new RegExp(`\\b(?:following|these|below)\\b|\\b${FEEDBACK_WORDS}:$`, 'i').test(t)) {
    return 'intro';
  }
  return null;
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

/** @param {string} raw */
function indentOf(raw) {
  let n = 0;
  for (const ch of raw) {
    if (ch === ' ') n += 1;
    else if (ch === '\t') n += 4;
    else if (ch === ' ') n += 1;
    else break;
  }
  return n;
}

/**
 * @param {string} s trimmed line
 * @returns {{rest: string, checked: boolean|null, marked: boolean}}
 */
function stripMarker(s) {
  let rest = s;
  let marked = false;
  let checked = null;
  let m = rest.match(BULLET) ?? rest.match(NUMBERED);
  if (m) {
    marked = true;
    rest = rest.slice(m[0].length);
  }
  if ((m = rest.match(CHECKBOX)) && (marked || /^\[/.test(s))) {
    // a bare "[ ] text" counts as a marker; "[x]" mid-sentence does not reach here
    marked = true;
    checked = m[1] === 'x' || m[1] === 'X' || m[1] === '✓' || m[1] === '✔';
    rest = rest.slice(m[0].length);
  } else if (!marked && (m = rest.match(CHECK_GLYPH))) {
    marked = true;
    checked = m[1] !== '☐';
    rest = rest.slice(m[0].length);
  }
  return { rest, checked, marked };
}

/**
 * @typedef {{text: string, detail: string[], tags: string[], checked: boolean|null, line: number}} ParsedItem
 * @typedef {{line: number, text: string, reason: string}} SkippedLine
 * @param {string} input
 * @returns {{items: ParsedItem[], skipped: SkippedLine[]}}
 */
export function parseFeedback(input) {
  const lines = String(input).replace(/^\uFEFF/, '').split(/\r\n|\r|\n|\u2028|\u2029/);
  /** @type {ParsedItem[]} */
  const items = [];
  /** @type {SkippedLine[]} */
  const skipped = [];
  /** @type {{level: number, slug: string}[]} */
  let headings = [];
  /** @type {ParsedItem|null} */
  let current = null;
  /** @type {{kind: 'item'|'detail'}|null} */
  let last = null;
  let rootIndent = -1;
  /** @type {number[]} */
  let indentStack = [];
  let blankBefore = false;
  let prevReason = null;

  const skip = (n, text, reason) => {
    skipped.push({ line: n, text, reason });
    prevReason = reason;
  };
  const pushHeading = (level, title) => {
    const slug = slugTag(title);
    headings = headings.filter((h) => h.level < level);
    if (slug) headings.push({ level, slug });
    current = null;
    last = null;
    rootIndent = -1;
    indentStack = [];
  };
  const newItem = (n, text, checked, indent) => {
    current = { text, detail: [], tags: headings.map((h) => h.slug), checked, line: n };
    items.push(current);
    last = { kind: 'item' };
    rootIndent = indent;
    indentStack = [indent];
  };

  lines.forEach((raw, idx) => {
    const n = idx + 1;
    const indent = indentOf(raw);
    const s = clean(raw);
    if (!s) {
      blankBefore = true;
      return;
    }
    const wasBlank = blankBefore;
    blankBefore = false;
    const prev = prevReason;
    prevReason = null;

    if (SEPARATOR.test(s)) return skip(n, s, 'separator');

    let m = s.match(MD_HEADING);
    if (m) {
      pushHeading(m[1].length, m[2]);
      return undefined;
    }
    if ((m = s.match(BOLD_HEADING)) && !BULLET.test(s)) {
      pushHeading(2, m[1]);
      return undefined;
    }

    const { rest, checked, marked } = stripMarker(s);
    const text = clean(rest);

    if (marked) {
      if (!/\p{L}/u.test(text)) return skip(n, s, 'no text');
      if (current && rootIndent >= 0 && indent > rootIndent) {
        while (indentStack.length > 0 && indent <= indentStack[indentStack.length - 1]) indentStack.pop();
        const level = indentStack.length;
        indentStack.push(indent);
        current.detail.push(`${'  '.repeat(Math.max(0, level - 1))}${text}`);
        last = { kind: 'detail' };
        return undefined;
      }
      newItem(n, text, checked, indent);
      return undefined;
    }

    // Plain line.
    if (current && last && !wasBlank && rootIndent >= 0 && indent > rootIndent) {
      // wrapped continuation of the previous item / detail line
      if (last.kind === 'item') current.text = clean(`${current.text} ${s}`);
      else current.detail[current.detail.length - 1] = clean(`${current.detail[current.detail.length - 1]} ${s}`);
      return undefined;
    }

    let body = s;
    const gm = body.match(GREETING_PREFIX);
    if (gm && body.length > gm[0].length) body = clean(body.slice(gm[0].length));
    const reason = noiseReason(s, prev === 'sign-off') ?? (body !== s ? noiseReason(body) : null);
    if (reason) return skip(n, s, reason);

    // Short plain line ending in ":" is a heading that tags what follows.
    if (body.endsWith(':') && body.split(/\s+/).length <= 8 && body.length <= 60) {
      pushHeading(2, body.slice(0, -1));
      return undefined;
    }
    if (!/\p{L}/u.test(body)) return skip(n, s, 'no text');
    newItem(n, body, null, indent);
    return undefined;
  });

  return { items, skipped };
}
