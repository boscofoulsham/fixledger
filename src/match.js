// Candidate ranking for "has this request been raised before?".
//
// Pure lexical matching cannot decide this reliably (measured on realistic lists: see README),
// so there are two tiers:
//   - AUTO:    only at high confidence, and only when nothing looks wrong (see `blockers`);
//   - TRIAGE:  anything plausible is shown (top 3, with scores) for a human or agent to judge.
//
// Method:
//   1. Normalise: fold case and accents, phrases ("log in", "cut off", "doesn't work") to one
//      token, British to American spelling, light stemming, a small documented synonym table, number words
//      and units, stop words (including "still", "again", "please").
//   2. Weight words by rarity in the ledger (IDF, floor 0.4), so "skip button onboarding" counts
//      for more than "the app".
//   3. Tolerate typos: words of 5+ letters within one edit (9+ letters: two) match at 0.85.
//   4. score = 0.5 * Dice + 0.5 * containment (shared weight over the smaller side), +0.04 when
//      the items share a heading tag. Numbers and quotes only rank; they never delete a candidate.
//   5. `blockers` stop AUTO (and lower the rank by 20%): opposite words (bigger/smaller, on/off,
//      loud/quiet...), negation of a shared word ("don't show" vs "show"), different platforms
//      (iPhone vs Android), disjoint numbers, disjoint quoted text, swapped word order, a
//      reversal word on one side ("stop", "remove", "without"), and a text that adds a real word of
//      its own ("only", "also", "list item" against "list").
//      Direction and degree are checked separately: "too big now" is the complaint that "make it
//      bigger" went too far, so a "too X" on one side only, "should <verb>" against a bare report of the
//      same verb ("scrolls back" / "should scroll back"), and "back to"/"revert"/"restore" on one side
//      only are labelled "possible over-correction/opposite" or "possible opposite" and never merge.
//   6. AUTO is only exact identity: byte-identical after trimming the line and a leading list marker
//      (`identityKey`); nothing is folded (case, punctuation, accents, symbols and emoji all count).
//      Everything else, however similar, is a triage candidate. Measured automatic recall was 5 to 10 percent, and every false automatic merge
//      found in five review rounds came from the looser rules, so there are none.
// A candidate needs score >= TRIAGE_THRESHOLD to be shown at all.

export const AUTO_THRESHOLD = 0.75;
export const TRIAGE_THRESHOLD = 0.3;
export const MAX_CANDIDATES = 3;
const BLOCKER_PENALTY = 0.8;
const FUZZY_WEIGHT = 0.85;
const TAG_BONUS = 0.04;

const STOP = new Set(
  (
    'a an the to of in on at for with and or but is are was were be been being it its this that these those ' +
    'there here i me my we our you your they them their he she him her so as by from into than then too very just ' +
    'should would could can will shall must might may do does did done please pls still again yet already ' +
    'now currently really actually somehow bit little need needs needed want wants like get gets got ' +
    'make makes made ensure sure s px up out per it lol tbh imo basically kinda kind sort ' +
    'when what which who how if about over under after before above below near'
  ).split(' '),
);
// Words that look like stop words but carry meaning here are handled before this table is used
// (opposites on/off, up/down, over/under, before/after) or kept as content (see KEEP).
const KEEP = new Set(['after', 'before', 'over', 'under', 'above', 'below', 'up', 'out', 'on', 'off']);
for (const w of KEEP) STOP.delete(w);
// Prepositions are still too common to rank on, so they are dropped from the *scored* tokens
// but kept for opposite-word detection.
const SCORE_STOP = new Set([...STOP, 'on', 'off', 'up', 'out', 'over', 'under', 'above', 'below', 'after', 'before', 'down', 'in']);

