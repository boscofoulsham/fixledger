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

const ZERO_WIDTH = /[\u200B-\u200F\u2060\uFEFF]/g;
const ODD_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** @param {string} s */
export function clean(s) {
  return s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/\s+/g, ' ').trim();
}

const BULLET = /^[-*+•‣◦▪●○–—·]\s+/;
const NUMBERED = /^(?:\(?\d{1,4}[.)]|\(?[A-Za-z][.)]|\(?[ivxIVX]{2,6}[.)]|\((?:[ivxIVX]{1,5})\)|\d{1,3}\s+[-–—:](?=\s)|#\d{1,3}[.):]?(?=\s+\p{Lu}))\s+/u;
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
// "ok round 4 notes", "so here goes": opening chatter. Short, and the topic word must be about the feedback itself.
const CHATTER = /^(?:ok(?:ay)?|so|right|alright|anyway|well|hmm+)\b[\s,.!:-]*(?:.*\b(?:round|build|batch|notes?|feedback|dump|rant|thoughts|tweaks|here goes|more stuff|more things|the list|my list|a list)\b.*)$/i;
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
const NEGATED = /\b(?:not|no|never|isnt|isn't|doesnt|doesn't|dont|don't|cant|can't|wont|won't|still|stopped|stops?|n't|but|except|only|should|needs?)\b/i;
const HERE_COLON = /^(?:here(?:'s|’s| is| are)|so here|ok(?:ay)? here|below|found|what i)\b.*:$/i;
const TESTING_CHAT = /\b(?:been using|have been using|tried|tested|testing|played with|used it)\b/i;
const VERSIONISH = /(?:\bv\.?\s*\d|\d+\.\d+|#\d+|\b(?:build|round|batch|pass|week|day|session)\s*\d)/i;
// "-- Marta", "~ Sam", "— Priya"
const SIGNATURE = /^(?:--+|—|–|~)\s*[\p{Lu}][\p{L}'-]{1,15}(?:\s+[\p{Lu}][\p{L}'-]{1,15})?$/u;
// "that's all for now, really promising!", "ok that's it, cheers", "that's everything, see you thursday"
const THATS_ALL = /^(?:ok(?:ay)?\b[\s,.!-]*|right\b[\s,.!-]*|so\b[\s,.!-]*|anyway\b[\s,.!-]*)?(?:that'?s|thats|this is|and)\s+(?:it|all|everything|the lot|about it|all i (?:have|got)|all for (?:now|today|this (?:round|time)))\b/i;
const THATS_ALL_TAIL = /^(?:ok(?:ay)?\b[\s,.!-]*)?(?:that'?s|thats)\s+(?:it|all)\b/i;
// "Thanks — Priya", "cheers - Sam"
const SIGNOFF_DASH = /^(?:thanks|thank you|thx|cheers|ta|regards|best|many thanks|kind regards|speak soon)(?:\s+(?:so much|all|again))?\s*[–—-]+\s*[A-Za-z]{2,15}\s*[!.]*$/i;
// "<App> v0.9 - notes from testing", "Bramble – build 2 feedback", "Inkwell 0.5 - second pass"
const TITLE_BUILD2 = /^(?:[\p{L}\p{N}'&]+(?:\s+[\p{L}\p{N}'&]+){0,3}\s*)?(?:v\.?\s*\d[\w.]*\s*|\d+\.\d+(?:\.\d+)?\s*|(?:build|round|batch|pass|iteration|week|session)\s*#?\d+\s*|#\d+\s*)?\s*[–—-]\s*(?:(?:build|round|batch|pass|iteration)\s*#?\d+\b.*|(?:first|second|third|next|latest|another|one more)\s+(?:pass|round|batch|look|go)\b.*|(?:notes?|feedback|review|testing|bugs?)(?:\s+(?:from|on|for|after|round|build|v\d)\b.*|\s*\d*\s*))$/iu;
// "first round of notes", "second batch of feedback on ..."
const ROUND_OF_NOTES = /^(?:(?:first|second|third|next|latest|another|my|here is my|round \d+)\s+)?(?:round|batch|pass|set|list)\s+of\s+(?:notes|feedback|bugs|thoughts|issues|things)\b/i;
const INTRO_TITLE2 = /^(?:build|round|v)?\s*\S*\s*(?:feedback|notes?|review|bugs?|issues|changes|list|testing)\b\s*[-–—:(]/i;
const CONFIRM =
  /\b(?:works?|working|loads?|fixed|resolved|sorted|good|fine|great|perfect|better)\s+(?:now|again)\b|\b(?:is|are|looks?|seems?)\s+(?:fine|good|great|perfect|fixed|working)\s+now\b|^(?:fixed|done|works)\b[\s!.:,-]*$|\b(?:is|are|has been|have been)\s+(?:now\s+)?(?:fixed|resolved|sorted)\b/i;
// Softer confirmations ("X is gone", "much better", "<X> is in the total now, nice") could also be a
// request, so they are flagged, not dropped.
const SOFT_CONFIRM = /\b(?:is|are|has been|have been)\s+(?:now\s+)?(?:gone|removed)\b|\b(?:much|way|so much|lots|a lot) better\b/i;
const NOW_POSITIVE = /\bnow\b/i;
const THANKS_CLAUSE = /\b(?:thanks|thank you|thx|cheers|ty)\b(?:[\s\p{Extended_Pictographic}\uFE0F!.]*$|\s*[,!])/iu;
// A confirmation that also reports something else is a request: "login works now, but the session still expires".
// Request verbs and trouble words count too ("make X work again", "blank", "stopped").
const RESIDUAL =
  /\b(?:but|still|except|however|although|though|only|apart from|aside from|besides|yet|otherwise|whereas|while|not|never|no|missing|errors?|fail\w*|broken|wrong|nothing|crash\w*|bugs?|issues?|problems?|slow|too|also|more|needs?|should|could|can|please|pls|plz|doesn'?t|don'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|n't|forgot|lost|stuck|ugly|off|make|makes|get|gets|bring|let|allow|would|stopped|blank|broke|add|fix|change|want|wants|stop|remove|give|turn|loop)\b|[?]/i;
// Words that make a line a request, whatever else it says. A line that has one is never dropped as chat.
const REQUEST_WORDS =
  /\b(?:make|makes|get|gets|bring|add|fix|change|please|pls|plz|should|shouldn'?t|can you|could you|can|could|would|need|needs|want|wants|wanna|let|allow|stop|stopped|remove|show|give|turn|revert|undo|restore|support|enable|disable|hide|blank|broke|broken|crash\w*|bugs?|again|still|but|not|never|cannot|can'?t|doesn'?t|don'?t|isn'?t|aren'?t|won'?t|missing|wrong|fail\w*|errors?|slow|loop|stuck|nothing|empty|dead|freez\w*|hang\w*)\b|[?]/i;
const CAPS_PROBLEM = /\b(?:BROKEN|BROKE|BUGS?|CRASH\w*|AGAIN|STILL|FAIL\w*|ERRORS?|LOOP|STUCK|BLANK|MISSING|WRONG|DEAD|SLOW|FREEZ\w*|HANG\w*|NOT|NO|CAN'?T|DOESN'?T|WON'?T|NEVER|FIX|MAKE|ADD|PLEASE)\b/;
/** @param {string} t */
export function hasRequestSignal(t) {
  return REQUEST_WORDS.test(t) || CAPS_PROBLEM.test(t);
}
const VERBISH = /\b(?:works?|working|worked|fails?|failed|shows?|showing|opens?|loads?|loading|breaks?|broke|is|are|was|were|has|have|does|do|keeps?|goes|stops?|takes?|gets?|says?|looks?|sends?|saves?|forgets?|sorts?)\b/i;
const COMPLETION =
  /^(?:[\p{L}\p{N}'’/&-]+(?:\s+[\p{L}\p{N}'’/&-]+){0,4}\s+)?(?:works?|working|fixed|done|sorted|resolved)(?:\s+now)?$/iu;
const PARTIAL = /\b(?:half|some|only|partly|partially|sometimes|mostly|barely|kind of|sort of|mainly|rarely|usually|occasionally|nothing|nobody|neither|hardly|almost|nearly)\b/i;
const TICKS = /(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu;
/**
 * The only lines that may be dropped as a confirmation: "works", "fixed", "done", "sorted" (also
 * working, resolved) with an optional subject and an optional "now" or "thanks". No "again",
 * "still", "but", request verbs, question marks or ALL-CAPS problem words. An emoji or tick is
 * ignored; it never turns a line into a confirmation.
 * @param {string} t
 */
export function isExactConfirmation(t) {
  if (/[?]/.test(t)) return false;
  let plain = t.replace(TICKS, ' ').replace(/\s+/g, ' ').trim();
  plain = plain.replace(/[\s,;:!.-]*\b(?:thanks|thank you|thx|ta|cheers|ty)\b[\s!.]*$/i, '');
  plain = plain.replace(/^[\s!.,:;-]+|[\s!.,:;-]+$/g, '');
  if (!plain || plain.split(/\s+/).length > 7) return false;
  if (hasRequestSignal(plain) || PARTIAL.test(plain)) return false;
  return COMPLETION.test(plain);
}
/** A pure confirmation: short, positive, and nothing else in the line. */
export function isPureConfirmation(t) {
  const plain = t.replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|✓|✔|☑)/gu, '').trim();
  if (plain.split(/\s+/).length > 14) return false;
  if (RESIDUAL.test(plain)) return false;
  // a second sentence after the confirmation is more to say
  const sentences = plain.split(/(?<=[.!])\s+(?=\S)/).filter((x) => /\p{L}/u.test(x));
  const thanks = /^(?:thanks|thank you|thx|ta|cheers|nice|great|good|perfect|brilliant)\b/i;
  return sentences.filter((x) => !thanks.test(x.trim())).length <= 1;
}
// Contrast or request words. RESIDUAL also holds trouble words ("crash", "broken"), which a confirmation can
// mention ("the crash is gone"); this one does not.
const CONTRAST =
  /\b(?:but|still|except|however|although|though|only|apart from|aside from|besides|yet|otherwise|whereas|not|never|no|missing|should|could|can|please|pls|plz|doesn'?t|don'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|n't|make|makes|get|gets|bring|let|allow|would|add|fix|change|want|wants|stop|stopped|remove|give|turn|need|needs|also|too|more|forgot)\b|[?]/i;
const IMPERATIVE_START =
  /^(?:please\s+)?(?:show|hide|use|put|set|keep|enable|disable|support|try|switch|move|rename|replace|send|include|prevent|improve|reduce|increase|decrease|restore|revert|ensure|allow|offer|provide|stop|bring|let)\b/i;
const ENDS_COMPLETE = /\b(?:works?|working|fixed|sorted|done|resolved)\b[\s!.,]*(?:\p{Extended_Pictographic}|\uFE0F|\s)*(?:(?:thanks|thank you|danke|cheers|ta)\b.*)?$/iu;
const BE_POSITIVE_EMOJI = /\b(?:is|are)\b.*[👍👌✅🎉🙌]/u;
const POSITIVE_COMPARATIVE = /\b(?:is|are|feels?|looks?|seems?)\s+(?:much |way |a lot |so much )?(?:quicker|faster|smoother|cleaner|nicer|better|sharper|clearer|snappier|lovely|great|good|nice)\b/i;
/**
 * A line that reads like a confirmation but is not an exact one ("looks good now", "postage is in the
 * total now, nice", "purple is nicer, thank you"). It is kept and flagged: it may be a request.
 * @param {string} t
 */
export function looksLikeConfirmation(t) {
  if (t.split(/\s+/).length > 14 || CONTRAST.test(t) || IMPERATIVE_START.test(t)) return false;
  return (
    CONFIRM.test(t) ||
    SOFT_CONFIRM.test(t) ||
    NOW_POSITIVE.test(t) ||
    THANKS_CLAUSE.test(t) ||
    ENDS_COMPLETE.test(t) ||
    BE_POSITIVE_EMOJI.test(t) ||
    POSITIVE_COMPARATIVE.test(t)
  );
}

// Words that carry no request. A line made of nothing else ("also", "hola! some from me", "Danke!") is filler.
const FILLER_LINE_WORDS = new Set(
  ('also and plus more ok okay hola hi hello hey hiya yo some from me mine here couple few bits things goes ' +
    'danke vielen dank thanks thank you gracias merci grazie cheers ta thx ty tack obrigado bye ciao adios hasta luego ' +
    'saludos gruss gruesse regards sorry yeah yep yup mm mmm mhm hmm hm uh um umm uhm erm right sure oh wait what else').split(' '),
);
const FILLER_HEADING_WORDS = new Set(
  'a an another next last final one ones two three four five six seven eight nine ten more few couple some from me us mine of things bits items points notes also and plus here come here\'s heres batch part'.split(' '),
);
/** A heading made only of filler ("couple more from me:", "two more:") must not become a tag. @param {string} title */
function isFillerHeading(title) {
  const w = title.toLowerCase().replace(/[^\p{L}' ]/gu, ' ').split(/\s+/).filter(Boolean);
  return w.length > 0 && w.every((x) => FILLER_HEADING_WORDS.has(x) || FILLER_LINE_WORDS.has(x));
}
/** @param {string[]} words */
function isFillerWords(words) {
  const w = words.map((x) => x.toLowerCase().replace(/[^\p{L}']/gu, '').replace(/[üÜ]/g, 'ue')).filter(Boolean);
  return w.length >= 1 && w.length <= 6 && w.every((x) => FILLER_LINE_WORDS.has(x) || FILLER_LINE_WORDS.has(x.replace(/'/g, '')));
}

// Spoken or typed asides that are never requests.
const CHAT_PHRASES = [/^(?:oh\s+)?wait[, ]+(?:one|just|another)\s+(?:more|thing)(?:\s+thing)?$/i, /\b(?:can you hear me|is this (?:on|recording)|testing,? (?:one|1)[, ]+(?:two|2))\b/i];
/**
 * @param {string} line cleaned text
 * @param {boolean} afterSignoff
 * @returns {{reason: string, risky: boolean}|null} risky: it looks like chat but also says something
 *   that could be a request, so it must not be dropped
 */
function classifyNoise(line, afterSignoff) {
  const t = line.trim();
  if (t.length > 200) return null; // long lines are never filler (and are not worth regex time)
  const words = t.split(/\s+/).length;
  if (isExactConfirmation(t)) return { reason: 'confirmation', risky: false };
  const plain = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/[!.,:;]+\s*$/g, '').trim();
  const plainWords = plain.split(/\s+/).filter(Boolean);
  const sig = hasRequestSignal(t);
  const loose = (reason, s = sig) => ({ reason, risky: s });
  if (words <= 14 && (THATS_ALL.test(plain) || THATS_ALL_TAIL.test(plain)) && !RESIDUAL.test(plain.replace(THATS_ALL, ''))) return { reason: 'sign-off', risky: false };
  if (words <= 14 && TITLE_BUILD2.test(plain)) return loose('intro');
  if (words <= 12 && SIGNOFF_DASH.test(plain)) return { reason: 'sign-off', risky: false };
  if (words <= 4 && SIGNATURE.test(t)) return { reason: 'sign-off', risky: false };
  if (words <= 20 && ROUND_OF_NOTES.test(plain)) return loose('intro');
  if (words <= 20 && HERE_COLON.test(t)) return loose('intro');
  if (words <= 12 && PRAISE.test(plain) && !NEGATED.test(plain)) return loose('sign-off');
  if (words <= 16 && APOLOGY.test(plain)) return loose('chatter');
  if (words <= 14 && (TITLE_BUILD.test(plain) || NOTES_BELOW.test(plain))) return loose('intro');
  if (words <= 30 && TITLE_ROUND_SENTENCE.test(plain)) return loose('intro');
  if (words <= 12 && CLOSER_START.has((plainWords[0] ?? '').toLowerCase().replace(/[^a-z]/g, '')) && plainWords.every((w) => CLOSER_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')) || w.toLowerCase().replace(/[^a-z']/g, '') === "that's")) return loose('sign-off');
  if (words <= 16 && (INTRO_FEW.test(t) || /(?:👇|⬇\uFE0F|⬇)\s*$/u.test(t))) return loose('intro');
  if (words <= 10 && CHATTER.test(t)) return loose('chatter');
  if (words <= 14 && INTRO_TITLE2.test(t)) return loose('intro');
  if (words <= 8 && INTRO_ROUND.test(t)) return loose('intro');
  if (GREETING_ONLY.test(t)) return { reason: 'greeting', risky: false };
  if (SIGNOFF.test(t)) return { reason: 'sign-off', risky: false };
  if (afterSignoff && words === 1) return { reason: 'sign-off name', risky: false };
  if (words <= 14 && CLOSING.test(t)) return loose('closing', hasRequestSignal(t.replace(/\b(?:please|pls|let me know|ping me|message me|dm me|shout|get in touch|reach out)\b/gi, '')));
  const bare = t.replace(/[\s:.!]+$/, '');
  if (words <= 14 && !bare.includes(':')) {
    if (INTRO_ASK.test(bare)) return loose('intro', hasRequestSignal(bare.replace(INTRO_ASK_LEAD, '')));
    if (INTRO_HERE.test(bare) || (words <= 8 && INTRO_TITLE.test(bare))) return loose('intro');
  }
  if (t.endsWith(':') && words <= 14 && new RegExp(`\\b(?:following|these|below)\\b|\\b${FEEDBACK_WORDS}:$`, 'i').test(t)) {
    return loose('intro');
  }
  if (words <= 14 && CHAT_PHRASES.some((re) => re.test(plain) && !hasRequestSignal(plain.replace(re, ' ')))) return { reason: 'chatter', risky: false };
  if (/\p{L}/u.test(plain) && isFillerWords(plainWords) && !/[?]/.test(t)) return { reason: 'filler', risky: false };
  return null;
}
const INTRO_ASK_LEAD = /^(?:please|pls|can you|could you)\s+(?:fix|do|change|handle|look at|address)\s+(?:the following|these|those|all of these|everything below|the below)\b/i;

/**
 * Returns a reason string when the (plain, unmarked) line is conversational filler and says nothing
 * that could be a request.
 * @param {string} line cleaned text
 * @param {boolean} afterSignoff true if the previous line was a sign-off
 * @returns {string|null}
 */
export function noiseReason(line, afterSignoff = false) {
  const r = classifyNoise(line, afterSignoff);
  return r && !r.risky ? r.reason : null;
}

/**
 * The line looks like chat (an introduction, a sign-off, a title) but also contains a request word,
 * so the parser keeps it as an item and flags it instead of dropping it.
 * @param {string} line cleaned text @param {boolean} [afterSignoff]
 * @returns {string|null}
 */
export function chatFlag(line, afterSignoff = false) {
  const r = classifyNoise(line, afterSignoff);
  return r?.risky ? `looks like ${r.reason === 'intro' ? 'an introduction or title' : r.reason === 'closing' ? 'a closing remark' : 'chat'} but also mentions a problem or a request` : null;
}

// Chat exports. https://faq.chatapp.example/1180414079177245 describes the export as one line per message
// ("[date, time] Name: text" on iOS, "date, time - Name: text" on Android; format varies by locale), with
// system lines such as "<Media omitted>" and the end-to-end encryption notice. Slack pastes put "Name  9:58 AM"
// above each message. These shapes are recognised; anything else stays a plain line.
const QUOTE_PREFIX = /^\s*(?:>\s?)+/;
const WA_IOS = /^\[\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\]\s*/;
const WA_ANDROID = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\s+[-–]\s+/;
const WA_SENDER = /^([^:]{1,40}?):\s*(?=\S|$)/;
const SYSTEM_LINE =
  /^(?:<\s*(?:media|image|video|audio|sticker|gif|document|contact card|voice message)s? omitted\s*>|(?:image|video|audio|sticker|gif|document|media) omitted|<attached:[^>]*>|<this message was edited>|this message was deleted\.?|you deleted this message\.?|messages and calls are end-to-end encrypted\b.*|missed (?:voice|video) call\b.*|\d+ repl(?:y|ies)|(?::[\w+'-]+:\s*\d*\s*)+|(?:\p{Extended_Pictographic}\uFE0F?\s*)+\d*|reply|reply all|edited|forwarded|begin conversation|\[(?:image|video|attachment|file|gif)\]|seen|delivered|show more|see more)$/iu;
// Name, then an optional day ("Yesterday", "Mon", "9/12", "9 Dec") and the time: Slack, Teams.
const HEADER_DAY = '(?:(?:Today|Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*|\\d{1,2}[/.]\\d{1,2}(?:[/.]\\d{2,4})?|\\d{1,2}\\s+[A-Z][a-z]{2,8}),?\\s+';
const SLACK_HEADER = new RegExp(
  `^\\p{Lu}[\\p{L}'’.-]*(?:\\s+\\p{Lu}[\\p{L}'’.-]*){1,2}(?:\\s+\\([\\p{L}/ ]{2,15}\\))?,?\\s+\\[?(?:${HEADER_DAY})?\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[AaPp][Mm])?\\]?$`,
  'u',
);
// A transcript segment starts with its time: "[00:00:09] text", "(0:12) text".
const TRANSCRIPT_TS = /^(?:\[\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]|\(\d{1,2}:\d{2}(?::\d{2})?\)|\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)\s+(?=\S)/;
const SLACK_HEADER_ONE = /^\p{Lu}[\p{L}'’.-]*,?\s+\[?\d{1,2}:\d{2}(?::\d{2})?\s?[AaPp][Mm]\]?$/u;

/**
 * Splits one raw line into what to parse and what the chat format said about it.
 * @param {string} raw
 * @returns {{raw: string, s: string, quoted: boolean, system: boolean, header: boolean, headerOne: boolean}}
 */
function prepLine(raw) {
  let r = raw;
  let quoted = false;
  const q = r.match(QUOTE_PREFIX);
  if (q) {
    quoted = true;
    r = r.slice(q[0].length);
  }
  let s = clean(r);
  const wa = s.match(WA_IOS) ?? s.match(WA_ANDROID);
  if (wa) {
    s = s.slice(wa[0].length);
    const who = s.match(WA_SENDER);
    if (who && !SYSTEM_LINE.test(s)) s = s.slice(who[0].length);
  }
  s = s.replace(TRANSCRIPT_TS, '').replace(/\s+\(edited\)$/i, '').trim();
  const system = SYSTEM_LINE.test(s);
  const header = !wa && SLACK_HEADER.test(s);
  const headerOne = !wa && !header && SLACK_HEADER_ONE.test(s);
  return { raw: r, s, quoted, system, header, headerOne };
}

/**
 * Flags that apply to a line whatever its shape: it is kept, and triage decides.
 * @param {string} text item text @param {{checked?: boolean|null}} [ctx]
 * @returns {string|undefined}
 */
function commonFlag(text, ctx = {}) {
  if (ctx.checked === true && !isExactConfirmation(text)) return 'ticked in the paste: done already, or still wanted?';
  if (looksLikeConfirmation(text)) return 'looks like a confirmation ("works now", "X is gone", "much better"), not a request';
  if (/^\^+\s/.test(text)) return 'refers to the message above (a caret): part of that request?';
  if (/[✓✔☑✅]\uFE0F?\s*$/u.test(text)) return 'ends with a tick: done already, or a request?';
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length >= 2 && letters === letters.toUpperCase() && text.split(/\s+/).length <= 6 && !/\d/.test(text) && !CAPS_PROBLEM.test(text)) {
    return 'a short ALL-CAPS line: a heading, or a request?';
  }
  if (!/\p{L}/u.test(text)) return 'no words, only numbers or symbols';
  return undefined;
}

/**
 * Lines that might be conversation but that a person could also mean as a request. They are kept as
 * items and flagged for triage ("is this a request?") rather than guessed at.
 * @param {string} s cleaned line @param {string} body line without a greeting prefix
 * @param {{greeting: boolean, last: boolean, listFollows?: boolean}} ctx
 * @returns {string|null}
 */
export function uncertainReason(s, body, ctx) {
  ctx = { listFollows: false, ...ctx };
  const words = body.split(/\s+/).length;
  if (ctx.greeting && words <= 30 && /\b(?:round|batch|notes?|feedback|below|here goes|first|second|been using|tested|tried|testing)\b/i.test(body)) return 'a greeting followed by chat';
  if (words >= 6 && words <= 40 && TESTING_CHAT.test(body)) return 'chat about testing the app';
  const dash = s.match(/^([\p{L}\p{N}'&#. ]{1,30}?)\s[–—-]\s+(.+)$/u);
  if (dash && VERSIONISH.test(dash[1]) && words <= 20) return 'a title with a version or build number';
  if (ctx.last && words <= 4 && /^\p{Lu}[\p{L}'’-]*$/u.test(s.split(/\s+/).at(-1) ?? '') && !RESIDUAL.test(s)) return 'ends like a name (a sign-off?)';
  if (/^(?:hey+a?|hiya|hello|hi|yo|dear|good (?:morning|afternoon|evening))\b/i.test(s) && words >= 4) return 'starts like a greeting';
  if (s.endsWith(':') && ((words >= 5 && ctx.listFollows) || words >= 7)) return 'a sentence ending in a colon before a list (an introduction?)';
  if ((THATS_ALL.test(s) || SIGNOFF_DASH.test(s)) && words <= 20) return 'a closing remark with more in it';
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
    const p = prepLine(lines[j]);
    const t = p.s;
    if (!t) continue;
    const { marked } = stripMarker(t);
    return { marked: marked && !p.quoted, indent: indentOf(p.raw), glyph: EMOJI_BULLET.test(t) ? [...t][0] : '' };
  }
  return null;
}

/** @param {string} raw */
function indentOf(raw) {
  let n = 0;
  for (const ch of raw) {
    if (ch === ' ') n += 1;
    else if (ch === '\t') n += 4;
    else if (ch === '\u00A0') n += 1;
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
  } else if ((m = rest.match(CHECK_GLYPH))) {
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
  // A short ALL-CAPS line is a heading only when a list follows it, and never when it names a problem
  // ("SEARCH BROKEN AGAIN" is a request).
  if (allCaps) {
    // "BUGS" or "BUGS AND ISSUES" name a section; "BUG IN CHECKOUT" or "SEARCH BROKEN AGAIN" are requests.
    const nounsOnly = /^(?:(?:BUGS?|ISSUES?|ERRORS?|PROBLEMS?|CRASHES|FIXES|AND|OTHER|MISC)\s*&?\s*)+$/.test(title);
    return listFollows && words <= 6 && (nounsOnly || (!CAPS_PROBLEM.test(title) && !hasRequestSignal(title))) ? title : null;
  }
  if (emoji) {
    const g = [...emoji.trim()][0];
    if (words <= 2 && listFollows && next?.glyph && next.glyph !== g) return title;
    return null;
  }
  // A heading names a thing; a line with a request word or a verb in it is a request that happens to precede a list.
  const lowerLong = /^\p{Ll}/u.test(title) && words >= 3;
  const tickEnd = /[✓✔☑✅]\uFE0F?\s*$/u.test(s) || TRAILING_EMOJI.test(s);
  if (words <= 4 && listFollows && !lowerLong && !tickEnd && !noiseReason(title) && !isFillerHeading(title) && !hasRequestSignal(title) && !VERBISH.test(title)) return title;
  return null;
}

/**
 * Is this marked line a section label ("Orders page", "Login") rather than a request? It must be short, have no
 * request or trouble word, and have sub-items under it.
 * @param {string} text
 */
function looksLikeLabel(text) {
  const t = text.replace(/:\s*$/, '');
  const words = t.split(/\s+/).length;
  if (words > 4 || t.length > 40 || /[.!?,;()"“”]/.test(t) || !/\p{L}/u.test(t)) return false;
  if (hasRequestSignal(t) || looksLikeConfirmation(t) || isExactConfirmation(t)) return false;
  return !noiseReason(t);
}

/**
 * The sub-items directly under line `idx`.
 * @param {string[]} lines @param {number} idx @param {number} indent
 * @returns {{count: number, enumerated: boolean, long: number}}
 */
function childInfo(lines, idx, indent) {
  let childIndent = -1;
  let count = 0;
  let long = 0;
  let enumerated = true;
  for (let j = idx + 1; j < lines.length; j++) {
    const p = prepLine(lines[j]);
    if (!p.s) continue;
    const ind = indentOf(p.raw);
    if (ind <= indent) break;
    if (p.quoted) break;
    const { rest, marked } = stripMarker(p.s);
    if (childIndent < 0) childIndent = ind;
    if (ind !== childIndent || !marked) continue;
    count += 1;
    if (clean(rest).split(/\s+/).length >= 4) long += 1;
    if (!NUMBERED.test(p.s)) enumerated = false;
  }
  return { count, enumerated: count > 0 && enumerated, long };
}

/**
 * @typedef {{text: string, detail: string[], tags: string[], checked: boolean|null, line: number, unsure?: string, original?: string}} ParsedItem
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
  // Section labels ("1. Orders page" with "a. ..." under it): they tag only the items nested under them.
  /** @type {{indent: number, slug: string}[]} */
  let sections = [];
  /** @type {ParsedItem|null} */
  let current = null;
  /** @type {{kind: 'item'|'detail'}|null} */
  let last = null;
  let rootIndent = -1;
  /** @type {number[]} */
  let indentStack = [];
  let blankBefore = false;
  let prevReason = null;
  let lastLine = -1;
  let firstMarked = -1;
  let lastMarked = -1;
  let markedCount = 0;
  let firstLine = -1;
  let nonBlank = 0;
  const prepped = lines.map(prepLine);
  prepped.forEach((p, i) => {
    const c = p.s;
    if (!c) return;
    lastLine = i;
    nonBlank += 1;
    if (firstLine < 0) firstLine = i;
    if (!p.quoted && !SEPARATOR.test(c) && !MD_HEADING.test(c) && stripMarker(c).marked) {
      markedCount += 1;
      if (firstMarked < 0) firstMarked = i;
      lastMarked = i;
    }
  });

  const skip = (n, text, reason) => {
    skipped.push({ line: n, text, reason });
    prevReason = reason;
  };
  const pushHeading = (level, title) => {
    const slug = slugTag(title);
    headings = headings.filter((h) => h.level < level);
    sections = [];
    if (slug) headings.push({ level, slug });
    current = null;
    last = null;
    rootIndent = -1;
    indentStack = [];
  };
  const newItem = (n, text, checked, indent, unsure, original) => {
    current = { text, detail: [], tags: [...headings.map((h) => h.slug), ...sections.map((x) => x.slug)], checked, line: n, ...(unsure ? { unsure, original } : {}) };
    items.push(current);
    last = { kind: 'item' };
    rootIndent = indent;
    indentStack = [indent];
  };

  lines.forEach((rawLine, idx) => {
    const n = idx + 1;
    const P = prepped[idx];
    const raw = P.raw;
    const indent = indentOf(raw);
    const s = P.s;
    if (!s) {
      blankBefore = true;
      return;
    }
    const wasBlank = blankBefore;
    blankBefore = false;
    const prev = prevReason;
    prevReason = null;

    if (P.system) return skip(n, s, 'chat system line');
    if (P.header) return skip(n, s, 'chat header (name and time)');
    if (SEPARATOR.test(s)) return skip(n, s, 'separator');

    // Quoted email text (">"): earlier messages, probably not requests, but never dropped: flagged.
    if (P.quoted) {
      const { rest } = stripMarker(s);
      const qt = clean(rest);
      if (!/[\p{L}\p{N}]/u.test(qt)) return skip(n, s, 'no text');
      current = null;
      last = null;
      rootIndent = -1;
      indentStack = [];
      items.push({ text: qt, detail: [], tags: [...headings.map((h) => h.slug), ...sections.map((x) => x.slug)], checked: null, line: n, unsure: 'quoted text from an earlier email: a request?', original: rawLine.trim() });
      return undefined;
    }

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
    if (!wrapped) while (sections.length > 0 && indent <= sections[sections.length - 1].indent) sections.pop();
    const loose = wrapped ? null : looseHeading(s, indent, next);
    if (loose) {
      pushHeading(2, loose);
      return undefined;
    }

    const { rest, checked, marked } = stripMarker(s);
    const text = clean(rest);

    if (marked) {
      if (!/[\p{L}\p{N}]/u.test(text)) return skip(n, s, 'no text');
      const nr = checked === false ? null : noiseReason(text);
      if (checked === true && isExactConfirmation(text)) return skip(n, s, 'confirmation (ticked)');
      if (nr === 'confirmation' || nr === 'filler') return skip(n, s, nr);
      if (current && rootIndent >= 0 && indent > rootIndent) {
        while (indentStack.length > 0 && indent <= indentStack[indentStack.length - 1]) indentStack.pop();
        const level = indentStack.length;
        indentStack.push(indent);
        current.detail.push(`${'  '.repeat(Math.max(0, level - 1))}${text}`);
        last = { kind: 'detail' };
        return undefined;
      }
      // A short line with no verb and sub-items under it is a section label: its sub-items are the requests.
      // Strong evidence: lettered or numbered sub-items under a numbered line (or two or more of them). A
      // bulleted line needs two or more sub-items that are all sentences. Anything less is an item with detail
      // (one sub-item is a detail) or, when it looks like a label, an item flagged for a decision.
      let ambiguous;
      const kids = childInfo(lines, idx, indent);
      if (kids.count > 0 && looksLikeLabel(text)) {
        const strong = kids.enumerated && (NUMBERED.test(s) || kids.count >= 2);
        const weak = kids.count >= 2 && kids.long === kids.count;
        if (strong || weak) {
          const slug = slugTag(text.replace(/:\s*$/, ''));
          if (slug) sections.push({ indent, slug });
          current = null;
          last = null;
          rootIndent = -1;
          indentStack = [];
          return undefined;
        }
        if (kids.count >= 2) ambiguous = `a short line with ${kids.count} sub-items: a section title or a request?`;
      }
      const closing = /^(?:cheers|thanks|thank you|thx|ta|sorry|appreciate|many thanks|kind regards|best wishes)\b/i.test(text) && text.split(/\s+/).length <= 16 && !RESIDUAL.test(text);
      newItem(n, text, checked, indent, closing ? 'a thank-you or closing remark' : (ambiguous ?? chatFlag(text) ?? commonFlag(text, { checked })), s);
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
    if (gm && body !== s && body.split(/\s+/).length <= 30 && HOPE_TRIED.test(body) && !RESIDUAL.test(body)) return skip(n, s, 'intro');

    // Short plain line ending in ":" is a heading that tags what follows.
    if (body.endsWith(':') && body.split(/\s+/).length <= 8 && body.length <= 60 && (!hasRequestSignal(body) || (next?.marked && !hasRequestSignal(body.replace(/\b(?:still|again|broken|bugs?|issues?|errors?|crash\w*|but|not|working|wrong|missing)\b/gi, ' ')) && !body.includes('?')))) {
      if (isFillerHeading(body.slice(0, -1))) return skip(n, s, 'filler');
      pushHeading(2, body.slice(0, -1));
      return undefined;
    }
    if (!/[\p{L}\p{N}]/u.test(body) || /^\(?\d{1,4}[.)]$/.test(body)) return skip(n, s, 'no text');
    body = body.replace(/^(?:new|bug|feature|idea|todo|request|improvement|enhancement)\s*:\s+(?=\S)/i, '');
    // In a list written with bullets or numbers, plain prose before the first and after the last item is
    // usually the sender talking, not a request.
    let outside = markedCount >= 3 && (idx < firstMarked || idx > lastMarked) ? 'prose outside the bulleted list (an introduction or a sign-off?)' : null;
    // A list of plain lines has no markers to lean on; its first and last lines are the likeliest chat.
    if (!outside && markedCount < 3 && nonBlank >= 4 && (idx === firstLine || idx === lastLine) && body.split(/\s+/).length <= 12) outside = 'first or last line of a list without bullets (a title or a sign-off?)';
    const headerOne = P.headerOne ? 'looks like a chat header (name and time): not a request?' : null;
    const unsure =
      uncertainReason(s, body, { greeting: Boolean(gm && body !== s), last: idx === lastLine, listFollows: Boolean(next?.marked) }) ??
      chatFlag(s, prev === 'sign-off') ??
      headerOne ??
      commonFlag(body) ??
      outside;
    newItem(n, body, null, indent, unsure ?? undefined, s);
    return undefined;
  });

  return { items, skipped };
}
