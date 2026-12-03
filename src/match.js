// Fuzzy matching of a new feedback item against existing ledger items.
//
// Method (documented in the README):
//   1. Normalise: lower-case, strip accents and apostrophes, split into words and numbers,
//      drop stop words (including "still", "again", "please"), map a few spelling variants
//      (color/colour, phone/mobile ...), and lightly stem plurals and -ing/-ed.
//   2. Score = Dice coefficient of the two token sets: 2|A∩B| / (|A|+|B|).
//   3. If BOTH sides have words the other lacks (a substitution rather than extra detail),
//      the score is multiplied by SUBSTITUTION_PENALTY. Otherwise identical quoted phrases add 0.1.
//   4. Hard vetoes (score 0): the two texts contain different numbers; both contain quoted
//      phrases and the quoted phrases differ; or they contain opposite words
//      (bigger/smaller, show/hide, add/remove ...).
//   5. Matches when score >= threshold (default DEFAULT_THRESHOLD).
// Missing a re-raise costs a duplicate item; a false merge hides a new request. The
// settings therefore lean towards NOT merging.

export const DEFAULT_THRESHOLD = 0.75;
export const SUBSTITUTION_PENALTY = 0.85;

const STOP = new Set(
  (
    'a an the to of in on at for with and or but is are was were be been being it its this that these those ' +
    'there here i me my we our you your they them their he she him her so as by from into than then too very just ' +
    'also should would could can will shall must might may do does did done please pls still again yet already ' +
    'now currently really actually somehow bit little need needs needed want wants like get gets got ' +
    'make makes made ensure sure it s px'
  ).split(' '),
);

const SPELLING = {
  color: 'colour',
  colors: 'colour',
  colours: 'colour',
  center: 'centre',
  centered: 'centre',
  centred: 'centre',
  centering: 'centre',
  gray: 'grey',
  phone: 'mobile',
  phones: 'mobile',
  iphone: 'mobile',
  android: 'mobile',
  btn: 'button',
  bg: 'background',
  img: 'image',
  pic: 'image',
  picture: 'image',
  favorite: 'favourite',
  favorites: 'favourite',
  favourites: 'favourite',
  organise: 'organize',
  behaviour: 'behavior',
  grayed: 'grey',
  bigger: 'larger',
  big: 'large',
};

const ANTONYM_PAIRS = [
  ['larger', 'smaller'],
  ['large', 'small'],
  ['bigger', 'smaller'],
  ['increase', 'decrease'],
  ['show', 'hide'],
  ['shown', 'hidden'],
  ['visible', 'hidden'],
  ['add', 'remove'],
  ['add', 'delete'],
  ['enable', 'disable'],
  ['left', 'right'],
  ['top', 'bottom'],
  ['up', 'down'],
  ['open', 'close'],
  ['light', 'dark'],
  ['more', 'less'],
  ['before', 'after'],
  ['first', 'last'],
  ['on', 'off'],
  ['start', 'stop'],
  ['faster', 'slower'],
  ['higher', 'lower'],
  ['wider', 'narrower'],
  ['taller', 'shorter'],
  ['login', 'logout'],
  ['signin', 'signout'],
  ['sort', 'unsort'],
  ['lock', 'unlock'],
  ['expand', 'collapse'],
  ['mute', 'unmute'],
  ['allow', 'block'],
  ['accept', 'reject'],
  ['import', 'export'],
  ['upload', 'download'],
  ['prev', 'next'],
  ['previous', 'next'],
  ['earlier', 'later'],
  ['min', 'max'],
  ['minimum', 'maximum'],
  ['inline', 'block'],
];

/** @param {string} w */
export function stem(w) {
  let s = SPELLING[w] ?? w;
  if (/^\d/.test(s)) return s;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us')) s = s.slice(0, -1);
  if (s.length > 3 && /([^aeiou])\1$/.test(s) && !s.endsWith('ll') && !s.endsWith('ss')) s = s.slice(0, -1);
  return SPELLING[s] ?? s;
}