const NEGATION = new Set(['not', 'no', 'never', 'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'wasnt', 'cant', 'cannot', 'wont', 'shouldnt', 'without', 'nothing', 'nor']);

// Phrase normalisation applied to the folded text, in order.
const PHRASES = [
  [/\b(?:doesnt|does not|dont|do not|isnt|is not|not|never|wont|will not|stopped)\s+(?:work(?:ing)?|do anything|function(?:ing)?|respond(?:ing)?|do a thing)\b/g, ' broken '],
  [/\b(?:does|do|did) nothing\b|\bnothing happens\b|\bnot do anything\b|\bis dead\b|\bunresponsive\b/g, ' broken '],
  [/\b(?:cant|cannot|can not|unable to|hard to)\s+(?:read|see)\b/g, ' unreadable '],
  [/\bcut off\b|\bcut-off\b|\bcutoff\b/g, ' clipped '],
  [/\blog ?in\b|\bsign ?in\b/g, ' login '],
  [/\blog ?out\b|\bsign ?out\b/g, ' logout '],
  [/\bsign ?up\b/g, ' signup '],
  [/\bnav bar\b|\bnavigation bar\b|\btab bar\b|\bnavbar\b/g, ' nav '],
  [/\bcold start\b|\bstart ?up\b|\blaunch time\b/g, ' open '],
  [/\bcolou?r ?blind\b/g, ' colorblind '],
  [/\bfont size\b/g, ' font '],
  [/\bun-?log(?:s|ged)?\b/g, ' unlog '],
  [/%/g, ' percent '],
];

// Small, domain-agnostic synonym table (post-stem). First column maps to the second.
const SYNONYMS = {
  clip: 'clipped', truncate: 'clipped', crop: 'clipped', cutoff: 'clipped',
  copy: 'text', wording: 'text',
  bug: 'broken', fail: 'broken', wrong: 'broken', incorrect: 'broken', glitchy: 'broken', busted: 'broken',
  click: 'tap', press: 'tap', touch: 'tap',
  launch: 'open', boot: 'open', start: 'open', startup: 'open',
  navigation: 'nav', tabbar: 'nav',
  typeface: 'font', fontsize: 'font',
  laggy: 'slow', lag: 'slow', sluggish: 'slow', slowly: 'slow',
  display: 'show', say: 'show', appear: 'show',
  percentage: 'percent',
  zero: '0',
  big: 'large', bigger: 'large', larger: 'large', huge: 'large', enlarge: 'large',
  tiny: 'small', smaller: 'small', shrink: 'small',
  phone: 'mobile', phones: 'mobile', smartphone: 'mobile',
  iphone: 'ios', iphones: 'ios', pixel: 'android', samsung: 'android',
  browser: 'web', website: 'web',
  quiet: 'quiet', loud: 'loud', soft: 'quiet',
  haptic: 'haptic', haptics: 'haptic',
  seconds: 'second', secs: 'second', sec: 'second', s: 'second', minutes: 'minute', mins: 'minute', min: 'minute',
  picture: 'image', pic: 'image', photo: 'image', img: 'image',
  btn: 'button', bg: 'background',
  correct: 'fix', repair: 'fix',
  remove: 'delete', erase: 'delete',
  grey: 'gray',
};

const ANTONYM_PAIRS = [
  ['large', 'small'], ['increase', 'decrease'], ['show', 'hide'], ['visible', 'hidden'], ['add', 'delete'],
  ['enable', 'disable'], ['left', 'right'], ['top', 'bottom'], ['up', 'down'], ['open', 'close'],
  ['light', 'dark'], ['more', 'less'], ['before', 'after'], ['first', 'last'], ['on', 'off'],
  ['start', 'stop'], ['fast', 'slow'], ['high', 'low'], ['wide', 'narrow'], ['tall', 'short'],
  ['login', 'logout'], ['lock', 'unlock'], ['expand', 'collapse'], ['mute', 'unmute'], ['allow', 'block'],
  ['accept', 'reject'], ['import', 'export'], ['upload', 'download'], ['prev', 'next'], ['previous', 'next'],
  ['early', 'late'], ['min', 'max'], ['minimum', 'maximum'], ['inline', 'block'], ['loud', 'quiet'],
  ['over', 'under'], ['above', 'below'], ['log', 'unlog'], ['sunday', 'monday'], ['true', 'false'],
  ['yes', 'no'], ['always', 'never'], ['everywhere', 'nowhere'], ['public', 'private'], ['in', 'out'],
  ['sort', 'unsort'], ['bold', 'italic'], ['red', 'green'], ['blue', 'green'], ['blue', 'red'],
  ['weekly', 'monthly'], ['weekly', 'yearly'], ['monthly', 'yearly'], ['daily', 'weekly'], ['daily', 'monthly'],
  ['required', 'optional'], ['keep', 'clear'], ['ascending', 'descending'], ['wider', 'narrower'], ['faster', 'slower'], ['read', 'unread'], ['follow', 'unfollow'],
  ['subscribe', 'unsubscribe'], ['pin', 'unpin'], ['select', 'deselect'], ['check', 'uncheck'], ['archive', 'unarchive'], ['visible', 'invisible'], ['install', 'uninstall'],
  ['png', 'heic'], ['png', 'jpg'], ['jpg', 'heic'], ['english', 'french'], ['english', 'german'], ['french', 'german'],
];

// Words and phrases that turn a request round ("stop autoplaying X" reverses "autoplay X"). When
// exactly one of two otherwise similar texts has one, the texts are probably opposite requests.
const REVERSAL = new RegExp(
  '\\b(?:stop(?:s|ped|ping)?|remov(?:e|es|ed|ing)|delet(?:e|es|ed|ing)|skip(?:s|ped|ping)?|kill(?:s|ed|ing)?|' +
    'disabl(?:e|es|ed|ing)|hid(?:e|es|ing)|hidden|without|fewer|less|prevent(?:s|ed|ing)?|exclud(?:e|es|ed|ing)|forget|' +
    'get rid of|got rid of|no longer|no more|turn(?:ed|ing)? off|switch(?:ed|ing)? off|instead of|opt(?:ed|ing)? out|' +
    'drop(?:s|ped|ping)?|ditch(?:ed|ing)?|eliminat(?:e|es|ed|ing)|non-?[a-z]+|never)\\b',
  'g',
);

// "back to", "revert", "restore", "bring back": undoing an earlier change. One side only: the pair is probably opposite.
const RESTORE = /\b(?:back to|change back|changing back|revert(?:ing)?|bring(?:s|ing)? back|brought back|put(?:s|ting)? back|roll(?:s|ed|ing)? back|rollback|restor(?:e|es|ed|ing)|undo(?:es|ing)?|undone)\b/;
// "too big", "too much", "overly bright": the complaint that something went too far.
const TOO = /\b(?:too|overly|excessively)\s+(?!(?:when|to|and|or|the|a|an|as|for|on|in|at|of|it|me|my|with|but|so|if|then|also|is|are|was|were)\b)([a-z]+)/;
// "bigger than it needs to be", "louder than it should be now", "got bigger than I wanted": the same complaint in a comparative.
const THAN = /\b((?:[a-z]+er|more [a-z]+|less [a-z]+))\s+than\s+(?:(?:it|they|this|that|these|those|i|we|you|[a-z]+)\s+){0,2}?(?:should(?:ve)?|shouldnt|needs? to|need to|ought to|has to|have to|supposed to|wanted|needed|asked|meant|expected|intended|necessary|required|desired|ideal)\b/;
// "is now huge", "bigger than the screen": an extreme that can only be a complaint about an earlier change.
const EXTREME = /\b(?:now|got|gotten|become|became)\s+(?:way\s+|so\s+|really\s+)?(huge|enormous|giant|gigantic|massive|tiny|microscopic|deafening)\b|\b([a-z]+er)\s+than\s+the\s+(?:screen|page|window|viewport|card|row|button|box)\b/;
const SHOULD = /\b(?:should(?:nt)?|ought to|needs? to|must|has to|have to|supposed to)\s+(?:also\s+|really\s+|just\s+|not\s+|always\s+|only\s+)*([a-z]+)/;
// Words that make a text a request (not a report of behaviour).
const REQUEST_CUE = /^(?:please\s+)?(?:add|make|let|allow|show|bring|put|change|use|stop|fix|remove|enable|disable|give|move|keep|set|send|turn|display|include|support|update|increase|decrease|reduce|slow|speed|start|try|offer|provide|restore|revert|undo|open|close|hide|rename|replace)\b|\b(?:please|pls|can you|could you|can we|would be|would like|need|needs|want|wants|let me|let us)\b/;
// Adjectives whose -er forms ("bigger", "slower") count as the base word for opposites.
const COMPARATIVE_BASES = new Set('big large small long short high low fast slow wide narrow tall loud quiet dark light bright dim early late thick thin heavy strong weak quick close far near'.split(' '));
function comparativeBase(w) {
  if (!/er$/.test(w) || w.length < 4) return null;
  const stemmed = w.slice(0, -2);
  for (const b of [stemmed, `${stemmed}e`, stemmed.replace(/(.)\1$/, '$1'), stemmed.replace(/i$/, 'y')]) if (COMPARATIVE_BASES.has(b)) return b;
  return null;
}

const PLATFORM = {
  ios: 'ios', android: 'android', ipad: 'ipad', tablet: 'tablet', desktop: 'desktop', web: 'web',
  mac: 'mac', windows: 'windows', linux: 'linux', mobile: 'mobile', watch: 'watch', tv: 'tv',
};
const SPECIFIC_PLATFORMS = new Set(['ios', 'android', 'ipad', 'tablet', 'desktop', 'web', 'mac', 'windows', 'linux', 'watch', 'tv']);
const NON_MOBILE = new Set(['desktop', 'web', 'mac', 'windows', 'linux', 'tv']);

/** British to American spelling and light stemming of one word. */
export function stem(raw) {
  let w = raw;
  if (/^\d/.test(w)) return w;
  if (SYNONYMS[w]) w = SYNONYMS[w];
  if (w.length >= 5 && w.endsWith('our')) w = `${w.slice(0, -3)}or`;
  if (w.length > 5 && w.endsWith('isation')) w = `${w.slice(0, -7)}ization`;
  else if (w.length > 4 && w.endsWith('ise')) w = `${w.slice(0, -3)}ize`;
  else if (w.length > 4 && w.endsWith('yse')) w = `${w.slice(0, -3)}yze`;
  if (w.length > 4 && w.endsWith('tre')) w = `${w.slice(0, -3)}ter`;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 5 && w.endsWith('ly')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([^aeiou])\1$/.test(w)) w = w.slice(0, -1);
  return SYNONYMS[w] ?? w;
}

/**
 * What "the same sentence" means for an automatic merge: byte-identical after trimming the whitespace around the
 * line and a leading list marker ("-", "*", "•", "1."). Nothing is folded: not case, not punctuation, not accents,
 * not symbols or emoji. "Tapping the ? icon" and "Tapping the ! icon", "To Buy" and "To buy", "10%" and "£10"
 * are different sentences. Two texts with the same key merge automatically (under the same section); every
 * other pair, however close, is at most a labelled triage candidate.
 * @param {string} text
 */
export function identityKey(text) {
  return text.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '').trim();
}

