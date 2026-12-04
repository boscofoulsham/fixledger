// Whole-line positive shapes, as data.
//
// A line may stop being an item (a title, an introduction, a heading, a sign-off, a greeting, the list owner's
// reply, a confirmation) only when the WHOLE line matches a narrow shape for that class and nothing is left over.
// Everything that does not match stays an item, flagged. Nothing here looks for problem words to decide that a line
// is safe to drop; `contentSigns` looks for any sign that a line says something (a number, a comparison, a verb), and
// a line with one is content.
//
// No part-of-speech tagger: a finite verb is recognised by a list of verbs and by position (a word ending in "s" that is
// followed by a preposition, a determiner, a number or an adverb is a verb: "Calendar starts on Sunday").

/** Words that may follow a verb in the third person ("starts on", "takes 40", "loops forever"). */
export const AFTER_VERB = new Set(
  'on in at to for from with when while after before if as the a an my your our their this that these those all every each no not last only too again twice thrice forever now still instead than up down out off over back never always sometimes often once until unless whenever without into onto by about around under behind between more less much very really quite so even also just then'.split(' '),
);

/** Auxiliary and negating words: a line with one of them says something. */
export const AUX = new Set(
  "is are was were be been being am has have had would can could should must cannot isn't aren't wasn't weren't doesn't don't didn't won't can't couldn't shouldn't wouldn't hasn't haven't hadn't not never no nothing nobody none neither nor without".split(' '),
);

/** Verbs that are not also plural nouns in a UI list: the third-person and past forms are verbs wherever they stand. */
const VERBS = (
  'crash fail freeze hang loop vanish disappear overlap flicker stutter break ignore forget lose hide confuse take give make keep go come get say return appear open close load work want need let allow cut clip scroll jump reset reload refresh log sign remember repeat stay remain swap pick draw cover show display fall pop mix shrink grow stretch squash crop truncate wrap spill leak mis misplace misalign duplicate double stop start run play pause drop jam block lock hold skip overwrite replace remove delete add miss flip rotate tilt zoom pin hit tap press click type enter submit charge bill send receive email text notify buzz ring beep sound sing speak read write print save sync import export upload download scan search find look seem feel think expect happen occur turn change switch move slide drift lag glitch bug glitch fire trigger count sort filter order book cancel rebook refund pay owe cost last end finish complete resume continue exit quit launch install update upgrade fix tell ask use try fit match suit sit lie stand walk fly sleep wake'
).split(' ');

/** Verbs that are also common plural nouns in a UI list ("Starts", "Orders", "Reports"): a verb only when something follows. */
const AMBIGUOUS = new Set('start stop play pause run sort order report update search change link share filter drop cover check count move scan save sync export import book call view set point test record request reply post pin show display download upload bug glitch lag count hit tap press type charge bill text email read write print fix use find turn switch end finish exit launch install'.split(' '));