const ANTONYMS = ANTONYM_PAIRS.map(([a, b]) => [stem(a), stem(b)]);

/** @param {string} text */
function fold(text) {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, '');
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
    const q = fold(m.find((x, i) => i > 0 && x !== undefined) ?? '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (q) out.push(q);
  }
  return [...new Set(out)].sort();
}

/**
 * @param {string} text
 * @returns {{tokens: Set<string>, numbers: Set<string>, quotes: string[], norm: string}}
 */
export function normalise(text) {
  const hit = CACHE.get(text);
  if (hit) return hit;
  const result = normaliseUncached(text);
  if (CACHE.size > 5000) CACHE.clear();
  CACHE.set(text, result);
  return result;
}

/** @type {Map<string, ReturnType<typeof normaliseUncached>>} */
const CACHE = new Map();

/** @param {string} text */
function normaliseUncached(text) {
  const folded = fold(text);
  const raw = folded.match(/\d+(?:[.,]\d+)?|[a-z]+/g) ?? [];
  const tokens = new Set();
  const numbers = new Set();
  for (const w of raw) {
    if (/^\d/.test(w)) {
      const num = w.replace(',', '.');
      numbers.add(num);
      tokens.add(num);
    } else if (!STOP.has(w)) {
      tokens.add(stem(w));
    }
  }
  return { tokens, numbers, quotes: quotedPhrases(text), norm: raw.join(' ') };
}

/**
 * @param {Set<string>} a @param {Set<string>} b
 */
function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * @param {string} textA
 * @param {string} textB
 * @returns {{score: number, veto: string|null}}
 */
export function similarity(textA, textB) {
  const A = normalise(textA);
  const B = normalise(textB);
  if (A.tokens.size === 0 || B.tokens.size === 0) {
    return { score: A.norm !== '' && A.norm === B.norm ? 1 : 0, veto: null };
  }
  if (A.numbers.size > 0 && B.numbers.size > 0 && !sameSet(A.numbers, B.numbers)) {
    return { score: 0, veto: 'different numbers' };
  }
  if (A.quotes.length > 0 && B.quotes.length > 0 && A.quotes.join('\u0000') !== B.quotes.join('\u0000')) {
    return { score: 0, veto: 'different quoted text' };
  }
  for (const [x, y] of ANTONYMS) {
    if ((A.tokens.has(x) && !A.tokens.has(y) && B.tokens.has(y) && !B.tokens.has(x)) ||
        (A.tokens.has(y) && !A.tokens.has(x) && B.tokens.has(x) && !B.tokens.has(y))) {
      return { score: 0, veto: `opposite words (${x}/${y})` };
    }
  }
  let shared = 0;
  for (const t of A.tokens) if (B.tokens.has(t)) shared += 1;
  let score = (2 * shared) / (A.tokens.size + B.tokens.size);
  const onlyA = A.tokens.size - shared;
  const onlyB = B.tokens.size - shared;
  if (onlyA > 0 && onlyB > 0) score *= SUBSTITUTION_PENALTY;
  if (!(onlyA > 0 && onlyB > 0) && A.quotes.length > 0 && A.quotes.join('\u0000') === B.quotes.join('\u0000')) score = Math.min(1, score + 0.1);
  return { score: Math.round(score * 1000) / 1000, veto: null };
}

/**
 * Best existing item for `text`, or null.
 * @template {{id: string, text: string}} T
 * @param {string} text
 * @param {T[]} candidates
 * @param {number} [threshold]
 * @returns {{item: T, score: number}|null}
 */
export function findMatch(text, candidates, threshold = DEFAULT_THRESHOLD) {
  /** @type {{item: T, score: number}|null} */
  let best = null;
  for (const item of candidates) {
    const { score } = similarity(text, item.text);
    if (score >= threshold && (!best || score > best.score)) best = { item, score };
  }
  return best;
}
