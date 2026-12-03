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
//   headings       also: ALL CAPS lines, emoji-prefixed short titles, and a short unmarked line
//                  (up to 4 words, no punctuation) directly followed by list items
//   noise          greetings, "here's my feedback:", chat lines ("ok round 4..."), sign-offs and
//                  separators are skipped; ticked items and "works now" confirmations are skipped
//                  as confirmations (they are not requests)
//   markers        also: an emoji bullet, "1 - text", "#3 Text" (capital letter after #N)

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;
const ODD_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** @param {string} s */
export function clean(s) {
  return s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/\s+/g, ' ').trim();
}

const BULLET = /^[-*+•‣◦▪●○–—·]\s+/;
const NUMBERED = /^(?:\(?\d{1,4}[.)]|\(?[A-Za-z][.)]|\((?:[ivxIVX]{1,5})\)|\d{1,3}\s+[-–—:](?=\s)|#\d{1,3}[.):]?(?=\s+\p{Lu}))\s+/u;
const EMOJI_BULLET = /^\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])*\s+(?=\S)/u;
const LEADING_EMOJI = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D|[\u{1F3FB}-\u{1F3FF}])*\s*)+/u;
const TRAILING_EMOJI = /(?:\s*\p{Extended_Pictographic}(?:\uFE0F|\u200D|[\u{1F3FB}-\u{1F3FF}])*)+$/u;
const CHECKBOX = /^\[([ xX_\-✓✔])\]\s*/;
const CHECK_GLYPH = /^([☐☑☒✓✔✅❎])\uFE0F?\s*/u;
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
const CLOSING = /^(?:please\s+)?(?:let me know|ping me|message me|dm me|shout|get in touch|reach out)\b/i;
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