const BASE_SET = new Set(VERBS);
// words that make the next word a noun ("dark mode toggle", "export button")
const NOUN_BEFORE = new Set('dark light mode new old add edit save search export import filter sort share print play pause stop start login logout sign log book order check report update change view link tab page screen button menu list item'.split(' '));
const inflect = (v) => {
  const s = v.endsWith('y') && !/[aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/.test(v) ? `${v}es` : `${v}s`;
  const d = v.endsWith('e') ? `${v}d` : v.endsWith('y') && !/[aeiou]y$/.test(v) ? `${v.slice(0, -1)}ied` : `${v}ed`;
  return [s, d];
};
const VERB_FORMS = new Map();
for (const v of VERBS) for (const f of inflect(v)) VERB_FORMS.set(f, v);
// irregular forms
for (const [f, v] of Object.entries({ went: 'go', came: 'come', got: 'get', took: 'take', gave: 'give', made: 'make', kept: 'keep', lost: 'lose', broke: 'break', froze: 'freeze', hung: 'hang', fell: 'fall', ran: 'run', sent: 'send', hid: 'hide', forgot: 'forget', stuck: 'stick', shows: 'show', says: 'say', does: 'do', goes: 'go', sat: 'sit' })) VERB_FORMS.set(f, v);

/** Base forms that, with a subject before them, are verbs ("Buttons overlap", "Apps crash"). Not the first word of a line. */
const BASE_VERBS = new Set('crash fail freeze hang loop vanish disappear overlap flicker stutter break ignore forget lose hide confuse appear open close load work scroll jump reset reload refresh cut clip stay remain swap duplicate double stop start drop jam block lock skip overwrite flip rotate leak spill shrink grow stretch'.split(' '));

/** Words that describe something wrong, a state or a sentiment about the app: content. */
const PROBLEM_WORDS = new Set(
  ('missing broken greyed grayed stuck blank wrong empty slow tiny huge blurry fuzzy laggy buggy ugly confusing misleading unreadable invisible unclickable truncated cropped clipped stretched squashed squished late early backwards upside twice thrice double duplicate duplicated overlapping flickering crashing freezing failing looping hanging disappearing ignored forgotten hidden covered misaligned off unavailable unusable useless pointless awful terrible horrible bad worse worst poor sluggish janky glitchy missing overdue stale old outdated invalid incorrect inconsistent unexpected random odd weird strange').split(' '),
);

const COMPARATIVES = new Set('less fewer than instead rather worse better bigger smaller larger longer shorter faster slower higher lower older newer too'.split(' '));
// a build or version number is part of a title, not a number that says something
const FRAME_NUMBER = /\b(?:build|round|batch|pass|iteration|beta|version|release|sprint|week|day|session|rc)\s*#?v?\d[\w.]*|\bv\.?\s?\d+(?:\.\d+)*\b|#\d+\b/gi;

/** Words that a title, an introduction or a heading is built from; none of them says anything about the app. */
export const TITLE_ANCHORS = new Set('feedback notes note bugs bug issues issue list report reports thoughts comments review reviews testing test findings results observations'.split(' '));
export const TITLE_FRAMES = new Set('build builds beta alpha round batch pass iteration release version sprint week weekly day daily session sessions rc preview'.split(' '));
export const TITLE_GLUE = new Set('for from of the on my our a an few some early final quick new latest more another first second third fourth last this weekend morning afternoon evening tonight today yesterday and and& plus testers tester team group users user parents friends everyone all thanks things bits stuff points items pieces ones one top rest couple lot batch set'.split(' '));
// "(tested on Zpix 7 + iPhone)": the devices a round was tried on, which is part of a title
const TESTED_ON = /\s*[-–—:(,]?\s*\(?(?:tested|testing|tried|run|checked)\s+(?:on|with|using|against)\s+([\p{L}\p{N}+,&/' .-]{1,60})\)?$/iu;
export const TITLE_PREPS = new Set('from for on after by with of at'.split(' '));
const DAYS_MONTHS = new Set('monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec'.split(' '));

const norm = (w) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '');
/** Words of a line, lower-cased and trimmed of punctuation. @param {string} t */
export const wordsOf = (t) => t.split(/\s+/).map(norm).filter(Boolean);

/**
 * Is there a finite-verb-like word in the words? Position matters for words that are also plural nouns.
 * @param {string[]} w
 */
function verbAt(w) {
  for (let i = 0; i < w.length; i++) {
    const x = w[i];
    if (AUX.has(x) || PROBLEM_WORDS.has(x)) return x;
    const base = VERB_FORMS.get(x);
    if (base) {
      if (!AMBIGUOUS.has(base)) return x;
      // "starts on Sunday", "shows the wrong total": a verb when something that follows a verb comes next
      if (i + 1 < w.length && (AFTER_VERB.has(w[i + 1]) || /\d/.test(w[i + 1]) || PROBLEM_WORDS.has(w[i + 1]))) return x;
      if (/ed$/.test(x) && i > 0) return x;
    }
    // a base form after a subject ("Prices show in dollars", "Buttons overlap"): a verb unless it follows a word that makes it a noun
    if (i > 0 && !NOUN_BEFORE.has(w[i - 1]) && !AFTER_VERB.has(w[i - 1]) && !TITLE_GLUE.has(w[i - 1])) {
      if (BASE_VERBS.has(x)) return x;
      if (BASE_SET.has(x) && !AMBIGUOUS.has(x)) return x;
      if (BASE_SET.has(x) && AMBIGUOUS.has(x) && i + 1 < w.length && (AFTER_VERB.has(w[i + 1]) || /\d/.test(w[i + 1]))) return x;
    }
  }
  return null;
}

/**
 * Why a line says something (a number, a comparison, a verb, a question), or null when it is a bare noun phrase.
 * @param {string} t @param {{numbersOk?: boolean}} [o] numbersOk: digits are build or version numbers
 * @returns {string|null}
 */
export function contentSigns(t, o = {}) {
  const plain = String(t).replace(/[’‘]/g, "'").replace(FRAME_NUMBER, ' ');
  if (/[?]/.test(plain)) return 'a question';
  const w = wordsOf(plain);
  if (!o.numbersOk && w.some((x) => /\d/.test(x))) return 'a number';
  const cmp = w.find((x) => COMPARATIVES.has(x));
  if (cmp) return `a comparison (${cmp})`;
  const v = verbAt(w);
  if (v) return `a verb or a problem word (${v})`;
  return null;
}

/** A preposition inside a heading is where the complaint hides ("Prices in dollars", "Payments on Android"): a plain noun phrase has none. */
const HEADING_PREPS = new Set('in on at for with without from after before when while during over under into to by about than as if'.split(' '));
/**
 * Is the text a short noun phrase: at most `max` words, no digits, no comparison, no verb, no sentence punctuation
 * inside? ("Settings page", "Checkout flow (iOS)", "Search results"; not "Checkout takes 40 seconds"). With `plain`, a
 * preposition is content too ("Prices in dollars"): a heading is a tag only when it is that plain.
 * @param {string} t @param {number} [max] @param {boolean} [plain]
 */
export function isNounPhrase(t, max = 5, plain = false) {
  const text = String(t).replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ').replace(/[\s:.!-]+$/, '').trim();
  const w = wordsOf(text);
  if (w.length === 0 || w.length > max) return false;
  if (plain && w.slice(1).some((x) => HEADING_PREPS.has(x))) return false;
  // each sentence on its own ("Quick one after Saturday's shift. Top ones first")
  return text.split(/[.!;]\s+/).every((sentence) => contentSigns(sentence) === null);
}

const isNum = (x) => /^(?:v?\.?\d+(?:\.\d+)*[a-z]?|#\d+|\d+(?:st|nd|rd|th))$/.test(x);
const isSep = (x) => /^[-–—:|·•/]+$/.test(x);

/**
 * A title is "<App> build 4 feedback", "Round 3 notes from Tuesday", "Bramble - build 2 feedback", "Build 12": an optional
 * app name (up to 4 words that say nothing), frame words (build, round, beta), numbers, one anchor word (feedback, notes)
 * and generic glue, with nothing after it except one "from/for/on <noun phrase of up to 4 words>". A dash, a colon or
 * a bracket followed by more words is content: "Build 4 feedback - search returns last year's results" is not a title.
 * @param {string} t
 * @returns {boolean}
 */
export function isTitleShape(t) {
  let plain = String(t).replace(/[’‘]/g, "'").replace(/^#+\s*/, '').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ').replace(/[\s:.!,;-]+$/, '').trim();
  const dev = plain.match(TESTED_ON);
  if (dev && contentSigns(dev[1].replace(/\d+/g, ' ')) === null) plain = plain.slice(0, dev.index).replace(/[\s:.!,;-]+$/, '').trim();
  // a TestFlight header: "New beta feedback - Kettlebook 1.2 (31)"
  plain = plain.replace(/(\s\d+(?:\.\d+)+)\s*\(\d+\)$/, '$1');
  if (!plain || /[()[\]?]/.test(plain)) return false;
  const tok = plain.split(/\s+/);
  const generic = (x) => {
    const n = norm(x);
    return TITLE_ANCHORS.has(n) || TITLE_FRAMES.has(n) || TITLE_GLUE.has(n) || TITLE_PREPS.has(n) || isNum(n) || /^[a-z]\d/.test(n);
  };
  // the last anchor or frame word closes the title proper
  let last = -1;
  tok.forEach((x, i) => {
    const n = norm(x);
    if (TITLE_ANCHORS.has(n) || TITLE_FRAMES.has(n)) last = i;
  });
  if (last < 0) return false;
  // before: an app name (words that say nothing), then generic words; separators only before the end of the title proper
  let i = 0;
  const name = [];
  while (i <= last && !generic(tok[i]) && !isSep(tok[i])) name.push(tok[i++]);
  if (name.length > 4 || (name.length > 0 && (contentSigns([...name, tok[name.length] ?? ''].join(' '), { numbersOk: true }) !== null))) return false;
  for (; i <= last; i++) if (!(generic(tok[i]) || isSep(tok[i]))) return false;
  // after: generic glue, or one preposition and a short noun phrase
  const tail = tok.slice(last + 1);
  let k = 0;
  while (k < tail.length && (generic(tail[k]) && !TITLE_PREPS.has(norm(tail[k])))) k++;
  if (k === tail.length) return true;
  // "- <App> 1.2": the app and its version number
  if (isSep(tail[k])) {
    const r = tail.slice(k + 1);
    const nm = r.slice(0, -1);
    return r.length >= 2 && r.length <= 4 && /^v?\d+(?:\.\d+)+$/.test(r[r.length - 1]) && !nm.some((x) => /\d/.test(x)) && contentSigns(nm.join(' ')) === null;
  }
  if (!TITLE_PREPS.has(norm(tail[k]))) return false;
  const np = tail.slice(k + 1);
  if (np.length === 0 || np.length > 4 || np.some((x) => isSep(x))) return false;
  // dates and weekdays are fine; any other digit is content
  if (np.some((x) => /\d/.test(x) && !isNum(norm(x)) && !DAYS_MONTHS.has(norm(x)))) return false;
  return contentSigns(np.filter((x) => !DAYS_MONTHS.has(norm(x)) && !isNum(norm(x))).join(' ')) === null;
}

// ---- The list owner's replies: only an acknowledgement is skipped.
const ACK_CORE = [
  '(?:thanks|thank you|thx|ta|cheers|ty|ta very much|much appreciated|appreciated)',
  '(?:ok|okay|ok cool|cool|great|noted|got it|understood|sure|will do|nice one|good catch|good spot|ack|seen|yep|yes|yeah|no worries|np)',
  '(?:on it|looking now|looking into it|looking at it|looking at these|checking|checking now|investigating|working on it|working on these|will look|will check|will look into it|will fix|will do|i\'ll look|i\'ll check|i\'ll fix|will have a look|will take a look|taking a look|having a look|noted)',
  '(?:fixed|done|sorted|resolved|shipped|released|merged|deployed)(?: in (?:build|v|version|round|beta) ?#?v?\\d[\\w.]*)?(?: now)?',
  '(?:fixed|done|sorted|resolved|shipped|released) in the next (?:build|release|version|one)',
  // a promise: "will push a fix tonight", "i'll sort it this week"
  "(?:will|i'll|we'll|i will|we will|going to|gonna) (?:push|ship|release|get|have|sort|fix|look at|check|do|send)(?: (?:a|the|that|it|this|these|those|them|all of them))?(?: (?:fix|fixes|update|patch|build|out|in|them|it))*",
  '(?:good (?:spot|catch)|nice one|great spot|well spotted)',
  '(?:build|v|version|beta) ?#?v?\\d[\\w.]*(?: is| are)? (?:out|up|live|ready|available|on testflight)(?: now)?',
];
const ACK_TAIL = '(?:\\s+(?:both|all|everyone|everybody|folks|guys|team|so much|again|a lot|a ton|very much|for (?:the )?(?:feedback|report|reports|reporting|testing|bugs|update|help|this|that|these|those|all of these|your help|the list|the notes)|this week|next week|this sprint|next sprint|today|tonight|tomorrow|now|later|shortly|soon|asap|first thing|this afternoon|this morning|this evening|on monday|on tuesday|on wednesday|on thursday|on friday))*';
const PROGRESS = /\b(looking (?:at|into)|checking|working on|investigating|having a look at|taking a look at|on)\s+((?:the |that |this |these |those |your )?[\p{L}'’ -]{2,40}?)(?=\s*(?:now|today|tonight|tomorrow|this week|shortly|soon|later|asap|[,.!;]|$))/giu;
export const OWNER_ACK = new RegExp(`^(?:(?:${ACK_CORE.join('|')})${ACK_TAIL}[\\s,;.!:–—-]*)+$`, 'i');
/**
 * May the list owner's line be skipped? Only an acknowledgement: thanks, "on it", "fixed in build 14", "will look",
 * a greeting, an emoji and nothing else. Any other line from the owner is kept as an item, flagged.
 * @param {string} t
 */
export function isOwnerAck(t) {
  const plain = String(t).replace(/[’‘]/g, "'").replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[\u{1F3FB}-\u{1F3FF}])/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return /\p{Extended_Pictographic}/u.test(t); // emoji only
  if (plain.length > 120) return false;
  // "looking at the login button now": progress on a named thing, as long as the name says nothing itself
  const progress = plain.replace(PROGRESS, (m, verb, np) => (contentSigns(np) === null ? `${verb} it` : m));
  if (OWNER_ACK.test(plain) || OWNER_ACK.test(progress)) return true;
  // an acknowledgement signed with a name: "On it, cheers Lou"
  const named = plain.replace(/[\s,–—-]+\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*)?$/u, '');
  return named !== plain && named.length > 0 && OWNER_ACK.test(named);
}

// ---- A heading becomes a tag only when it is a short noun phrase.
/**
 * May the text be a tag (a section heading)? A short noun phrase with no verb, number or comparison; or a title.
 * "Checkout takes 40 seconds" and "Calendar starts on Sunday" are not.
 * @param {string} t
 */
export function isHeadingShape(t) {
  const plain = String(t).trim();
  // a line that ends in a colon and introduces a list may be a longer phrase, as long as nothing in it says something
  // a line that ends in a colon and introduces a list may be a longer chat remark of more than one sentence, as long as nothing in it says something
  return isNounPhrase(plain.replace(/:\s*$/, ''), 5, true) || isTitleShape(plain) || (/:\s*$/.test(plain) && /[.!]\s+\S/.test(plain) && isNounPhrase(plain, 12));
}