/**
 * The old, loose reading of "same sentence": case, accents, apostrophes, punctuation and spacing folded. It is
 * no longer used to merge; it only tells a pair that differs in nothing but those from other pairs.
 * @param {string} text
 */
export function looseKey(text) {
  return text
    .normalize('NFD')
    .replace(/(?<=\p{L})\p{M}+/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, '-')
    .replace(/\uFE0F/g, '')
    .replace(/[’'`]/g, '')
    .replace(/(?<!\d)[.,;:](?=\s|$)|[.,;:](?!\d)|[!?"“”‘()[\]{}…]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Quoted phrases exactly as typed (case and all), for "To Buy" against "To buy". @param {string} text */
function rawQuotes(text) {
  const out = [];
  const re = /"([^"]+)"|“([^”]+)”|‘([^’]+)’|`([^`]+)`/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  return out;
}

/**
 * The symbols and emoji of a text, in order ("+", "£", "%", a thumbs-up): what the word comparison cannot see.
 * Hyphens inside words and plain punctuation do not count. @param {string} text
 * @returns {string[]}
 */
export function symbolsOf(text) {
  const standalone = (text.match(/(?:^|[\s"“'])[!?](?=$|[\s"”'.,;:)])/g) ?? []).map((m) => m.trim().replace(/^["“']/, ''));
  return [...standalone, ...[...text.normalize('NFC').replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, '-').replace(/(?<=\p{L})-(?=\p{L})/gu, ' ').replace(/(?<=\d)[.,](?=\d)/g, '')]
    .filter((ch) => ch !== '\u200D' && ch !== '\uFE0F' && !/[\p{L}\p{N}\p{M}\s'’`.,;:!?"“”‘()[\]{}…]/u.test(ch))];
}

const ANTONYMS = ANTONYM_PAIRS.map(([a, b]) => [stem(a), stem(b)]);

/** @param {string} text */
function fold(text) {
  let t = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, '');
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  return t;
}

/**
 * Quoted phrases, normalised. Apostrophes are not treated as quotes.
 * @param {string} text
 * @returns {string[]}
 */
export function quotedPhrases(text) {
  const out = [];
  const re = /"([^"]+)"|“([^”]+)”|‘([^’]+)’|`([^`]+)`|(?:^|\s)'([^']+)'(?=$|[\s.,;:!?)])/g;
  let m;
  while ((m = re.exec(text))) {
    const q = text
      .slice(0, 0) +
      (m.find((x, i) => i > 0 && x !== undefined) ?? '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    if (q) out.push(q);
  }
  return [...new Set(out)].sort();
}

/**
 * @typedef {{
 *   raw: string[], tokens: string[], set: Set<string>, numbers: Set<string>, quotes: string[],
 *   neg: Map<string, string[]>, platforms: Set<string>, norm: string, reversals: Set<string>,
 *   too: string|null, tooLabel: string|null, should: string|null, bare: boolean, restore: boolean, hasModal: boolean, words: string[]
 * }} Profile
 */

/** @type {Map<string, Profile>} */
const CACHE = new Map();

// Words that may be missing from the longer text without changing the request. Everything else
// in the shorter text (even a word the scorer ignores, such as "about" in "the about page") must
// appear in the longer one before two texts are merged automatically.
const FILLER_WORDS = (
    'a an the to of in on at for with and or is are was were be been it its this that these those there here i me my we our you your ' +
    'they them their so as by from into than then too very just should would could can will shall must might may do does did done ' +
    'please pls still again yet already now currently really actually s lol make makes made ensure sure need needs want wants like get gets got'
).split(' ');
/** @type {Set<string>} */
const FILLER = new Set();


for (const w of FILLER_WORDS) {
  FILLER.add(w);
  FILLER.add(stem(w));
}

// Verbs that open nearly every request. Sharing only one of them is not evidence of a repeat, so
// they never weigh more than WEAK_WEIGHT, whatever the corpus says.
const WEAK_WEIGHT = 0.4;
/** @type {Set<string>} */
const WEAK = new Set();
for (const w of 'add fix remove change update allow let support improve show display use set put move turn open close enable disable create delete'.split(' ')) {
  WEAK.add(w);
  WEAK.add(stem(w));
}

/** @param {string} text @returns {Profile} */
export function normalise(text) {
  const hit = CACHE.get(text);
  if (hit) return hit;
  const p = normaliseUncached(text);
  if (CACHE.size > 5000) CACHE.clear();
  CACHE.set(text, p);
  return p;
}

/** @param {string} text @returns {Profile} */
function normaliseUncached(text) {
  const folded = fold(text);
  const words = folded.match(/\d+(?:\.\d+)*|[a-z]+/g) ?? [];
  /** raw stems of every word (stop words included), in order, for opposites and negation */
  const raw = [];
  const tokens = [];
  const numbers = new Set();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d/.test(w)) {
      numbers.add(w);
      raw.push(w);
      tokens.push(w);
      continue;
    }
    // unit after a number: 5s, 5 sec -> second
    const prevIsNum = i > 0 && /^\d/.test(words[i - 1]);
    const s = prevIsNum && (w === 's' || w === 'sec' || w === 'secs') ? 'second' : stem(w);
    raw.push(s);
    const cb = comparativeBase(w);
    if (cb) raw.push(stem(cb));
    if (!SCORE_STOP.has(w) && !SCORE_STOP.has(s) && s.length > 0) tokens.push(s);
  }
  // negation scope: the next two content words after a negation word
  /** @type {Map<string, string[]>} */
  const neg = new Map();
  for (let i = 0; i < words.length; i++) {
    if (NEGATION.has(words[i])) {
      const scope = [];
      for (let j = i + 1; j < words.length && scope.length < 2; j++) {
        const s = stem(words[j]);
        if (!SCORE_STOP.has(words[j]) && !NEGATION.has(words[j])) scope.push(s);
        if (j - i > 4) break;
      }
      neg.set(words[i], scope);
    }
  }
  const platforms = new Set();
  for (const w of words) {
    const p = PLATFORM[SYNONYMS[w] ?? w];
    if (p) platforms.add(p);
  }
  const reversals = new Set(folded.match(REVERSAL) ?? []);
  const tooM = folded.match(TOO);
  const thanM = tooM ? null : folded.match(THAN);
  const extM = tooM || thanM ? null : folded.match(EXTREME);
  const too = tooM ? tooM[1] : thanM ? thanM[1] : extM ? (extM[1] ?? extM[2]) : null;
  const tooLabel = tooM ? `too ${tooM[1]}` : thanM ? `${thanM[1]} than it should be` : extM ? (extM[1] ? `now ${extM[1]}` : `${extM[2]} than the ${extM[0].split(' the ')[1]}`) : null;
  let should = folded.match(SHOULD)?.[1] ?? null;
  if (should === 'be' || should === 'have') should = null;
  const hasModal = SHOULD.test(folded);
  const bare = !hasModal && !REQUEST_CUE.test(folded.trim());
  return { raw, tokens, set: new Set(tokens), numbers, quotes: quotedPhrases(text), neg, platforms, norm: tokens.join(' '), reversals, too, tooLabel, should, bare, restore: RESTORE.test(folded), hasModal, words };
}

/** Optimal-string-alignment edit distance (insert, delete, substitute, transpose), capped. */
export function editDistance(a, b, cap = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = [];
  for (let i = 0; i <= a.length; i++) {
    d[i] = [i];
  }
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** @param {string} a @param {string} b @returns {number} 1, FUZZY_WEIGHT, or 0 */
function tokenMatch(a, b) {
  if (a === b) return 1;
  const m = Math.min(a.length, b.length);
  if (m < 5 || Math.abs(a.length - b.length) > 2 || /\d/.test(a) || /\d/.test(b)) return 0;
  const key = a < b ? `${a}|${b}` : `${b}|${a}`;
  let v = FUZZY_CACHE.get(key);
  if (v === undefined) {
    v = editDistance(a, b, 2) <= (m >= 9 ? 2 : 1) ? FUZZY_WEIGHT : 0;
    if (FUZZY_CACHE.size > 200000) FUZZY_CACHE.clear();
    FUZZY_CACHE.set(key, v);
  }
  return v;
}
/** @type {Map<string, number>} */
const FUZZY_CACHE = new Map();

/**
 * Word weights from rarity in a corpus of texts. Without a corpus (or a tiny one) all words weigh 1.
 * @param {string[]} texts
 * @returns {(token: string) => number}
 */
export function buildWeights(texts) {
  const n = texts.length;
  if (n < 6) return () => 1;
  /** @type {Map<string, number>} */
  const df = new Map();
  for (const t of texts) for (const w of normalise(t).set) df.set(w, (df.get(w) ?? 0) + 1);
  const denom = Math.log(n + 1);
  return (token) => {
    const f = df.get(token) ?? 0;
    return Math.min(1, Math.max(0.4, 0.4 + 0.6 * (Math.log((n + 1) / (f + 1)) / denom)));
  };
}

const PREPOSITION_PAIRS = new Set(['on', 'off', 'in', 'out', 'up', 'down', 'over', 'under', 'above', 'below', 'after', 'before']);

/** The word as the person typed it, for a stem ("mobil" is "mobile"): labels show words, not stems. @param {string} s @param {...{words: string[]}} profiles */
function plain(s, ...profiles) {
  for (const P of profiles) for (const w of P.words) if (w === s || stem(w) === s) return w;
  return s;
}

/** Do the two profiles have opposite words? @returns {string|null} */
function oppositeWords(A, B) {
  for (const [x, y] of ANTONYMS) {
    const ax = A.raw.includes(x);
    const ay = A.raw.includes(y);
    const bx = B.raw.includes(x);
    const by = B.raw.includes(y);
    if ((ax && !ay && by && !bx) || (ay && !ax && bx && !by)) return `${plain(x, A, B)}/${plain(y, A, B)}`;
    // "too big" + "smaller" on one side still opposes "bigger" on the other (not for prepositions)
    if (!PREPOSITION_PAIRS.has(x) && ((ay && !by && bx) || (ax && !bx && by))) return `${plain(x, A, B)}/${plain(y, A, B)}`;
  }
  // Any un-/de-/in- prefixed word against its base ("pin"/"unpin", "select"/"deselect") is an opposite.
  const prefixed = (X, Y) => {
    for (const t of X.raw) {
      const m = /^(un|de|in)(\p{L}{4,})$/u.exec(t);
      if (m && !X.raw.includes(m[2]) && Y.raw.includes(m[2])) return `${plain(m[2], X, Y)}/${plain(t, X, Y)}`;
    }
    return null;
  };
  return prefixed(A, B) ?? prefixed(B, A);
}

/** Negation of a word the other side uses un-negated. @returns {string|null} */
function negationConflict(A, B) {
  const check = (X, Y) => {
    for (const [word, scope] of X.neg) {
      if (Y.neg.has(word)) continue;
      if (word === 'nothing') continue;
      if (Y.neg.size > 0 && X.neg.size > 0) continue;
      if (scope.some((s) => Y.set.has(s) && !X.neg.has(s))) return word;
    }
    return null;
  };
  return check(A, B) ?? check(B, A);
}

/** Extra words that do not make a request narrower: platforms, numbers, short words, generic openers. */
const PLATFORM_STEMS = new Set(Object.keys(PLATFORM).flatMap((k) => [k, stem(k)]));
const LOCATION_WORDS = new Set(['top', 'bottom', 'left', 'right', 'middle', 'corner', 'page', 'screen', 'app']);
function allowedExtra(t) {
  return LOCATION_WORDS.has(t) || t.length <= 2 || /^\d/.test(t) || WEAK.has(t) || FILLER.has(t) || NEGATION.has(t) || t in PLATFORM || PLATFORM_STEMS.has(t);
}

/** @returns {string|null} */
function platformConflict(A, B) {
  const sa = [...A.platforms].filter((p) => SPECIFIC_PLATFORMS.has(p));
  const sb = [...B.platforms].filter((p) => SPECIFIC_PLATFORMS.has(p));
  if (sa.length && sb.length && !(sa.length === sb.length && sa.every((p) => B.platforms.has(p)))) {
    if (!sa.some((p) => B.platforms.has(p)) || !sb.some((p) => A.platforms.has(p))) return `${sa.join('+')} vs ${sb.join('+')}`;
  }
  if (A.platforms.has('mobile') && sb.some((p) => NON_MOBILE.has(p))) return `mobile vs ${sb.join('+')}`;
  if (B.platforms.has('mobile') && sa.some((p) => NON_MOBILE.has(p))) return `mobile vs ${sa.join('+')}`;
  return null;
}

/** @param {string[]} a @param {string[]} b */
function disjoint(a, b) {
  return a.length > 0 && b.length > 0 && !a.some((x) => b.includes(x));
}

/** Bigram overlap of the token sequences; low when the same words come in a different order. */
function orderConflict(A, B) {
  if (A.tokens.length < 4 || B.tokens.length < 4) return false;
  const sa = [...A.set];
  const sb = [...B.set];
  const same = sa.filter((t) => B.set.has(t)).length;
  if ((2 * same) / (sa.length + sb.length) < 0.8) return false;
  const bg = (t) => new Set(t.slice(1).map((x, i) => `${t[i]}|${x}`));
  const ga = bg(A.tokens);
  const gb = bg(B.tokens);
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  return (2 * hit) / (ga.size + gb.size) < 0.5;
}

/**
 * @typedef {{score: number, raw: number, blockers: string[], auto: boolean, shared: number, veto: string|null}} Comparison
 * @param {string} textA
 * @param {string} textB
 * @param {{weights?: (t: string) => number, tagsA?: string[], tagsB?: string[]}} [opts]
 * @returns {Comparison}
 */
export function compare(textA, textB, opts = {}) {
  const base = opts.weights ?? (() => 1);
  const w = (t) => (WEAK.has(t) ? Math.min(base(t), WEAK_WEIGHT) : base(t));
  const A = normalise(textA);
  const B = normalise(textB);
  const blockers = [];
  if (A.tokens.length === 0 || B.tokens.length === 0) {
    const key = identityKey(textA);
    const eq = key !== '' && key === identityKey(textB);
    return { score: eq ? 1 : 0, raw: eq ? 1 : 0, blockers, auto: eq, shared: 0, veto: null };
  }
  // greedy weighted token matching, heaviest first
  const aTokens = [...A.set].sort((x, y) => w(y) - w(x));
  const usedB = new Set();
  let shared = 0;
  let sharedWeight = 0;
  let aMatched = 0;
  /** @type {string[]} */
  const fuzzy = [];
  for (const t of aTokens) {
    let best = null;
    let bestScore = 0;
    for (const u of B.set) {
      if (usedB.has(u)) continue;
      const m = tokenMatch(t, u);
      if (m > bestScore) {
        best = u;
        bestScore = m;
        if (m === 1) break;
      }
    }
    if (best) {
      usedB.add(best);
      if (bestScore < 1) fuzzy.push(`${plain(t, A, B)}/${plain(best, A, B)}`);
      shared += 1;
      aMatched += 1;
      sharedWeight += Math.max(w(t), w(best)) * bestScore;
    }
  }
  const wa = [...A.set].reduce((s, t) => s + w(t), 0);
  const wb = [...B.set].reduce((s, t) => s + w(t), 0);
  const dice = (2 * sharedWeight) / (wa + wb);
  const contain = sharedWeight / Math.min(wa, wb);
  let raw = 0.5 * dice + 0.5 * contain;
  if (opts.tagsA && opts.tagsB && opts.tagsA.some((t) => opts.tagsB?.includes(t))) raw += TAG_BONUS;
  raw = Math.min(1, raw);

  const symA = symbolsOf(textA);
  const symB = symbolsOf(textB);
  if (symA.join('') !== symB.join('')) blockers.push(`${symA.length > 0 && symB.length > 0 ? 'different symbols or emoji' : 'symbols or emoji on one side only'} (${symA.join(' ') || 'none'} vs ${symB.join(' ') || 'none'})`);
  const opp = oppositeWords(A, B);
  if (opp) blockers.push(`opposite words (${opp})`);
  // Words matched only by edit distance may be different words (dairy/diary): never automatic.
  if (fuzzy.length) blockers.push(`different spelling (${fuzzy[0]})`);
  const neg = negationConflict(A, B);
  if (neg) blockers.push(`negation ("${neg}")`);
  const plat = platformConflict(A, B);
  if (plat) blockers.push(`different platforms (${plat})`);
  const na = [...A.numbers];
  const nb = [...B.numbers];
  if (disjoint(na, nb)) blockers.push('different numbers');
  if (disjoint(A.quotes, B.quotes)) blockers.push('different quoted text');
  if (orderConflict(A, B)) blockers.push('different word order');
  if ((A.reversals.size > 0) !== (B.reversals.size > 0)) {
    const w = [...(A.reversals.size ? A.reversals : B.reversals)][0];
    blockers.push(`possible opposite ("${w}")`);
  }
  // Direction and degree. "too big now" complains that a fix went too far; "bigger" asks for more.
  // Only when the new text (A) says it: an old wording that contains "too short" as its reason is not a warning about the new one.
  if (A.too !== null && B.too === null) blockers.push(`possible over-correction/opposite ("${A.tooLabel}")`);
  if (A.restore !== B.restore) blockers.push('possible opposite ("back to" / "revert" on one side only)');
  // "X should scroll" against the report "X scrolls": the same words, but one is a complaint and one a request.
  for (const [R, Q] of [[A, B], [B, A]]) {
    // the report has the verb inflected ("scrolls", "disappears"); a bare "say X" is an imperative
    const v = R.should;
    const inflected = v ? [`${v}s`, `${v}es`, `${v}ed`, `${v}d`, ...(v.endsWith('y') ? [`${v.slice(0, -1)}ies`, `${v.slice(0, -1)}ied`] : [])] : [];
    if (v && Q.bare && Q.neg.size === 0 && !Q.words.some((w) => w === 'still' || w === 'again') && (Q.words.some((w) => inflected.includes(w)) || Q.words.indexOf(v) > 0)) {
      blockers.push(`possible opposite ("should ${R.should}" against a report that it happens)`);
      break;
    }
  }
  // A text that adds a meaningful word to the other ("list" vs "list item", "search bar" vs "search
  // bar shortcut") may be a narrower or broader request, not the same one.
  const onlyA0 = A.set.size - aMatched;
  const onlyB0 = B.set.size - usedB.size;
  if ((onlyA0 === 0 || onlyB0 === 0) && A.norm !== B.norm) {
    const [smallP, bigP] = onlyA0 === 0 ? [A, B] : [B, A];
    const extras = bigP.tokens.filter((t) => !smallP.set.has(t) && !smallP.raw.some((r) => tokenMatch(t, r) > 0) && !allowedExtra(t));
    if (extras.length) blockers.push(`possible narrower or broader request (extra: "${[...new Set(extras)].slice(0, 3).join(' ')}")`);
  }

  // Same words once case, accents and punctuation are folded, but not the same sentence: a person decides.
  // A difference inside a quoted label ("To Buy" against "To buy") is a different thing on screen, so it
  // lowers the rank; any other difference (a full stop, a capital) is soft.
  if (looseKey(textA) === looseKey(textB)) {
    const qa = rawQuotes(textA).join('\u0001');
    const qb = rawQuotes(textB).join('\u0001');
    if (qa !== qb) blockers.push('different case or spelling in quoted text');
    else if (!blockers.some((b) => /^different symbols/.test(b))) blockers.push('differs only in case or punctuation');
  }

  // Only blockers that say "this is probably a different request" lower the rank; differing
  // numbers/quotes/scope words stop AUTO but leave the candidate where it ranks.
  const hard = blockers.some((b) => /^(opposite|different platforms|different word order|different symbols|different case or spelling)/.test(b));
  const score = Math.round((hard ? raw * BLOCKER_PENALTY : raw) * 1000) / 1000;
  // Automatic only for the same sentence (identityKey); every other pair is for a person or agent to judge.
  const key = identityKey(textA);
  const auto = key !== '' && key === identityKey(textB);
  if (auto) return { score: 1, raw: 1, blockers: [], auto: true, shared, veto: null };
  return { score, raw: Math.round(raw * 1000) / 1000, blockers, auto, shared, veto: blockers[0] ?? null };
}

/**
 * Inverted index over item wordings (text and aliases): which items share a word with a text, and how
 * many items use each word. Lets matching skip items that cannot be candidates.
 */
export class CandidateIndex {
  /** @param {{id: string, text: string, aliases?: string[]}[]} [items] */
  constructor(items = []) {
    /** @type {Map<string, Set<string>>} */
    this.byToken = new Map();
    /** @type {Map<number, Set<string>>} tokens of five or more letters, by length (for typos) */
    this.byLen = new Map();
    /** @type {Map<string, any>} */
    this.items = new Map();
    for (const i of items) this.add(i);
  }

  /** Add an item, or refresh it after its aliases changed. */
  add(item) {
    this.items.set(item.id, item);
    for (const ph of [item.text, ...(item.aliases ?? [])]) {
      for (const t of normalise(ph).set) {
        let ids = this.byToken.get(t);
        if (!ids) {
          ids = new Set();
          this.byToken.set(t, ids);
          if (t.length >= 5) {
            let b = this.byLen.get(t.length);
            if (!b) this.byLen.set(t.length, (b = new Set()));
            b.add(t);
          }
        }
        ids.add(item.id);
      }
    }
  }

  /** Number of items that use the word. */
  df(token) {
    return this.byToken.get(token)?.size ?? 0;
  }

  get size() {
    return this.items.size;
  }

  /**
   * Items that share a word (exactly or within a typo) with the text. In a large ledger the list is
   * cut to the `limit` items sharing the most (and rarest) words, so a long paste costs time in
   * proportion to its length rather than to its length times the ledger size.
   * @param {string} text @param {number} [limit]
   */
  query(text, limit = 0) {
    const n = this.items.size;
    const big = limit > 0 && n > limit * 2;
    /** @type {Map<string, number>} */
    const hits = new Map();
    for (const t of normalise(text).set) {
      const exact = this.byToken.get(t);
      const w = big && exact ? Math.log(1 + n / exact.size) : 1;
      if (big && (WEAK.has(t) || FILLER.has(t) || (exact && exact.size > n * 0.3))) continue;
      for (const id of exact ?? []) hits.set(id, (hits.get(id) ?? 0) + w);
      if (t.length >= 5) {
        for (let len = t.length - 2; len <= t.length + 2; len++) {
          for (const v of this.byLen.get(len) ?? []) if (v !== t && tokenMatch(t, v) > 0) for (const id of this.byToken.get(v) ?? []) hits.set(id, (hits.get(id) ?? 0) + w * 0.7);
        }
      }
    }
    let ids = [...hits.keys()];
    if (big && ids.length > limit) ids = ids.sort((a, b) => hits.get(b) - hits.get(a) || (a < b ? -1 : 1)).slice(0, limit);
    return ids.map((id) => this.items.get(id)).filter(Boolean);
  }
}

/** Scope words are labelled elsewhere; sharing one is no evidence that two requests are the same. */
const NOT_EVIDENCE = new Set(['only', 'also', 'again', 'still', 'just', 'each', 'every', 'both', 'same', 'other']);

/**
 * Rank existing items as candidates for `text`.
 * Each item may carry `aliases` (earlier phrasings of the same request); the best phrasing counts.
 * With `opts.index`, an item that shares a rare word with the text (a word used by few items) is
 * always a candidate, however low its score, so that a paraphrase is never added without a question.
 * @template {{id: string, text: string, aliases?: string[], tags?: string[]}} T
 * @param {string} text
 * @param {T[]} items
 * `opts.strictIds`: items (earlier ones of the same list) whose keyword-floor evidence must be a word that, by
 * `opts.strictDf`, only two texts use: the pair itself.
 * @param {{weights?: (t: string) => number, tags?: string[], minScore?: number, limit?: number, index?: CandidateIndex, strictIds?: Set<string>, strictDf?: (t: string) => number}} [opts]
 * @returns {{item: T, score: number, auto: boolean, blockers: string[], via: string, shared: string[]}[]}
 */
export function rankCandidates(text, items, opts = {}) {
  const min = opts.minScore ?? TRIAGE_THRESHOLD;
  const index = opts.index;
  const dfMax = index ? Math.max(3, Math.ceil(0.04 * index.size)) : 0;
  const mine = normalise(text).set;
  const out = [];
  for (const item of items) {
    let best = null;
    for (const phrasing of [item.text, ...(item.aliases ?? [])]) {
      const c = compare(text, phrasing, { weights: opts.weights, tagsA: opts.tags, tagsB: item.tags });
      if (!best || c.score > best.c.score || (c.auto && !best.c.auto)) best = { c, phrasing };
    }
    if (!best) continue;
    let { score } = best.c;
    /** @type {string[]} */
    const shared = [];
    if (index && score < min + 0.1) {
      const profiles = [normalise(text), normalise(item.text), ...(item.aliases ?? []).map((a) => normalise(a))];
      const theirs = new Set([item.text, ...(item.aliases ?? [])].flatMap((ph) => [...normalise(ph).set]));
      for (const t of mine) if (theirs.has(t) && !WEAK.has(t) && !FILLER.has(t) && t.length >= 4 && !/^\d/.test(t) && !(t in PLATFORM) && !NOT_EVIDENCE.has(t) && (opts.strictIds?.has(item.id) ? (opts.strictDf?.(t) ?? 99) <= 2 : index.df(t) <= dfMax)) shared.push(plain(t, ...profiles));
      if (shared.length && score < min + 0.02 * shared.length) score = Math.round((min + 0.02 * Math.min(shared.length, 5)) * 1000) / 1000;
    }
    if (score >= min) out.push({ item, score, auto: best.c.auto, blockers: best.c.blockers, via: best.phrasing, shared });
  }
  out.sort((x, y) => y.score - x.score || x.item.id.localeCompare(y.item.id, 'en', { numeric: true }));
  return opts.limit ? out.slice(0, opts.limit) : out;
}