const INTRO_FEW = /^(?:a )?(?:few|couple of|some|more|another) (?:things|bits|issues|bugs|notes|thoughts|points|tweaks|bits and pieces)\b/i;
const CHATTER = /^(?:ok(?:ay)?|so|right|alright|anyway|well|hmm+)\b[\s,.!:-]*(?:.*\b(?:round|build|batch|notes?|feedback|list|stuff|things|issues|bugs|tweaks|version|dump|goes|thoughts|rant)\b.*)$/i;
const INTRO_ROUND = /^(?:(?:[^.!?]{0,40}[,:–—-]\s*)?(?:round|build|batch|iteration|pass)\s*#?\d+|(?:round|build|batch|iteration|pass)\s*#?\d+\s*(?:feedback|notes?|list))\s*[.!:]*$/i;
// "<App> build 2 notes", "round 3 - tested on iphone + kestrel 7", "Round 2. Mostly good, but ...:"
const TITLE_BUILD = /^(?:[a-z0-9' ,]{0,30}\s)?(?:build|round|batch|iteration|pass)\s*#?\d+\s*(?:notes?|feedback|list|thoughts|bugs|review)?\s*(?:[-–—:(,.].*)?$/i;
const TITLE_ROUND_SENTENCE = /^(?:round|build|batch)\s*#?\d+\s*[.:!]/i;
const NOTES_BELOW = /\b(?:notes?|list|feedback|things|bugs|batch|stuff)\s+(?:below|follows?|here)\s*[.:!]*$|\bin no particular order\s*[.:!]*$|^(?:yo|hey|hi|hello)\b[\s,!:-]*here(?:'?s| is| are)\b.*\b(?:batch|lot|list|set|round|feedback|notes)\b/i;
// Closing remarks: they start with a thanks/praise/apology word and contain only closing vocabulary.
const CLOSER_START = new Set('thanks thank thx ta cheers sorry nice great good awesome brilliant love loving looking well cool many kind best speak talk that thats lovely super'.split(' '));
const CLOSER_WORDS = new Set(
  ('thanks thank thx ta cheers sorry nice great good awesome brilliant love loving looking well cool many kind best speak talk that thats lovely super ' +
    'so much a lot ton again in advance all everyone team claude mate for now more next week soon later tomorrow the help your time x xx xxx it is its work progress overall far ' +
    'job done essay long bye you to see ya hope this helps its it thats whew phew million from me today').split(' '),
);
// Praise or apology lines that carry no request.
const PRAISE = /\b(?:looks?|looking|is|are|seems?|feels?)\s+(?:great|good|nice|awesome|brilliant|lovely|amazing|perfect|fantastic)\b/i;
const APOLOGY = /^(?:sorry|apologies|excuse)\b.*\b(?:typos?|typing|brevity|rant(?:ing)?|essay|long|mess|phone|dictat\w*|rambl\w*|scruffy)\b/i;
const HOPE_TRIED = /^(?:hope|hoping|trust)\b|\b(?:tried|tested|tried out|had a go with|played with|been using)\b.*\b(?:build|version|release|update|app|beta)\b/i;
// Short "<thing> fixed" notes (no negation): "favicon fixed 👍"
const SHORT_CONFIRM = /^[\p{L}\p{N}' /-]{1,40}\b(?:(?:fixed|done|resolved|sorted)(?:\s+(?:now|again))?|(?:works?|working|fine|good)\s+(?:now|again))$/iu;
const NEGATED = /\b(?:not|no|never|isnt|isn't|doesnt|doesn't|dont|don't|cant|can't|wont|won't|still|stopped|stops?|n't|but|except|only|should|needs?)\b/i;
const INTRO_TITLE2 = /^(?:build|round|v)?\s*\S*\s*(?:feedback|notes?|review|bugs?|issues|changes|list|testing)\b\s*[-–—:(]/i;
const CONFIRM =
  /\b(?:works?|working|fixed|resolved|sorted|good|fine|great|perfect|better)\s+(?:now|again)\b|\b(?:is|are|looks?|seems?)\s+(?:fine|good|great|perfect|fixed|working)\s+now\b|^(?:fixed|done|works)\b[\s!.:,-]*$/i;

/**
 * Returns a reason string when the (plain, unmarked) line is conversational filler.
 * @param {string} line cleaned text
 * @param {boolean} afterSignoff true if the previous line was a sign-off
 * @returns {string|null}
 */
export function noiseReason(line, afterSignoff = false) {
  const t = line.trim();
  if (t.length > 200) return null; // long lines are never filler (and are not worth regex time)
  const words = t.split(/\s+/).length;
  if (CONFIRM.test(t)) return 'confirmation';
  const plain = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/[!.,:;]+\s*$/g, '').trim();
  const plainWords = plain.split(/\s+/).filter(Boolean);
  const bare2 = plain.replace(/[,\s]*(?:thanks|thank you|thx|ta|cheers)$/i, '').trim();
  const bareWords = bare2.split(/\s+/).filter(Boolean);
  if (bareWords.length <= 6 && bareWords.length >= 2 && SHORT_CONFIRM.test(bare2) && !NEGATED.test(bare2) && !CLOSING.test(t)) return 'confirmation';
  if (/[✅✔👍🎉🙌]\uFE0F?\s*$/u.test(t) && !NEGATED.test(t) && words <= 14) return 'confirmation';
  if (words <= 12 && PRAISE.test(plain) && !NEGATED.test(plain)) return 'sign-off';
  if (words <= 16 && APOLOGY.test(plain)) return 'chatter';
  if (words <= 14 && (TITLE_BUILD.test(plain) || NOTES_BELOW.test(plain))) return 'intro';
  if (words <= 30 && TITLE_ROUND_SENTENCE.test(plain)) return 'intro';
  if (words <= 12 && CLOSER_START.has((plainWords[0] ?? '').toLowerCase().replace(/[^a-z]/g, '')) && plainWords.every((w) => CLOSER_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')) || w.toLowerCase().replace(/[^a-z']/g, '') === "that's")) return 'sign-off';
  if (words <= 16 && (INTRO_FEW.test(t) || /(?:👇|⬇️|⬇)\s*$/u.test(t))) return 'intro';
  if (words <= 16 && CHATTER.test(t)) return 'chatter';
  if (words <= 14 && INTRO_TITLE2.test(t)) return 'intro';
  if (words <= 8 && INTRO_ROUND.test(t)) return 'intro';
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

/**
 * Marker info for the next non-blank line after index `idx`.
 * @param {string[]} lines @param {number} idx
 * @returns {{marked: boolean, indent: number, glyph: string}|null}
 */
function nextMarker(lines, idx) {
  for (let j = idx + 1; j < lines.length && j < idx + 4; j++) {
    const t = clean(lines[j]);
    if (!t) continue;
    const { marked } = stripMarker(t);
    return { marked, indent: indentOf(lines[j]), glyph: EMOJI_BULLET.test(t) ? [...t][0] : '' };
  }
  return null;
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
  } else if (!marked && (m = rest.match(EMOJI_BULLET))) {
    marked = true;
    rest = rest.slice(m[0].length);
  }
  return { rest, checked, marked };
}

/**
 * Title of a line that is a heading without markdown, or null. `next` describes the next
 * non-blank line.
 * @param {string} s cleaned line
 * @param {number} indent
 * @param {{marked: boolean, indent: number, glyph: string}|null} next
 * @returns {string|null}
 */
function looseHeading(s, indent, next) {
  if (BULLET.test(s) || NUMBERED.test(s) || CHECKBOX.test(s) || CHECK_GLYPH.test(s)) return null;
  const emoji = s.match(LEADING_EMOJI)?.[0] ?? '';
  const title = clean(s.slice(emoji.length).replace(TRAILING_EMOJI, ''));
  if (!/\p{L}/u.test(title)) return null;
  const words = title.split(/\s+/).length;
  if (/[.!?,;:]/.test(title) || title.length > 40) return null;
  const letters = title.replace(/[^\p{L}]/gu, '');
  const allCaps = letters.length >= 2 && letters === letters.toUpperCase() && !/\d/.test(title);
  const listFollows = Boolean(next && next.marked && next.indent <= indent);
  if (allCaps && (words <= 3 || (words <= 6 && listFollows))) return title;
  if (emoji) {
    const g = [...emoji.trim()][0];
    if (words <= 2 && listFollows && next?.glyph && next.glyph !== g) return title;
    return null;
  }
  if (words <= 4 && listFollows && !noiseReason(title)) return title;
  return null;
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

    const next = nextMarker(lines, idx);
    let m = s.match(MD_HEADING);
    if (m) {
      pushHeading(m[1].length, m[2]);
      return undefined;
    }
    if ((m = s.match(BOLD_HEADING)) && !BULLET.test(s)) {
      pushHeading(2, m[1]);
      return undefined;
    }

    const wrapped = Boolean(current && last && !wasBlank && rootIndent >= 0 && indent > rootIndent);
    const loose = wrapped ? null : looseHeading(s, indent, next);
    if (loose) {
      pushHeading(2, loose);
      return undefined;
    }

    const { rest, checked, marked } = stripMarker(s);
    const text = clean(rest);

    if (marked) {
      if (!/\p{L}/u.test(text)) return skip(n, s, 'no text');
      if (checked === true) return skip(n, s, 'confirmation (ticked)');
      if (noiseReason(text) === 'confirmation') return skip(n, s, 'confirmation');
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
    if (gm && body !== s && body.split(/\s+/).length <= 30 && HOPE_TRIED.test(body)) return skip(n, s, 'intro');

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
