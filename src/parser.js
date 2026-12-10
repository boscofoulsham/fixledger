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

import { createHash } from 'node:crypto';
import { detectTables, headerAt, rowOf, isContextQuestion, feedbackMetaLine, maskEmails } from './tables.js';
import { contentSigns, isHeadingShape, isNounPhrase, isOwnerAck, isTitleShape, wordsOf } from './shapes.js';

const ZERO_WIDTH = /[\u200B-\u200F\u2060\uFEFF]/g;
const ODD_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** @param {string} s */
export function clean(s) {
  return s.replace(ZERO_WIDTH, '').replace(ODD_SPACES, ' ').replace(/\s+/g, ' ').trim();
}

const BULLET = /^[-*+•‣◦▪●○–—·]\s+/;
const NUMBERED = /^(?:\(?\d{1,4}[.)]|\(?[A-Za-z][.)]|\(?[ivxIVX]{2,6}[.)]|\((?:[ivxIVX]{1,5})\)|\d{1,3}\s+[-–—:](?=\s)|#\d{1,3}[.):]?(?=\s+\p{Lu}))\s+/u;
// Only glyphs that are used as bullets are stripped from the front of an unbulleted line; any other emoji
// ("👍 button does nothing", "👎 should ask why") is part of the request and stays in the text.
const EMOJI_BULLET = /^(?:[🔹🔸🔷🔶🔺🔻▪▫◾◽◼◻⚫⚪🔴🟠🟡🟢🔵🟣🔘🔳📌📍👉➡▶►➤➜→•‣◦●○■□◆◇])(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])*\s+(?=\S)/u;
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
// "# Ferrytime build 9", "# Build 9 feedback", "# v2.3 round 4 notes": a one-hash title that names a build, never a section
const BUILD_TITLE = /\b(?:build|round|batch|pass|release|beta|version)\s*#?\d+|\bv\.?\s?\d+(?:\.\d+)*\b/i;
const TITLE_ROUND_SENTENCE = /^(?:round|build|batch)\s*#?\d+\s*[.:!]/i;
const NOTES_BELOW = /\b(?:notes?|list|feedback|things|bugs|batch|stuff|round|review|comments|issues|items|rest|ones)\s+(?:below|follows?|here)\s*[.:!]*$|\bin no particular order\s*[.:!]*$|^(?:yo|hey|hi|hello)\b[\s,!:-]*here(?:'?s| is| are)\b.*\b(?:batch|lot|list|set|round|feedback|notes)\b/i;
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
// "ok that's enough for tonight cheers all", "night all", "speak soon": a closing phrase at the end of a short line.
const CLOSER_TAIL = /(?:^|[\s,.!-])(?:cheers|thanks|thank you|thx|night|good ?night|laters|bye|ciao|speak soon|talk soon|catch you later|ttyl|have a good (?:one|night|weekend|evening))(?:\s+(?:all|everyone|guys|team|folks|mate|both|y'all|then|now))*\s*[!.]*$/i;
const SIGNOFF_DASH = /^(?:thanks|thank you|thx|cheers|ta|regards|best|many thanks|kind regards|speak soon)(?:\s+(?:so much|all|again))?\s*[–—-]+\s*[A-Za-z]{2,15}\s*[!.]*$/i;
// "<App> v0.9 - notes from testing", "Bramble – build 2 feedback", "Inkwell 0.5 - second pass"
const TITLE_BUILD2 = /^(?:[\p{L}\p{N}'&]+(?:\s+[\p{L}\p{N}'&]+){0,3}\s*)?(?:v\.?\s*\d[\w.]*\s*|\d+\.\d+(?:\.\d+)?\s*|(?:build|round|batch|pass|iteration|week|session)\s*#?\d+\s*|#\d+\s*)?\s*[–—-]\s*(?:(?:build|round|batch|pass|iteration)\s*#?\d+\b.*|(?:first|second|third|next|latest|another|one more)\s+(?:pass|round|batch|look|go)\b.*|(?:things to (?:fix|change|do|try)|fix(?:es)?(?: list)?|to-?do(?: list)?|wish ?list|(?:notes?|feedback|review|testing|bugs?)(?:\s+(?:from|on|for|after|round|build|v\d)\b.*|\s*\d*\s*)))$/iu;
// "first round of notes", "second batch of feedback on ..."
const ROUND_OF_NOTES = /^(?:(?:first|second|third|next|latest|another|my|here is my|round \d+)\s+)?(?:round|batch|pass|set|list)\s+of\s+(?:notes|feedback|bugs|thoughts|issues|things)\b/i;
const INTRO_TITLE2 = /^(?:build|round|v)?\s*\S*\s*(?:feedback|notes?|review|bugs?|issues|changes|list|testing)\b\s*[-–—:(]/i;
const CONFIRM =
  /\b(?:works?|working|loads?|fixed|resolved|sorted|good|fine|great|perfect|better)\s+(?:now|again)\b|\b(?:is|are|looks?|seems?)\s+(?:fine|good|great|perfect|fixed|working)\s+now\b|^(?:fixed|done|works)\b[\s!.:,-]*$|\b(?:is|are|has been|have been)\s+(?:now\s+)?(?:fixed|resolved|sorted)\b/i;
// Softer confirmations ("X is gone", "much better", "<X> is in the total now, nice") could also be a
// request, so they are flagged, not dropped.
const SOFT_CONFIRM = /\b(?:is|are|has been|have been)\s+(?:now\s+)?(?:gone|removed)\b|\bgone\s*[!.]*\s*(?:\p{Extended_Pictographic}|\uFE0F|\s)*$|\b(?:much|way|so much|lots|a lot) better\b/iu;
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
// Anything that makes a line a possible complaint or request. A line is a confirmation only when it has none of these
// (fail-closed: when in doubt the line is a flagged item, never a "confirmed working" note).
const PROBLEM =
  /\b(?:not|no|never|nothing|nobody|none|cannot|\w+n't|now|still|again|twice|thrice|wrong|broken|broke|bugs?|errors?|crash\w*|missing|fail\w*|stuck|slow|huge|tiny|too|only|but|worse|instead|blank|empty|duplicat\w*|doubl\w*|please|pls|should|needs?|want\w*|make|makes|add|fix|change|can|could|would|let|allow|stop\w*|remove|show|give|turn|revert|undo|restore|bring|get|gets|(?:a few|several|many|two|three|four|five|multiple|some)\s+times)\b|\d\s*x\b|\d+\s*times|\?|[£$€]\s?0(?![.,\d]*[1-9])/i;
/**
 * Does the line carry any problem signal (a negation, "now", "still", "again", "twice", a count with "x" or "times", a
 * question mark, a request verb, a trouble word)? @param {string} t @param {{allowNow?: boolean}} [o]
 */
export function problemSignal(t, o = {}) {
  const plain = t.replace(/[’‘]/g, "'");
  return PROBLEM.test(o.allowNow ? plain.replace(/\bnow\b/gi, ' ') : plain);
}
const VERBISH = /\b(?:works?|working|worked|fails?|failed|shows?|showing|opens?|loads?|loading|breaks?|broke|is|are|was|were|has|have|does|do|keeps?|goes|stops?|takes?|gets?|says?|looks?|sends?|saves?|forgets?|sorts?)\b/i;
// Verbs that make a short line a statement about the app ("<thing> <verb>"), beyond the request words.
const SHAPE_VERBS = /\b(?:cuts?|clips?|cl(?:i)?cks?|taps?|tapping|press(?:ing)?|scrolls?|scrolling|jumps?|flicker\w*|flashes|flash|overlaps?|overflow\w*|disappears?|vanish\w*|resets?|reloads?|refresh\w*|logs? out|signs? out|log(?:s|ged)? in|displays?|appears?|lags?|jank\w*|renders?|stays?|remains?|ignores?|duplicates?|repeats?|swaps?|sorts?|counts?|adds?|adding|moves?|moving|opens?|closes?|plays?|pauses?|starts?|ends?|updates?|syncs?|loads?|saves?|sends?|shows?|reads?|wraps?|truncat\w*|covers?|hides?|hidden|off-?screen|sideways|upside|backwards?|wrong|different|differs?|instead|rather|than|should|ought|supposed|expected|could|would|might|maybe|needs?|like|prefer|wish|hope|love to|nice to|better|worse|bigger|smaller|larger|longer|shorter|faster|slower|more|less|fewer|too|enough|doesn'?t|don'?t|isn'?t|aren'?t|won'?t|can'?t|couldn'?t|wasn'?t|didn'?t|cannot|accepts?|rounds?|overwr\w+|loses|lost|jumping|arrived|defaults?|fires?|asks?|puts?|always|every|twice|times|share|lock|copy|export|import|attach|add|use|link|404s?|fail\w*)\b/i;
const CHAT_LEAD = /^(?:ok(?:ay)?|sure|thanks?|thx|cheers|np|yep|yeah|yes|nope|no|will|i'?ll|i will|we'?ll|noted|great|lol|haha|hmm+|right|cool|good|nice|lovely|brilliant|perfect|sounds|got it|on it|ta|ty|hi|hey|hello|morning|evening|night|bye|see you|speak|talk|let me|looking|checking|thinking|going to|gonna|just|anyway|so|and|oh|will do|that'?s|this is|it'?s|i (?:think|guess|reckon|saw|tried|will|can|was)|we (?:will|can|are|were))\b/i;
/**
 * Does the line read as a request or a problem? It has a request word, a trouble word, a verb about the app, or an
 * imperative start. A name, a title, a reply or a bare noun phrase has none, so it is flagged, not trusted.
 * @param {string} t
 */
export function hasShape(t) {
  const plain = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ').trim();
  const words = plain.split(/\s+/).filter(Boolean).length;
  // "ok will look at it tonight", "np will do": a reply, unless it also names a request or a problem
  // ("And the trip summary shows speed in mph, sailors use knots": a link word in front of a full statement is still a statement)
  if (/^(?:and|so|just|oh|also|plus)\b/i.test(plain) && words >= 6 && (VERBISH.test(plain) || SHAPE_VERBS.test(plain))) return true;
  if (/\bno (?:way|option|button|setting|link|support|undo|back)\b|\bnowhere to\b|\bthere(?:'s| is| are) no\b/i.test(plain) && words >= 4) return true;
  if (CHAT_LEAD.test(plain) && !hasRequestSignal(plain)) return false;
  if (words >= 3 && (hasRequestSignal(plain) || VERBISH.test(plain) || SHAPE_VERBS.test(plain) || IMPERATIVE_START.test(plain))) return true;
  // a full sentence (four words or more) that does not open like a chat reply, a greeting or an aside
  if (words >= 4 && !CHAT_LEAD.test(plain)) return true;
  // two words: only an imperative or a request word ("add dark mode" has three; "dark mode" has none)
  return plain.split(/\s+/).filter(Boolean).length >= 2 && (hasRequestSignal(plain) || IMPERATIVE_START.test(plain)) && !/^[\p{Lu}][\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,2}$/u.test(plain);
}
// A chat line from the list owner that announces a build or asks the group for feedback.
const ANNOUNCEMENT = /\b(?:tell me|let me know|what you think|your thoughts|have a (?:go|look)|(?:build|version|v)\s*\d+[\w.]*\s+(?:is|are)\s+(?:up|out|ready|live|here))\b/i;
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
  // "X again" is a complaint ("pins in the sea again, even with cached tiles now"), unless it is "works again".
  if (/\bagain\b/i.test(t) && !/\b(?:works?|working|fixed|good|fine|great|perfect|sorted|loads?|loading|back)\s+again\b/i.test(t)) return false;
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

// A reply to someone else's comment ("Looking into it", "on it", "will do").
const CHAT_ACK = /^(?:looking into|on it|will do|noted|got it|agreed|sounds good|makes sense|checking|investigating|working on it|ack\b|seen\b)/i;
/** Takes trailing spaces and punctuation off, in linear time (a regex like /[\s,.]+$/ is quadratic on a long run). @param {string} s */
function trimTail(s) {
  let e = s.length;
  while (e > 0 && /[\s,;:.!-]/.test(s[e - 1])) e -= 1;
  return s.slice(0, e);
}
// ---- The one gate. Every way a line can leave the parser as something other than an item (a confirmation, a sign-off,
// a greeting, an introduction, a heading, a chat remark, the list owner's reply) goes through `gate()` first. If it says
// the line has a sign of a problem, the line stays an item (flagged), whatever else it looks like. `skip()` in
// parseFeedback is the only place a line is recorded as skipped, and it asks `skipClass()` which gate applies to the
// reason it was given; `SKIP_CLASSES` is what the architecture test enumerates.
// Words that make up a generic heading or introduction ("Still broken", "A few things to fix", "Round 5 notes").
const LABEL_WORDS = new Set(
  'still broken not working bugs bug issues issue problems problem new features feature requests request wishlist wish list changes change fixes fix fixed to do todo things thing i we found noticed need needs fixing improvements improvement other general misc miscellaneous ideas idea suggestions suggestion open outstanding remaining the my more and of for build round batch pass notes note feedback yet happening regressions regression from last this week today a few couple some here are is below following as promised again again: my list quick ones top first second third next latest another set review comments tweaks bits pieces rest stuff all hi hello hey dear morning afternoon evening there team everyone folks no particular order in on after before it on thanks thank you cheers'.split(' '),
);
const CONFIRM_START = /^(?:fixed|done|working|sorted|resolved|completed|works)\b/i;
const PARTIAL_HEAD = /\b(?:half|some|only|partly|partially|sometimes|mostly|barely|kind of|sort of|mainly|rarely|usually|occasionally|nothing|nobody|neither|hardly|almost|nearly|so far|apart from|aside from|except|besides)\b/i;
function labelRemainder(t) {
  return t
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w) && !LABEL_WORDS.has(w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')) && !/^(?:v?\d+(?:\.\d+)*|#\d+)[:.]?$/.test(w))
    .join(' ');
}
// Headings that only say where an item stands ("Still broken", "Not working", "Other"): they name no part of the app, so they are not tags.
const STATUS_HEADING_WORDS = new Set('still broken not working open outstanding remaining yet to do todo again regressions regression the my a few fixed problems problem issues issue known things other others left unfixed unresolved pending more'.split(' '));
/** A heading made only of status words ("Still broken:", "Other") is not a tag. @param {string} t */
function genericTitle(t) {
  const w = wordsOf(t);
  return w.length > 0 && w.every((x) => STATUS_HEADING_WORDS.has(x));
}
/** The text of a closing remark with the thanks and the greeting taken off. @param {string} t */
export function closerRest(t, loose = false) {
  let r = t.replace(GREETING_PREFIX, '').trim();
  r = r.replace(CLOSER_TAIL, '').trim();
  // leading closers and chat openers come off one after another: "That's all, thanks, the logo is blurry"
  for (let k = 0; k < 4; k++) {
    const before = r;
    r = r.replace(/^[\s,;:.!-]+/, '').replace(CLOSING, '').replace(THATS_ALL, '').replace(/^(?:thanks|thank you|thx|ta|cheers)\b(?:\s+(?:so much|all|again|a lot|for (?:the |your )?(?:update|feedback|help|that|this|everything|patience|time)))?(?=\s*(?:[,.!:;–—-]|$))/i, '').trim();
    // inside a line already read as a sign-off, "thanks" in front of the rest needs no punctuation ("That's all, thanks the logo is blurry")
    if (loose) r = r.replace(/^(?:thanks|thank you|thx|ta|cheers)\b\s*/i, '');
    if (r === before) break;
  }
  return trimTail(r);
}
// Closing vocabulary: a sign-off is made of these words and nothing else (its rest, once the thanks and the greeting are off).
const CLOSING_VOCAB = new Set(
  ("if you have any anything questions question unclear is are need needed want more info information details detail else i can help me know what think how it goes about that this thoughts and or of course at time whenever please pls let ok okay " +
    'ok okay that thats enough tonight today tomorrow evening weekend day now rest everything when its ready finished done your hard work great effort support patience feedback update quick fast prompt response reply replies fixes fixing testing helping so very really much a lot bit little the new build version app update progress overall far well done good keep up going super cool excellent impressive solid smooth').split(' '),
);
/** The rest of a sign-off: only closing words, or a name (one or two words that say nothing). @param {string} rest */
function closerShape(rest) {
  const w = wordsOf(rest);
  if (w.length === 0) return true;
  // "Speak soon, Dana": closing words and then a name
  const signed = rest.replace(/[\s,–—-]+\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*)?$/u, '');
  if (signed !== rest && signed.trim() && closerShape(signed)) return true;
  if (w.every((x) => CLOSER_WORDS.has(x) || CLOSER_WORDS.has(x.replace(/'/g, '')) || CLOSING_VOCAB.has(x.replace(/'/g, '')) || GREETING_WORDS.has(x))) return !/\d/.test(rest);
  // a signature: "Thanks, Sam", "Cheers - Priya R"
  return w.length <= 2 && !/\d/.test(rest) && contentSigns(rest) === null && /^[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*)?$/u.test(rest);
}
const GREETING_WORDS = new Set('hi hello hey hiya dear yo morning afternoon evening good there all team everyone folks night bye'.split(' '));
// Generic words are not content: "Still broken", "Not working", "Bugs". It is a sentence that says something about an app
// when a pronoun is followed by a verb ("It is not working").
const GENERIC_SENTENCE = /\b(?:it|this|that|they|everything|nothing)\s+(?:is|are|isn'?t|doesn'?t|does|don'?t|won'?t|can'?t|cannot|was|has|keeps?|stops?)\b/i;
/**
 * The gate. A line may stop being an item only when the WHOLE line matches a narrow positive shape for its class and nothing is
 * left over (src/shapes.js holds the shapes as data). A line that does not match stays an item, flagged.
 * @param {string} text the line (marker and chat prefix already taken off)
 * @param {'confirmation'|'closer'|'label'|'chat'|'owner'} cls what the line was about to be treated as
 * @returns {string|null} why the line must stay an item, or null when it may leave
 */
export function gate(text, cls) {
  const t = String(text).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  // a confirmation, a sign-off or a heading is short; a long line is something someone wrote to say something
  if (t.length > 300) return 'a long line (more than a short remark)';
  if (cls === 'confirmation') {
    if (PARTIAL_HEAD.test(t)) return 'a qualifier (only, mostly, so far, except ...)';
    if (problemSignal(t.replace(/\bno longer\b(?!\s+works?)/gi, ' '), { allowNow: true })) return 'a word that reads as a problem or a request';
    if (CONTRAST_CONFIRMED.test(t)) return 'a word of contrast or complaint';
    const cmp = contentSigns(t);
    if (cmp && /comparison|question/.test(cmp)) return `${cmp}`;
    return null;
  }
  if (cls === 'owner') return isOwnerAck(t) ? null : 'a line that is not just an acknowledgement';
  if (cls === 'closer') {
    const rest = closerRest(t, true);
    if (closerShape(rest)) return null;
    return 'words after the thanks or greeting that are not closing words';
  }
  if (cls === 'chat') {
    if (problemSignal(t, { allowNow: true })) return 'a word that reads as a problem or a request';
    const c = contentSigns(t);
    return c ? `something it says (${c})` : null;
  }
  // label: an introduction, a title, a heading, a chat remark. The whole line must be generic words (a title word, "still broken",
  // "a few things to fix"), a title ("<App> build 4 feedback"), or a short noun phrase. Anything else is content.
  let plain = t.replace(GREETING_PREFIX, '');
  // "here's my feedback from build 1 - thanks for the hard work!!": a title with a sign-off after it
  const tail = plain.match(/^(.*?\S)\s*[-–—,.!]+\s*((?:thanks|thank you|thx|cheers|ta)\b.*)$/i);
  if (tail && closerShape(closerRest(tail[2], true))) plain = tail[1];
  if (!plain) return null;
  if (labelRemainder(plain) === '' && !GENERIC_SENTENCE.test(plain)) return null;
  if (isHeadingShape(plain)) return null;
  // nothing but filler words ("hola! some from me")
  if (/\p{L}/u.test(plain) && !/[?]/.test(plain) && isFillerWords(plain.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').split(/\s+/).filter(Boolean))) return null;
  // an opener of chat and nothing that says something: "ok round 4. mostly the same stuff tbh"
  if (/^(?:ok(?:ay)?|so|right|alright|anyway|well|hmm+)\b/i.test(plain) && isNounPhrase(plain.replace(/^\w+[\s,.!:-]+/, ''), 12)) return null;
  return `words after the title or heading that say something (${contentSigns(plain.replace(/\b(?:build|round|batch|pass|beta|version|v)\s*\d[\w.]*/gi, ' ')) ?? 'more than a title'})`;
}
/** Does the line, as an item, look like a complaint or a request (so that nothing may suggest removing it)? @param {string} t */
export function complaintShape(t) {
  return problemSignal(t) || PARTIAL_HEAD.test(t) || (closerRest(t) !== trimTail(t.trim()) && gate(t, 'closer') !== null);
}
const STRUCTURAL_REASON = /^(?:form row with no free-text answer|feedback metadata line|quoted email content|email header|intro \(an email quote header\)|chat system line|reaction count|chat header|separator|timestamp|reaction or read receipt|link only|comment pane label|html tag line|attachment file name|table header row|status column heading|no text)/;
const EVIDENCE_REASON = /^(?:confirmation \(struck through\)|closed row of a table|tester remark)/;
/**
 * Which gate a skip reason must pass. null: the line is not judged by its words (a separator, a timestamp, a chat
 * header, a fixed system line) or the evidence is not its words (struck through, a closed row in a status column).
 * @param {string} reason
 */
export function skipClass(reason) {
  if (STRUCTURAL_REASON.test(reason) || EVIDENCE_REASON.test(reason)) return null;
  if (/^confirmation heading/.test(reason)) return 'confirmation';
  if (/^(?:confirm|praise)/.test(reason)) return 'confirmation';
  if (/sign-off|greeting|thanks|closing/.test(reason)) return 'closer';
  if (/list owner/.test(reason)) return 'owner';
  if (/chatter/.test(reason)) return 'chat';
  return 'label';
}
/** Every reason the parser can skip a line for, with the gate it passes. Enumerated by the architecture test. */
export const SKIP_CLASSES = ['confirmation', 'closer', 'label', 'chat', 'owner', null];

// Spoken or typed asides that are never requests.
const CHAT_PHRASES = [/^(?:oh\s+)?wait[, ]+(?:one|just|another)\s+(?:more|thing)(?:\s+thing)?$/i, /\b(?:can you hear me|is this (?:on|recording)|testing,? (?:one|1)[, ]+(?:two|2))\b/i];
/**
 * @param {string} line cleaned text
 * @param {boolean} afterSignoff
 * @returns {{reason: string, risky: boolean}|null} risky: it looks like chat but also says something
 *   that could be a request, so it must not be dropped
 */
// "New beta feedback - Kettlebook 1.2 (31)": the header of a TestFlight feedback mail
const TESTFLIGHT_TITLE = /^(?:new )?(?:beta )?feedback(?: received)?\s*[-–—:]\s*[\p{L}\p{N} ]{1,30}\s+v?\d+(?:\.\d+)+(?:\s*\(\d+\))?$/iu;
// A tester's status remark with nothing to act on: the whole line is one of these shapes ("Nothing went wrong", "Not tested yet",
// "No issues", "All good", "Works fine so far", "I really like the planner so far"). Anything else in the line keeps it an item.
const REMARK_LEAD = String.raw`(?:(?:honestly|so far|really|just|yeah|yep|ok|okay|well|overall|all in all)[ ,]+)*`;
const STATUS_REMARK = new RegExp(
  String.raw`^${REMARK_LEAD}(?:nothing(?: really)?(?: went wrong| went badly| wrong| to (?:report|add|say|flag)| so far| yet| else| at all)?|no (?:issues|problems|complaints|bugs|feedback|comments|crashes|errors|trouble)(?: so far| yet| found| to report| at all)?|not (?:tested|tried|used|got round to (?:it|testing)|had (?:a chance|time))(?: (?:it|this|the app))?(?: yet| so far)?|haven'?t (?:tested|tried|used|had (?:a chance|time)|got round to (?:it|testing))(?: (?:it|this))?(?: yet| so far)?|all (?:good|fine|ok|okay|working|well)(?: so far| here| for me)?|works? (?:fine|well|great|perfectly|ok|okay)(?: so far| for me| here)?|(?:everything|it) (?:works|is working|is fine|is good|seems fine|looks good|seems good)(?: fine| well)?(?: so far| for me)?|looks? (?:good|fine|great)(?: so far)?)[.!\s]*$`, 'i');
const PRAISE_REMARK = /^(?:i |we )?(?:really |absolutely |totally |do )?(?:like|love|enjoy|adore|appreciate)\b[^,;:!?]{0,70}$/i;
/** Is the whole line a status remark or short praise with nothing to act on? @param {string} t */
export function isStatusRemark(t) {
  if (t.length > 200) return false;
  const plain = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
  if (!plain || plain.split(' ').length > 12) return false;
  if (STATUS_REMARK.test(plain)) return true;
  return PRAISE_REMARK.test(plain.replace(/[.!]+$/, '')) && !problemSignal(plain, { allowNow: true }) && !hasRequestSignal(plain) && !/\b(?:would|to see|if)\b/i.test(plain);
}
/** A short noun phrase with no verb, number or punctuation: "Dark mode", "Widgets", "Pest alerts". @param {string} t */
export function isBareNoun(t) {
  const w = t.trim().split(/\s+/);
  return w.length >= 1 && w.length <= 4 && /^[\p{L}][\p{L}'’ /-]*$/u.test(t.trim()) && !problemSignal(t) && !CHAT_LEAD.test(t.trim()) && !isFillerWords(w.map((x) => x.toLowerCase())) && !/^(?:hi|hey|hello|thanks|cheers|ok|okay|yes|no|nope|yep|sure|maybe|nothing|none|same|ditto|this|that|it|them)\b/i.test(t.trim());
}
function classifyNoiseRaw(line, afterSignoff) {
  const t = line.trim();
  if (t.length > 200) return null; // long lines are never filler (and are not worth regex time)
  const words = t.split(/\s+/).length;
  if (isExactConfirmation(t)) return { reason: 'confirmation', risky: false };
  if (isStatusRemark(t)) return { reason: 'tester remark (nothing to act on)', risky: false };
  const plain = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/[!.,:;]+\s*$/g, '').trim();
  const plainWords = plain.split(/\s+/).filter(Boolean);
  const sig = hasRequestSignal(t);
  const loose = (reason, s = sig) => ({ reason, risky: s });
  if (words <= 14 && (THATS_ALL.test(plain) || THATS_ALL_TAIL.test(plain)) && !RESIDUAL.test(plain.replace(THATS_ALL, ''))) return { reason: 'sign-off', risky: false };
  if (words <= 14 && TITLE_BUILD2.test(plain)) return loose('intro');
  if (words <= 10 && TESTFLIGHT_TITLE.test(plain)) return loose('intro');
  if (words <= 12 && SIGNOFF_DASH.test(plain)) return { reason: 'sign-off', risky: false };
  if (words <= 12 && CLOSER_TAIL.test(plain)) return loose('sign-off', RESIDUAL.test(plain.replace(CLOSER_TAIL, '')) || sig || gate(plain, 'closer') !== null);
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
/** classifyNoiseRaw, then the gate: a line the rules would drop that has a sign of a problem is risky (kept, flagged). */
function classifyNoise(line, afterSignoff) {
  const r = classifyNoiseRaw(line, afterSignoff);
  if (!r || r.risky) return r;
  const cls = skipClass(r.reason);
  const why = cls ? gate(line.trim(), cls) : null;
  return why ? { reason: r.reason, risky: true } : r;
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
/** Why a line with thanks in it was kept: a problem or a request next to the thanks, or praise and other words that make more than a sign-off. @param {string} text */
function closerFlag(text) {
  return problemSignal(closerRest(text, true), { allowNow: true }) || contentSigns(closerRest(text, true)) !== null
    ? 'a request or a problem with thanks or cheers in it: a request?'
    : 'thanks or cheers with praise or a remark that is more than a sign-off: a request, or only a remark?';
}
export function chatFlag(line, afterSignoff = false) {
  const r = classifyNoise(line, afterSignoff);
  if (r?.risky && r.reason === 'sign-off' && closerRest(line.trim()) !== trimTail(line.trim()) && gate(line.trim(), 'closer') !== null) return closerFlag(line);
  return r?.risky ? `looks like ${r.reason === 'intro' ? 'an introduction or title' : r.reason === 'closing' ? 'a closing remark' : r.reason === 'confirmation' ? 'a confirmation' : 'chat'} but also mentions a problem or a request` : null;
}

// Chat exports. https://faq.chatapp.example/1180414079177245 describes the export as one line per message
// ("[date, time] Name: text" on iOS, "date, time - Name: text" on Android; format varies by locale), with
// system lines such as "<Media omitted>" and the end-to-end encryption notice. Slack pastes put "Name  9:58 AM"
// above each message. These shapes are recognised; anything else stays a plain line.
const QUOTE_PREFIX = /^\s*(?:>\s?)+/;
const WA_IOS = /^\[\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\]\s*/;
const WA_ANDROID = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\s+[-–]\s+/;
// WhatsApp group notices ("Theo Lindqvist created group ...", "added Aoife Byrne", "changed the subject from ...", "Your security code with X changed"):
// on a dated line with no "Name:" they are the app talking, never a tester.
const WA_NAME = "(?:you|[\\p{L}\\p{N}'’.+ -]{1,40})";
const WA_GROUP_SYSTEM = new RegExp(
  `^(?:${WA_NAME} created (?:group|this group)\\b[^:]{0,80}|${WA_NAME} created group ["“].{1,80}["”]|${WA_NAME} added ${WA_NAME}(?:, ${WA_NAME})*(?: and \\d+ others?| and ${WA_NAME})?|${WA_NAME} removed ${WA_NAME}|${WA_NAME} left|${WA_NAME} joined(?: using (?:this|a) group'?s? (?:invite )?link)?|${WA_NAME} changed the subject from ["“].{0,80}["”] to ["“].{0,80}["”]|${WA_NAME} changed (?:this group's|the group's) (?:icon|description|settings|name)|${WA_NAME} changed the group (?:description|icon|name|settings)|${WA_NAME} deleted (?:this group's icon|the group icon)|${WA_NAME} changed their phone number to .{1,30}|${WA_NAME} hat (?:die Gruppe .{1,80} erstellt|die Gruppe verlassen|.{1,60} (?:hinzugefügt|entfernt)|dich hinzugefügt)|${WA_NAME} (?:añadió a .{1,60}|creó el grupo .{1,80}|salió del grupo|eliminó a .{1,60}|te añadió)|${WA_NAME} (?:a ajouté .{1,60}|a créé le groupe .{1,80}|a quitté le groupe|vous a ajouté|a retiré .{1,60})|(?:your security code with ${WA_NAME} changed|${WA_NAME}'s security code changed)\\.?(?: tap to learn more\\.?)?|messages (?:and calls )?are end-to-end encrypted\\b.{0,120}|you(?:'re| are) now an admin|${WA_NAME} (?:is|was) now an admin)\\.?$`,
  'iu',
);
const WA_SENDER = /^([^:]{1,40}?):\s*(?=\S|$)/;
const SYSTEM_LINE =
  /^(?:<\s*(?:media|image|video|audio|sticker|gif|document|contact card|voice message)s? omitted\s*>|(?:image|video|audio|sticker|gif|document|media) omitted|you sent(?: an? (?:attachment|photo|sticker|gif|message|voice message))?|(?:[\p{L}'’. -]{1,30} )?(?:liked|loved|laughed at|disliked|emphasi[sz]ed|questioned) (?:a|an|the|your) (?:message|photo|reply)\b.*|[\p{L}'’. -]{1,40} reacted (?:with )?\S{1,12}(?: to (?:[“"].{0,80}[”"]|(?:your|a|the|this) (?:message|photo|reply|comment|post)))?|[\p{L}'’. -]{1,40} sent an? (?:attachment|photo|sticker|gif)\.?|active now|replying to @?\p{L}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,2}|liked by [\p{L}'’.@ ,-]{1,60}(?: and \d+ others?)?|(?:[\p{L}'’. -]{1,30} )?(?:liked|loved) a message|typing\.\.\.?|you unsent a message|[\p{L}'’. -]{1,40} unsent a message|<attached:[^>]*>|<this message was edited>|this message was deleted\.?|you deleted this message\.?|nachrichten und anrufe sind ende-zu-ende-verschlüsselt\b.*|diese nachricht wurde gelöscht\.?|du hast diese nachricht gelöscht\.?|(?:los )?mensajes y (?:las )?llamadas están cifrados de extremo a extremo\b.*|se eliminó este mensaje\.?|eliminaste este mensaje\.?|les messages et les appels sont chiffrés de bout en bout\b.*|ce message a été supprimé\.?|vous avez supprimé ce message\.?|messages and calls are end-to-end encrypted\b.*|missed (?:voice|video) call\b.*|\d+ repl(?:y|ies)|(?::[\w+'-]+:\s*\d*\s*)+|(?:\p{Extended_Pictographic}\uFE0F?\s*)+\d*|reply|reply all|edited|forwarded|begin conversation|\[(?:in reply to|reply to|replying to|forwarded from|forwarded message from|via)\s+[^\]]{1,60}\]|\[(?:(?:image|photo|picture|video|voice|message|note|audio|file|gif|sticker|document|attachment|contact|location|live|poll|screenshot|recording|call|media|emoji|reaction)\s*){1,3}\]|<(?:(?:image|photo|video|voice|audio|file|gif|sticker|document|attachment|contact|location)\s*){1,3}>|seen|delivered|show more|see more|(?:(?:\p{Extended_Pictographic}\uFE0F?|:[\w+'-]+:)\s*\d*\s*){2,}|(?:[\p{L}'’. -]{1,40} )?pinned (?:a|the) message(?: to this channel)?\.?(?: See all pinned (?:items|messages)\.?)?|[\p{L}'’. -]{1,40} (?:joined|left) the (?:server|channel|group|chat|conversation)\.?|[\p{L}'’. -]{1,40} started a (?:thread|call|huddle)(?: (?:in|lasting|with) [^:]{0,30})?\.?|[\p{L}'’. -]{1,40} changed the (?:group|channel) (?:name|photo|description|icon)(?: (?:to|from) .{0,60})?\.?)$/iu;
// Name, then an optional day ("Yesterday", "Mon", "9/12", "9 Dec") and the time: Slack, Teams.
const HEADER_DAY = '(?:(?:Today|Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*|\\d{1,2}[/.]\\d{1,2}(?:[/.]\\d{2,4})?|\\d{1,2}\\s+[A-Z][a-z]{2,8}),?\\s+';
const SLACK_HEADER = new RegExp(
  `^(\\p{Lu}[\\p{L}'’.-]*(?:\\s+\\p{Lu}[\\p{L}'’.-]*){1,2})(?:\\s+\\([\\p{L}/ ]{2,15}\\))?,?\\s+\\[?(?:${HEADER_DAY})?\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s?[AaPp][Mm])?\\]?$`,
  'u',
);
// A transcript segment starts with its time: "[00:00:09] text", "(0:12) text".
const TRANSCRIPT_TS = /^(?:\[\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]|\(\d{1,2}:\d{2}(?::\d{2})?\)|\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)\s+(?=\S)/;
const SLACK_HEADER_ONE = /^(\p{Lu}[\p{L}'’.-]*),?\s+\[?\d{1,2}:\d{2}(?::\d{2})?\s?[AaPp][Mm]\]?$/u;

// ---- Metadata lines (generic). Chat and tracker pastes carry lines that say who, when, what state or how people
// reacted. None of them is a request. Certain ones are skipped (and listed by `add`); doubtful ones are flagged.
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DAYWORD = 'mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|today|yesterday|tomorrow';
const TIME_RE = /\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s?(?:[ap]\.?m\.?)?/gi;
const DATE_RE = /\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}/g;
/**
 * A line that is only a date and/or time ("Dec 01, 2026  8:14:40 PM", "10:14 AM Dec 5", "Today at 09:15",
 * "04/12/2026 19:10").
 * @param {string} s
 */
export function isTimestampOnly(s) {
  if (s.length > 48) return false;
  let t = s.toLowerCase();
  let found = false;
  let month = false;
  let number = false;
  t = t.replace(TIME_RE, () => ((found = true), ' '));
  t = t.replace(DATE_RE, () => ((found = true), ' '));
  t = t.replace(new RegExp(`\\b(?:${MONTH})\\b\\.?`, 'g'), () => ((month = true), ' '));
  t = t.replace(new RegExp(`\\b(?:${DAYWORD})\\b`, 'g'), ' ');
  t = t.replace(/\b\d{1,4}(?:st|nd|rd|th)?\b/g, () => ((number = true), ' '));
  t = t.replace(/\b(?:at|on|of|utc|gmt|bst|cet|est|pst|z)\b|[+-]\d{2}:?\d{2}\b/g, ' ');
  t = t.replace(/[\s,.\-–—·|()[\]]+/g, '');
  return (found || (month && number)) && t === '';
}
const NAME_TOKEN = /^[\p{L}\p{N}_.'’-]+$/u;
/** "mira_k — Today at 09:15", "jonah.r — 04/12/2026 19:10": a handle or name, a dash, a time. @param {string} s */
export function isNameTime(s) {
  const bracket = s.match(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?\]?\s+(.{1,40})$/i);
  if (bracket) {
    const t = bracket[1].trim().split(/\s+/);
    return t.length <= 3 && t.every((x) => /^\p{Lu}[\p{L}'’.-]*$/u.test(x));
  }
  const m = s.match(/^(.{1,40}?)\s+[—–-]\s+(.{3,40})$/u);
  if (!m || !isTimestampOnly(m[2])) return false;
  const toks = stripQualifier(m[1]).split(/\s+/);
  return toks.length <= 4 && toks.every((x) => NAME_TOKEN.test(x));
}
/** "Priya (studio)", "Marcus [mod]": a display name with a role or note in brackets. @param {string} n */
function stripQualifier(n) {
  return n.replace(/\s*(?:\([^)]{1,30}\)|\[[^\]]{1,30}\])/g, '').trim();
}
/**
 * The sender named by a chat header line, or null: Slack and Teams ("Sam Okafor  09:16", "Sam Okafor  9:16 AM", "Sam, 9:58 AM",
 * "Tom Reid, 04/12/2026 14:10"), Discord ("Priya (studio) — 03/12/2026 10:40"), and "[08:49] Sam Okafor".
 * @param {string} s
 */
export function headerName(s) {
  const slack = s.match(SLACK_HEADER) ?? s.match(SLACK_HEADER_ONE);
  if (slack) return slack[1];
  if (!isNameTime(s)) return null;
  const bracket = s.match(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?\]?\s+(.{1,40})$/i);
  if (bracket) return bracket[1].trim();
  const m = s.match(/^(.{1,40}?)\s+[—–-]\s+(.{3,40})$/u);
  return m ? m[1].trim() : null;
}
const sameName = (header, owner) => {
  const o = String(owner).trim().toLowerCase();
  return header.toLowerCase() === o || stripQualifier(header).toLowerCase() === o;
};
const TAPBACK = /^(?:loved|liked|disliked|laughed at|emphasi[sz]ed|questioned|reacted to)\s+[“"„‘].*[”"’]$|^\S+\s+reacted with\s+\S{1,12}$|^(?:read|delivered|seen)(?:\s+by\s+\p{L}[\p{L}'’.-]*(?:\s+\p{L}[\p{L}'’.-]*){0,2}|\s+(?:at\s+)?(?:\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]m)?|today|yesterday)(?:\s+at\s+\d{1,2}:\d{2}(?:\s?[ap]m)?)?)?\.?$/iu;
const STATUS_WORD = /^(?:to ?do|in progress|in review|in testing|backlog|doing|blocked|on hold|icebox|reopened|re-opened|selected for development)$/i;
const URL_ONLY = /^<?(?:https?:\/\/|www\.)\S+>?$/i;
const PANE_LABEL = /^(?:last reply\b.{0,40}|view thread|reply in thread|view \d+ more repl\w+|also sent to (?:the )?channel|\d+ repl(?:y|ies)(?: last reply\b.{0,40})?|comments?|replies|resolve|resolved|re-?opened?|marked as (?:un)?resolved|assigned to\b.+|unassigned|add a comment|suggested edit|accept suggestion|reject suggestion|show \d+ more repl\w+|\d+ repl(?:y|ies))$/i;
const HTML_LINE = /^(?:<\/?(?:details|summary|br|hr|p|div|span|img|blockquote|pre|code)\b[^>]*>\s*)+(?:[^<]*<\/(?:summary|details|p|div|span|blockquote|pre|code)>\s*)*$/i;
const ATTACHMENT = /^[\w ().-]{1,60}\.(?:png|jpe?g|gif|heic|webp|pdf|mov|mp4|m4a|mp3|wav|zip|docx?|xlsx?|csv|txt)$/i;
const PRAISE_WORDS = /\b(?:like|love|enjoy|enjoyed|liked|best|good|great|favou?rite|happy|positive|well)\b/i;
const REQUEST_QUESTION = /\b(?:wrong|fix|change|improve|annoy\w*|problem|issue|bug|missing|add|want|wish|request|suggest|better|dislike|hate|frustrat\w*|confus\w*|trouble|should|would|feedback|anything else|else)\b/i;
const PRAISE_QUESTION = { test: (h) => PRAISE_WORDS.test(h) && !REQUEST_QUESTION.test(h) };

// TestFlight and crash-report mails: "Device: iPhone, iOS 18.1", "App Version: 1.2 (31)", "Battery: 64%". Only the whole shape
// "<known field>: <a short value with nothing in it that sounds like a problem>" counts.
const META_KEY = /^(?:device(?: model)?|os(?: version)?|ios(?: version)?|android(?: version)?|build(?: number)?|app version|app|version|locale|language|battery(?: level)?|connection|network|timestamp|tester(?: email| name)?|screen ?size|screen ?resolution|carrier|time ?zone|orientation|bundle id|platform|model|manufacturer|free (?:disk|storage|space)|memory|submitted|date)$/i;
/** @param {string} s */
function metaField(s) {
  const m = s.match(/^([A-Za-z][A-Za-z ]{1,24}):\s+(\S.{0,60})$/);
  if (!m || !META_KEY.test(m[1].trim())) return false;
  const v = m[2];
  return v.split(/\s+/).length <= 8 && !problemSignal(v.replace(/\bnow\b/gi, ' ')) && !/[?]/.test(v) && !/[.!]\s+\p{L}/u.test(v) && contentSigns(v, { numbersOk: true }) === null;
}

/** A line that is only a person's name ("Tom Hale", "Me"). @param {string} s */
function nameOnly(s) {
  const toks = s.split(/\s+/);
  return toks.length <= 3 && s.length <= 40 && toks.every((x) => /^\p{Lu}[\p{L}'’.-]*$/u.test(x));
}

/**
 * Classifies metadata lines for the whole paste.
 * @param {{s: string, quoted: boolean, system: boolean, header: boolean}[]} prepped
 * @returns {({skip?: string, flag?: string, status?: string, row?: {text: string, closed: string, fixed: boolean}}|null)[]}
 */
function classifyMeta(prepped, tables) {
  /** @type {ReturnType<typeof classifyMeta>} */
  const meta = prepped.map(() => null);
  const nb = prepped.map((p, i) => (p.s ? i : -1)).filter((i) => i >= 0);
  const prevOf = new Map(nb.map((i, k) => [i, nb[k - 1] ?? -1]));
  const nextOf = new Map(nb.map((i, k) => [i, nb[k + 1] ?? -1]));
  const ts = prepped.map((p) => Boolean(p.s) && !p.quoted && !p.system && isTimestampOnly(p.s));
  for (const i of nb) {
    const p = prepped[i];
    const s = p.s;
    if (p.quoted || p.system || p.header) continue;
    // a table (a form or tracker export, by the shape of its header and the values below it) is decided before any other line shape
    if (tables.headerLines.has(i)) {
      meta[i] = { skip: 'table header row (not a request)' };
      continue;
    }
    const tr = tables.rowLines.get(i);
    if (tr) {
      const row = rowOf(tr.T, tr.cells);
      if (!row.hasCands) {
        meta[i] = { skip: row.closed ? `closed row of a table (${row.closed}; it has no free-text answer)` : tr.T.loose ? 'csv row with no free-text answer (not a request)' : 'form row with no free-text answer (not a request)' };
        continue;
      }
      meta[i] = { row: { ...row, header: row.header } };
      continue;
    }
    // a stamped name above an unstamped line is a header; in a transcript every line is stamped, so none is
    if (p.stampedName && nextOf.get(i) >= 0 && !prepped[nextOf.get(i)].stamped && !prepped[nextOf.get(i)].quoted) meta[i] = { skip: 'chat header (name and time)' };
    else if (ts[i]) meta[i] = { skip: 'timestamp (not a request)' };
    else if (isNameTime(s)) meta[i] = { skip: 'chat header (name and time)' };
    else if (TAPBACK.test(s)) meta[i] = { skip: 'reaction or read receipt (not a request)' };
    else if (URL_ONLY.test(s)) meta[i] = { skip: 'link only (not a request)' };
    else if (PANE_LABEL.test(s)) meta[i] = { skip: 'comment pane label (not a request)' };
    else if (HTML_LINE.test(s)) meta[i] = { skip: 'html tag line (not a request)' };
    else if (ATTACHMENT.test(s)) meta[i] = { skip: 'attachment file name (not a request)' };
    else if (metaField(s)) meta[i] = { skip: 'feedback metadata line (device, build, locale ...; not a request)' };
    else if (feedbackMetaLine(s)) meta[i] = { skip: 'feedback metadata line (app version, device, tester, date; not a request)' };
    else if (STATUS_WORD.test(s)) meta[i] = { status: s };
  }
  // A tester's name above their email address, or beside the metadata of a feedback entry: the first is a name (skipped), the second is asked about
  for (const i of nb) {
    if (meta[i] || !nameOnly(prepped[i].s) || prepped[i].quoted) continue;
    const nx = nextOf.get(i);
    const pv = prevOf.get(i);
    const kindAt = (j) => (j >= 0 && meta[j]?.skip?.startsWith('feedback metadata line (app version') ? feedbackMetaLine(prepped[j].s) : null);
    if (nx >= 0 && feedbackMetaLine(prepped[nx].s) === 'email') meta[i] = { skip: 'feedback metadata line (app version, device, tester, date; not a request)' };
    else if (kindAt(nx) || kindAt(pv)) meta[i] = { flag: 'a name next to the metadata of a feedback entry (the tester?): a request?' };
  }
  // A person's name next to a time line: iMessage ("<time>" then "Tom Hale") and Glint Docs ("Ruth Adeyemi" then "<time>").
  const afterTs = nb.filter((i) => !meta[i] && nameOnly(prepped[i].s) && ts[prevOf.get(i) ?? -1]);
  const beforeTs = nb.filter((i) => !meta[i] && nameOnly(prepped[i].s) && ts[nextOf.get(i) ?? -1]);
  for (const [group, label] of [[afterTs, 'sender name'], [beforeTs, 'name']]) {
    for (const i of group) {
      if (group.length >= 2) meta[i] = { skip: `chat header (${label})` };
      else if (prepped[i].s.split(/\s+/).length >= 2) meta[i] = { flag: 'a name next to a time: a chat header, not a request?' };
    }
  }
  return meta;
}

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
  let sender = '';
  const wa = s.match(WA_IOS) ?? s.match(WA_ANDROID);
  let groupSystem = false;
  if (wa) {
    s = s.slice(wa[0].length);
    groupSystem = WA_GROUP_SYSTEM.test(s);
    let who = groupSystem ? null : s.match(WA_SENDER);
    // WhatsApp starts its own notices with an invisible U+200E. When the group's name is shown as the sender
    // ("[01/12/2026, 18:40:02] Plotshare testers: ‎Wren created group ..."), the notice is still the app talking.
    if (who) {
      const body = clean(s.slice(who[0].length));
      if (/^[^:]{1,40}:\s*\u200e/.test(r.trim().replace(WA_IOS, '').replace(WA_ANDROID, '')) && (WA_GROUP_SYSTEM.test(body) || SYSTEM_LINE.test(body))) {
        groupSystem = true;
        s = body;
        who = null;
      }
    }
    if (who && !SYSTEM_LINE.test(s)) {
      sender = who[0].replace(/:\s*$/, '').trim();
      s = s.slice(who[0].length);
    }
  }
  // Compact chat mode: "[21:14] mira_k: text" (a time in brackets, one handle, a colon). The handle goes with the time.
  const compact = s.match(/^\[\d{1,2}:\d{2}\]\s+([\p{L}\p{N}_.-]{2,32}):\s+(?=\S)/u);
  if (compact) {
    sender = compact[1];
    s = s.slice(compact[0].length);
  }
  const stamped = TRANSCRIPT_TS.test(s);
  // "[08:49] Sam Okafor" on a line of its own, above the message, is a chat header; the stamp stays out of the way either way
  const stampedName = stamped && isNameTime(s);
  s = s.replace(TRANSCRIPT_TS, '').replace(/\s+\(edited\)$/i, '').trim();
  // a mail form's own label ("Comment: Rest countdown beep ...") is not part of what the tester said
  s = s.replace(/^(?:comments?|feedback|message|description|what happened|tester comments?)\s*:\s+(?=\S)/i, '');
  const system = groupSystem || SYSTEM_LINE.test(s);
  const header = !wa && SLACK_HEADER.test(s);
  const headerOne = !wa && !header && SLACK_HEADER_ONE.test(s);
  return { raw: r, s, quoted, system, header, headerOne, sender, stamped, stampedName };
}

// A noun phrase followed by emoji of delight ("dark mode 😍😍", "price on the class list 👌") says "I like this", not "do this".
const STRONG_PRAISE = /[😍🙌👌🎉💯👏🥰🤩🥳😎🤗🙂😊😁💖]/gu;
const WEAK_PRAISE = /[👍✅✔❤♥🔥✨⭐🌟💪🙏]/gu;
const PRAISE_COMPLAINT = /\b(?:still|again|broken|bugs?|crash\w*|fail\w*|doesn'?t|don'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|please|pls|plz|should\w*|can you|could you|make|add|fix|wrong|slow|missing|nothing|errors?|stuck|too|but|however|except|need\w*|want\w*|would|could|wish|love to|let|allow|remove|stop|show|hide|change|support|enable|disable|instead|bigger|smaller|more|less)\b|[?]/i;
/** @param {string} text */
export function looksLikePraise(text) {
  const m = text.match(/^(.*?)((?:[\s\uFE0F\u200D]*(?:\p{Extended_Pictographic}|[✓✔☑✅]))+)\s*$/su);
  if (!m) return false;
  const body = m[1].trim();
  const run = m[2];
  const strong = (run.match(STRONG_PRAISE) ?? []).length;
  const weak = (run.match(WEAK_PRAISE) ?? []).length;
  if (strong === 0 && weak < 2) return false;
  const words = body.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length < 1 || words.length > 9 || !/\p{L}/u.test(body)) return false;
  const complaint = strong >= 2 ? PRAISE_COMPLAINT.source.replace(/\|/g, '|') : PRAISE_COMPLAINT.source;
  const re = new RegExp(complaint, 'i');
  const stripped = strong >= 2 ? body : body.replace(/\b(?:not|no|never)\b/gi, ' not ');
  return !re.test(stripped) && (strong >= 2 || !/\b(?:not|no|never|without)\b/i.test(body));
}

const FRAGMENT_START = /^(?:on|in|at|with|and|also|same|even|plus|or|me too|too|likewise|ditto|that too|this too)\b/i;
const POSITIVE = /\b(?:love[sd]?|loving|great|good|nice|lovely|useful|helpful|handy|superb|wonderful|cracking|neat|perfect|fine|happy|smooth|improved|improvement|brilliant|awesome|amazing|excellent|fantastic|better|finally|fixed|works?|working|easy|clean|beautiful|pretty|snappy|solid|enjoy\w*|thanks)\b|^(?:no complaints|no issues|no problems|n\/a|nope)\b/i;
/**
 * Flags that apply to a line whatever its shape: it is kept, and triage decides.
 * @param {string} text item text @param {{checked?: boolean|null}} [ctx]
 * @returns {string|undefined}
 */
function commonFlag(text, ctx = {}) {
  if (ctx.checked === true && !isExactConfirmation(text)) return 'ticked in the paste: done already, or still wanted?';
  if (looksLikePraise(text)) return 'looks like a confirmation (praise, no complaint in it): not a request?';
  if (POSITIVE.test(text) && !problemSignal(text, { allowNow: true })) {
    // "works now, except on iPad": the praise carries an exception, so it may be a report
    if (PARTIAL_HEAD.test(text) || /\b(?:but|though|although|however|yet|only|just|apart|aside|besides|except)\b/i.test(text)) return 'says it works, but with an exception or a contrast in it (except, apart from, only ...): a problem report?';
    return 'reads as praise or as something that works (no request in it): a request?';
  }
  const bareWords = text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const hasEmoji = /\p{Extended_Pictographic}/u.test(text);
  const quiet = !hasRequestSignal(text) && !/[?]/.test(text);
  const noDigits = !/\d/.test(text);
  // A short remark with an emoji and nothing that asks for anything ("😂 it's fate", "cloudvault toggle stays on 👍").
  if (hasEmoji && bareWords.length >= 1 && bareWords.length <= 7 && quiet && !/[✓✔☑✅]\uFE0F?\s*$/u.test(text)) return 'a short remark with an emoji: a reaction, or a request?';
  // A label rather than a sentence: mostly capitals, or a short phrase with a bracketed note ("STUDIO iPAD (front desk mode)").
  if (bareWords.length >= 1 && bareWords.length <= 6 && quiet && noDigits && !/[.!;]$/.test(text)) {
    const letters = text.replace(/[^\p{L}]/gu, '');
    const upper = text.replace(/[^\p{Lu}]/gu, '').length;
    if (letters !== letters.toUpperCase() && (letters.length >= 6 && upper / letters.length >= 0.5 && /\p{Lu}{3,}/u.test(text) || (/\([^)]{2,30}\)\s*$/.test(text) && bareWords.length <= 5 && /^\p{Lu}/u.test(text)))) return 'looks like a label or a heading: a request?';
  }
  // "The logo is blurry on retina, thanks": a complaint that ends with thanks is a request, never a confirmation
  if (closerRest(text) !== trimTail(text) && gate(text, 'closer') !== null) return closerFlag(text);
  if (looksLikeConfirmation(text) && problemSignal(text, { allowNow: true })) return 'says "now" or "gone" but also has a sign of a problem (twice, huge, wrong, a count, a negation): a new report, or a confirmation?';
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
  if (words >= 6 && words <= 40 && TESTING_CHAT.test(body) && !problemSignal(body, { allowNow: true })) return 'chat about testing the app';
  const dash = s.match(/^([\p{L}\p{N}'&#. ]{1,30}?)\s[–—-]\s+(.+)$/u);
  if (dash && VERSIONISH.test(dash[1]) && words <= 20) return 'a title with a version or build number';
  if (ctx.last && words <= 4 && /^\p{Lu}[\p{L}'’-]*$/u.test(s.split(/\s+/).at(-1) ?? '') && !RESIDUAL.test(s)) return 'ends like a name (a sign-off?)';
  // (a greeting in front of a sentence that asks for something or reports something: the greeting is politeness, the rest is the request)
  if (/^(?:hey+a?|hiya|hello|hi|yo|dear|good (?:morning|afternoon|evening))\b/i.test(s) && words >= 4 && !(ctx.greeting && body !== s && words >= 5 && (hasRequestSignal(body) || problemSignal(body)))) return 'starts like a greeting';
  if (s.endsWith(':') && ((words >= 5 && ctx.listFollows) || words >= 7)) return 'a sentence ending in a colon before a list (an introduction?)';
  if ((THATS_ALL.test(s) || SIGNOFF_DASH.test(s)) && words <= 20) return 'a closing remark with more in it';
  if (words <= 6 && CHAT_ACK.test(body)) return 'an acknowledgement or a reply (not a request?)';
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
 * Heading without markdown, or null. Only some forms are headings outright (`explicit`): an ALL-CAPS label above a
 * list and an emoji section title. A short plain line above a list is `explicit: false`: it may be the request itself
 * ("Sound recordings"), so the caller keeps it as an item and flags it. `next` describes the next non-blank line.
 * @param {string} s cleaned line
 * @param {number} indent
 * @param {{marked: boolean, indent: number, glyph: string}|null} next
 * @returns {{title: string, explicit: boolean}|null}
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
    return listFollows && words <= 6 && (nounsOnly || (!CAPS_PROBLEM.test(title) && !hasRequestSignal(title))) ? { title, explicit: true } : null;
  }
  if (emoji) {
    const g = [...emoji.trim()][0];
    const sectionNoun = /^(?:(?:bugs?|issues?|errors?|problems?|crashes|fixes|new|todo|requests?|ideas?|improvements?|notes?|feedback|misc|other|later|polish|wishlist)\s*)+$/i.test(title);
    if (words <= 2 && listFollows && next?.glyph !== g && /^\p{Lu}/u.test(title) && !/['’]/.test(title) && (sectionNoun || (!hasRequestSignal(title) && !VERBISH.test(title)))) return { title, explicit: true };
    return null;
  }
  // A heading names a thing; a line with a request word or a verb in it is a request that happens to precede a list.
  const lowerLong = /^\p{Ll}/u.test(title) && words >= 3;
  const tickEnd = /[✓✔☑✅]\uFE0F?\s*$/u.test(s) || TRAILING_EMOJI.test(s);
  if (words <= 4 && listFollows && !lowerLong && !tickEnd && !noiseReason(title) && !isFillerHeading(title) && !hasRequestSignal(title) && !VERBISH.test(title)) return { title, explicit: false };
  return null;
}

/**
 * Is this marked line short enough, and free of request or trouble words, to be a section label ("Orders page",
 * "Login") rather than a request? Sub-items alone do not make it one: see `parseFeedback`.
 * @param {string} text
 */
function looksLikeLabel(text) {
  const t = text.replace(/:\s*$/, '');
  const words = t.split(/\s+/).length;
  if (words > 4 || t.length > 40 || /[.!?,;()"“”]/.test(t) || !/\p{L}/u.test(t)) return false;
  if (hasRequestSignal(t) || looksLikeConfirmation(t) || isExactConfirmation(t)) return false;
  return !noiseReason(t);
}

// A sub-bullet that continues its parent ("from the phone mic", "with a waveform preview", "should be ~1 MB") is detail.
const DETAIL_START =
  /^(?:from|with|for|in|on|at|by|to|via|using|without|if|when|only|also|and|or|but|maybe|ideally|optional(?:ly)?|e\.g\.?|i\.e\.?|like|such as|especially|~|should(?:n'?t)? be|needs? to be|must be|at least|up to|about|still|even|though|so that|because|since|where|which|that|not|just|preferably|plus|then|after|before|while|during|including|except)\b/i;
/**
 * Does a sub-item read as a request of its own (a full sentence), or as detail of its parent? Enumerated
 * sub-items (a., b.) only need three words that do not continue the parent; bullets must also carry a verb or a
 * request cue.
 * @param {string} text @param {boolean} enumerated
 */
function kidIsRequest(text, enumerated) {
  const t = clean(text);
  if (t.split(/\s+/).length < 3 || DETAIL_START.test(t)) return false;
  return enumerated || hasRequestSignal(t) || IMPERATIVE_START.test(t) || VERBISH.test(t);
}

/**
 * The sub-items directly under line `idx`.
 * @param {string[]} lines @param {number} idx @param {number} indent
 * @returns {{count: number, enumerated: boolean, kids: {text: string, enumerated: boolean}[]}}
 */
function childInfo(lines, idx, indent) {
  let childIndent = -1;
  const kids = [];
  for (let j = idx + 1; j < lines.length; j++) {
    const p = prepLine(lines[j]);
    if (!p.s) continue;
    const ind = indentOf(p.raw);
    if (ind <= indent) break;
    if (p.quoted) break;
    const { rest, marked } = stripMarker(p.s);
    if (childIndent < 0) childIndent = ind;
    if (ind !== childIndent || !marked) continue;
    kids.push({ text: clean(rest), enumerated: NUMBERED.test(p.s) });
  }
  return { count: kids.length, enumerated: kids.length > 0 && kids.every((k) => k.enumerated), kids };
}

/**
 * The marked lines directly under line `idx` (no blank line, no plain line between), as item texts.
 * @param {string[]} lines @param {number} idx
 */
function listBelow(lines, idx) {
  const out = [];
  for (let j = idx + 1; j < lines.length; j++) {
    const p = prepLine(lines[j]);
    if (!p.s) break;
    const { rest, marked } = stripMarker(p.s);
    if (!marked || p.quoted) break;
    out.push(clean(rest));
  }
  return out;
}

// Completion words: a heading made of these ("Fixed:", "Done", "Working now", "Fixed, thanks") says that the lines
// below it work now. Those lines are confirmations, never requests.
const CONFIRM_HEADING =
  /^(?:(?:all|these|those|the following|they|it)\s+)?(?:(?:is|are|now|all)\s+)*(?:done|fixed|resolved|closed|shipped|sorted|completed?|released|verified|confirmed(?: working)?|working|works|(?:good|fine|ok|okay|all good)(?= now)|fixed already|done already)(?:\s+(?:now|already|too|properly|fine))?$/;
/** Trailing colons, full stops, exclamation marks and spaces off the end, in linear time (a regex with `+\s*$` backtracks). @param {string} x */
function stripTailPunct(x) {
  let e = x.length;
  while (e > 0 && /[\s:：.!]/u.test(x[e - 1])) e -= 1;
  return x.slice(0, e);
}
/**
 * The title if the whole line is a completion heading, else null. @param {string} s
 */
export function confirmHeadingTitle(s) {
  let t = s
    .toLowerCase()
    .replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu, ' ')
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_~`]/g, '')
    .replace(/[:.!,;–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/(?:\s+(?:thanks|thank you|thx|cheers|ta|ty|nice|great|brilliant|perfect|guys|team|all))+$/, '').trim();
  if (t && CONFIRM_HEADING.test(t)) return t;
  // positive phrases and "Fixed in 1.4" shapes (defined below; the checks run at call time)
  const bare = stripTailPunct(s.replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu, ' ')).replace(/[*_~`]/g, '').replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ').trim();
  // (these wider shapes open a block only with a colon: "Fixed for me:"; without one the line is an ordinary line)
  return t && /[:：]\s*$/u.test(s.slice(-40)) && (CONFIRM_PHRASE.test(bare) || (CONFIRM_BLOCK_HEADING.test(bare) && !/\(/.test(bare))) ? t : null;
}
// A heading opens a confirmation block only when the WHOLE heading is one of a few positive shapes: a completion word, optionally
// "in 1.3" / "in build 14", optionally "(checked on my phone)" / "(tested on iOS)". A heading that also carries a negation, a
// contrast, a qualifier or a status word is a problem heading ("Fixed in 1.3 but still happening:"): the lines under it are
// ordinary items or repeats, never confirmations.
const CONFIRM_BLOCK_HEADING =
  /^(?:fixed|done|sorted|resolved|completed?|working|works)(?: in (?:build |version |v\.? ?|release |beta )?\d+(?:[.-]\d+)*(?: ?\(\d+\))?)?(?: \((?:checked|tested|verified|confirmed)(?: on ([\p{L}\p{N} .+/-]{1,30}))?\))?$/iu;
// Positive headings that say the same thing in other words ("Fixed for me:", "Confirmed fixed:", "These work now:", "All good now:").
// They carry no negation, contrast or problem word; anything else after the words ("Fixed for me, not Kit") is not in this list.
const CONFIRM_PHRASE =
  /^(?:fixed|done|sorted|resolved|completed?|working|works|confirmed fixed|confirmed working|confirmed|verified|all (?:good|fixed|sorted|done|working|resolved)|these (?:now )?(?:work|are fixed|are working|are sorted)|those (?:now )?(?:work|are fixed|are working)|they (?:now )?work|everything (?:now )?(?:works|is fixed|is working))(?: now)?(?: for me| on my end| on my side| at my end| here)?(?:,? (?:thanks|thank you|thx|cheers))?$/i;
const HEADING_CONTRAST = /\b(?:but|still|not|no|nope|never|except|apart|aside|besides|only|half|partly|partially|mostly|sometimes|though|although|yet|however|again|broken|happening|crash\w*|fail\w*|wrong|for me|me too|sort of|kind of|apparently|supposedly|allegedly|claimed?|says?|said|notes?)\b|n't|[?]/i;
/** @param {string} text a heading without its marker */
export function isConfirmBlockHeading(text) {
  if (text.length > 300) return false;
  let t = text
    .replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu, ' ')
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_~`]/g, '');
  t = stripTailPunct(t)
    .replace(/\s+/g, ' ')
    .trim();
  if (CONFIRM_PHRASE.test(t)) return true;
  const m = t.match(CONFIRM_BLOCK_HEADING);
  if (!m) return false;
  return !(m[1] && HEADING_CONTRAST.test(m[1]));
}
// Inside a confirmation section a line that argues ("but", "still", "again", a question mark) is kept and flagged.
const CONTRAST_CONFIRMED = /\b(?:but|still|again|however|except|though|although|yet|please|pls|should|broken|doesn'?t|isn'?t|won'?t|can'?t|cannot|not working|no longer works?)\b|[?]/i;
const STRIKE = /^~~(?!~)\s*([^~]+?)\s*~~(?!~)[\s.!]*$/;
// "FER-14 Seat map still blank": an issue key in front of the text is not part of the request.
const ISSUE_KEY = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}[:\s]+(?=\S+\s+\S)/;

/**
 * @typedef {{text: string, detail: string[], tags: string[], checked: boolean|null, line: number, unsure?: string, original?: string, confirmUnder?: string, raw?: string, gated?: boolean}} ParsedItem
 * @typedef {{line: number, text: string, raw: string, reason: string, confirmed?: boolean, closed?: boolean, subject?: string}} SkippedLine
 * @param {string} input
 * @param {string} input @param {{owner?: string}} [opts]
 * @returns {{items: ParsedItem[], skipped: SkippedLine[], headings: {line: number, text: string}[], lineCount: number}}
 */
/** What a skip reason says the line was, for the flag on a line the gate kept. @param {string} reason */
function reasonNoun(reason) {
  if (/^confirm|^praise/.test(reason)) return 'a confirmation';
  if (/sign-off|thanks/.test(reason)) return 'a sign-off';
  if (/greeting/.test(reason)) return 'a greeting';
  if (/intro|title|heading/.test(reason)) return 'an introduction or heading';
  if (/list owner/.test(reason)) return "the list owner's reply";
  return 'chat';
}
/**
 * Does the line look like ANY chat header or timestamp, whether the parser recognises the format or not: a short name,
 * handle or initials with a time ("Aoife  09:15", "aoife_b  9:15 AM", "AB  09:15"), a date and time, or a bare name?
 * Used only to decide when a sender attribution stops; it never skips a line. @param {string} s
 */
export function looksLikeHeader(s) {
  const t = s.trim();
  if (!t || t.length > 60 || /[.!?]$/.test(t)) return false;
  if (isTimestampOnly(t)) return true;
  const tok = t.split(/\s+/);
  const nameTok = /^[@\p{L}][\p{L}\p{N}_.'’@-]*$/u;
  const stripped = t.replace(/\[?\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\]?/g, ' ').replace(/\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/g, ' ').replace(/\b(?:today|yesterday|at)\b/gi, ' ').replace(/[,—–|·[\]()-]+/g, ' ').trim();
  const rest = stripped ? stripped.split(/\s+/) : [];
  const hasTime = stripped.length < t.length - 0 && /\d{1,2}:\d{2}|\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}/.test(t);
  if (hasTime) return rest.length <= 4 && rest.every((x) => nameTok.test(x));
  // a bare name: one to three words that start with a capital, or one handle
  if (tok.length <= 3 && tok.every((x) => /^\p{Lu}[\p{L}'’.-]*$/u.test(x))) return true;
  return tok.length === 1 && /^@?[\p{L}][\p{L}\p{N}]*[._@-][\p{L}\p{N}._-]+$/u.test(t);
}
// the flags that mean the gate (or a confirmation heading) kept a line because it says something
const GATED_FLAG = /^quoted in an email|^says it works, but|but also mentions a problem|more than a sign-off|problem or a request|reads like a problem|sign of a problem|^looks like .+ but has |^from the list owner|reads as content|request or a problem with thanks|^under ".*" — confirmation or still a problem/;

// A line that ends a confirmation block: a heading or a status word, whatever the heading says, or someone else speaking.
const BLOCK_END_WORD = /^(?:not|no|nope|never|still|again|outstanding|open|remaining|remains|problems?|issues?|bugs?|broken|todo|to-do|to do|new|other|others|pending|unfixed|unresolved|wip|blocked|failing|failed|can'?t|cannot|won'?t|doesn'?t|don'?t|isn'?t|wasn'?t|but|however|though|also|plus|next|later|regressions?|questions?|ideas?|requests?|wishlist|suggestions?)\b|^(?:[❌✗✘⚠❗🐛🔴⛔🚫❓⏳🚧]|\p{Extended_Pictographic}(?=.*\b(?:not|no|still|broken|fail)))/iu;
/** @param {string} s @param {any} P @param {{sender: string, content: number, plain: boolean}} confirm @param {any} M */
function endsConfirmation(s, P, confirm, M) {
  if (P.header || P.headerOne || P.stampedName || /^(?:chat header|timestamp)/.test(M?.skip ?? '')) return true;
  if (P.sender && P.sender !== confirm.sender) return true;
  const { rest, marked } = stripMarker(s);
  const t = clean(rest);
  if (/^#/.test(s) || MD_HEADING.test(s) || BOLD_HEADING.test(s)) return true;
  if (BLOCK_END_WORD.test(t)) return true;
  // a short line that ends in a colon is a heading (a list item that ends in a colon introduces sub-items: still a list)
  if (/[:：]\s*$/.test(t) && t.split(/\s+/).length <= 8 && !marked) return true;
  if (/[:：]\s*$/.test(t) && t.split(/\s+/).length <= 4) return true;
  // an unmarked line of heading shape after a bulleted list
  if (!marked && confirm.content > 0 && !confirm.plain && isHeadingShape(t)) return true;
  return false;
}
/** "fixed", "works", "done", "✅": a reply with no subject, so nothing is left over. @param {string} t */
function isBareReply(t) {
  const w = t.replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✔☑✅])/gu, ' ').replace(/[\s.!,;:]+/g, ' ').trim().toLowerCase();
  return /^(?:(?:it |all |that |this )?(?:is |are |now )*(?:fixed|works?|working|done|sorted|resolved|ok|okay|good|fine)(?: now| too| already)?|thanks|thank you)$/.test(w) || w === '';
}
export function parseFeedback(input, opts = {}) {
  const lines = String(input).replace(/^\uFEFF/, '').split(/\r\n|\r|\n|\u2028|\u2029/);
  // A table is read only when the person said it is one (a .csv or .tsv file, --csv) or the paste is tab-separated with the same
  // number of columns on consecutive lines. Anything else that merely looks like CSV is read line by line, with a hint.
  const bareDefault = Boolean(opts.bare);
  const tableMode = opts.csv === true ? 'csv' : lines.some((l, i) => (l.match(/\t/g) ?? []).length >= 2 && headerAt(lines, i, 'tsv')) ? 'tsv' : 'none';
  const csvHint = tableMode === 'none' && lines.some((l, i) => l.includes(',') && headerAt(lines, i, 'csv'));
  // A CSV cell in double quotes may run over several lines: the row is one line (kept on its first line; the lines that
  // continue it are blank). Only after a table header, and only when the quotes close within 12 lines.
  {
    let inTable = false;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      if (tableMode !== 'none' && headerAt(lines, i, tableMode)) {
        inTable = true;
        continue;
      }
      if (!inTable) continue;
      const quotes = (l) => (l.match(/"/g) ?? []).length;
      if (quotes(lines[i]) % 2 === 1) {
        let j = i + 1;
        let q = quotes(lines[i]);
        while (j < lines.length && j - i <= 12 && q % 2 === 1) {
          q += quotes(lines[j]);
          j += 1;
        }
        if (q % 2 === 0 && j > i + 1) {
          lines[i] = [lines[i], ...lines.slice(i + 1, j)].map((x) => x.trim()).join(' ⏎ ');
          for (let k = i + 1; k < j; k++) lines[k] = '';
          i = j - 1;
        }
      }
    }
  }
  /** @type {ParsedItem[]} */
  const items = [];
  /** @type {SkippedLine[]} */
  const skipped = [];
  // `blank`: the heading's scope ends at the first blank line after content (a plain "X:" line), or at the next heading.
  /** @type {{level: number, slug: string, blank: boolean}[]} */
  let headings = [];
  // Section labels ("1. Orders page" with "a. ..." under it): they tag only the items nested under them.
  /** @type {{indent: number, slug: string, flagKids?: string}[]} */
  let sections = [];
  // A confirmation section ("Fixed:", "Done"): its lines are confirmations until the next heading or blank line.
  /** @type {{title: string, blank: boolean, weak: boolean, sender: string, content: number, plain: boolean}|null} */
  let confirm = null;
  let contentSince = false;
  let sawStatusHeading = false;
  // lines directly below a "label:" that read as its detail are added to it, whatever their indent
  let siblingDetail = false;
  /** @type {ParsedItem|null} */
  let current = null;
  /** @type {{kind: 'item'|'detail'}|null} */
  let last = null;
  let rootIndent = -1;
  /** @type {number[]} */
  let indentStack = [];
  let blankBefore = false;
  let prevReason = null;
  let headerSender = '';
  let lastWasHeader = false;
  let lastLine = -1;
  let firstMarked = -1;
  let lastMarked = -1;
  let markedCount = 0;
  let firstLine = -1;
  let nonBlank = 0;
  const prepped = lines.map(prepLine);
  const tables = detectTables(lines, tableMode);
  const meta = classifyMeta(prepped, tables);
  prepped.forEach((p, i) => {
    if (meta[i]?.row) p.s = meta[i].row.text;
  });
  // Quoted email content: everything after an "On ... wrote:" line or a mid-paste Outlook header block ("From: ... Sent: ...") is an
  // earlier message; ">" lines are quoted whenever the paste is an email (or the quote is nested or runs on). All of it is kept in the trace.
  const EMAIL_FIELD = /^(from|sent|to|cc|bcc|date|subject|reply-to):\s*\S/i;
  /** @type {boolean[]} */
  const emailHeader = lines.map(() => false);
  let quoteStart = -1;
  let seenContent = false;
  for (let i = 0; i < lines.length; i++) {
    const t = prepped[i].s;
    if (!t) continue;
    if (prepped[i].quoted) {
      seenContent = true;
      continue;
    }
    if (/^On .{6,120}\bwrote:?$/.test(t) || /^-{2,}\s*original message\s*-{2,}$/i.test(t)) {
      if (quoteStart < 0) quoteStart = i + 1;
      continue;
    }
    // A Gmail forward ("---------- Forwarded message ---------", then From/Date/Subject/To): the fields are mail headers; what follows is new content
    if (/^-{2,}\s*forwarded message\s*-{2,}$/i.test(t)) {
      let j = i + 1;
      while (j < lines.length && prepped[j].s && EMAIL_FIELD.test(prepped[j].s)) {
        emailHeader[j] = true;
        j += 1;
      }
      i = j - 1;
      continue;
    }
    if (/^from$/i.test((t.match(EMAIL_FIELD) ?? [])[1] ?? '')) {
      // a block of header fields: From plus at least one other on the lines right below
      let j = i;
      let count = 0;
      const block = [];
      while (j < lines.length && prepped[j].s && EMAIL_FIELD.test(prepped[j].s)) {
        block.push(j);
        count += 1;
        j += 1;
      }
      if (count >= 2) {
        for (const b of block) emailHeader[b] = true;
        if (seenContent && quoteStart < 0) quoteStart = j;
        i = j - 1;
        continue;
      }
    }
    if (!EMAIL_FIELD.test(t)) seenContent = true;
  }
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

  /** @param {number} n @param {string} text @param {string} reason @param {string} [subject] a confirmation: what it confirms @param {boolean} [closed] a row the tracker marks closed */
  const skip = (n, text, reason, subject, closed = false) => {
    // The one gate: a line with a sign of a problem is never recorded as skipped; it becomes a flagged item.
    const cls = skipClass(reason);
    const why = cls ? gate(clean(stripMarker(subject ?? text).rest), cls) : null;
    if (why) {
      const { rest, checked } = stripMarker(text);
      prevReason = null;
      newItem(n, clean(rest), checked, indentOf(lines[n - 1] ?? ''), cls === 'owner' ? 'from the list owner — request?' : `looks like ${reasonNoun(reason)} but has ${why}: a request?`, text, true);
      return undefined;
    }
    skipped.push({ line: n, text, raw: (lines[n - 1] ?? text).trim(), reason, ...(subject ? { confirmed: true, subject } : {}), ...(closed ? { closed: true, ...(typeof closed === 'string' ? { closedValue: closed } : {}) } : {}) });
    prevReason = reason;
    contentSince = true;
  };
  const endChat = () => {
    while (headings.length > 0 && headings[headings.length - 1].blank) headings.pop();
    confirm = null;
  };
  /** @type {{line: number, text: string}[]} */
  const headingLines = [];
  let curN = 0;
  let curSender = '';
  /** the table row being processed (a form or tracker export), if any */
  let rowNow = null;
  let rowLine = -1;
  let bareOk = false;
  let answerOk = false;
  const bareFirst = bareDefault;
  let inQuoteZone = false;
  let quoteEnded = false;
  const pushHeading = (level, title, blank, noTag = false, plainEnds = false) => {
    headingLines.push({ line: curN, text: (lines[curN - 1] ?? title).trim() });
    const slug = slugTag(title);
    headings = headings.filter((h) => h.level < level);
    sections = [];
    // a heading that opens with a completion word is about status, not about a place in the product
    if (slug && !noTag && !/^(?:fixed|done|sorted|resolved|completed?)\b/i.test(title)) headings.push({ level, slug, blank, plainEnds });
    current = null;
    last = null;
    rootIndent = -1;
    indentStack = [];
    confirm = null;
    contentSince = false;
    siblingDetail = false;
  };
  const tagsNow = () => [...headings.map((h) => h.slug), ...sections.map((x) => x.slug)];
  const newItem = (n, text, checked, indent, unsure, original, gated = false) => {
    // Fail-closed: a line that does not clearly read as a request or a problem is a question for a person, never a plain item.
    // (the title of a card or an issue in a tracker export is a request by position: a noun phrase there is not a doubt)
    // (a bare noun phrase is a request when it stands where requests are: a bullet of a list, an answer in a form column)
    if (!unsure && !hasShape(text) && !(rowNow?.titleCell && n === rowLine + 1 && text === rowNow.text) && !(bareOk && isBareNoun(text)) && !(answerOk && text.split(/\s+/).length <= 6)) unsure = 'no clear request or problem in it (a name, a title, a reply, a remark?): a request?';
    // "on wifi too", "same on Android": a fragment that only makes sense next to the line above
    if (!unsure && FRAGMENT_START.test(text) && text.split(/\s+/).length <= 5) unsure = 'a short follow-up fragment (detail of the line above, or a request?)';
    // `gated`: the gate kept a line that the rules would have dropped, because it says something. `triage` never suggests removing it.
    current = { text, detail: [], tags: tagsNow(), checked, line: n, ...(unsure ? { unsure, original } : {}), ...((gated || GATED_FLAG.test(unsure ?? '')) && unsure ? { gated: true } : {}) };
    items.push(current);
    last = { kind: 'item' };
    rootIndent = indent;
    indentStack = [indent];
    contentSince = true;
    siblingDetail = false;
  };
  /** A confirmation heading: its own line is skipped, the lines below it are confirmations. */
  const confirmHeading = (n, s, level, title, blank, weak) => {
    pushHeading(level, title, blank, true);
    confirm = { title, blank, weak, sender: curSender, content: 0, plain: false };
    skip(n, s, 'confirmation heading (the lines under it are confirmations, not requests)');
    contentSince = false;
  };

  /**
   * A heading that is not a short noun phrase ("## Checkout takes 40 seconds", "Calendar starts on Sunday:") says something:
   * it is kept as an item, flagged, and it is still the section context of what is below it. When the lines below read as its
   * detail they are its detail.
   */
  const contentHeading = (n, s, text, level, blank, idx, why, plainEnds = false) => {
    newItem(n, clean(text), null, indentOf(lines[n - 1] ?? ''), `a heading that reads as content (${why}): a request, or only a section title?`, s, true);
    const below = listBelow(lines, idx);
    if (below.length > 0 && below.filter((t) => DETAIL_START.test(t)).length * 2 >= below.length) {
      siblingDetail = true;
      return;
    }
    // (a heading that opens with a completion word tags nothing: a line under "Fixed in 1.3 but still happening:" that repeats a
    // tracked item is that item raised again)
    pushHeading(level, text, blank, false, plainEnds);
    // "Fixed (checked on my phone):" says something, and it is still a heading over a list of lines
    // (only a heading that is wholly a narrow positive shape opens a block; "Fixed in 1.3 but still happening:" is a problem heading)
    if (isConfirmBlockHeading(text) && /[:：]\s*$/.test(s)) confirm = { title: text, blank, weak: false, sender: curSender, content: 0, plain: false };
  };

  // First occurrence of every line's text (marker, case and closing punctuation folded), to tell a quote that repeats a line from earlier
  // (a line of more than 400 characters is compared by its hash; over 20 000 it is never folded)
  const fold = (t) => {
    if (t.length > 20000) return '';
    let k = clean(stripMarker(t).rest).toLowerCase();
    let e = k.length;
    while (e > 0 && /[\s.,;:!?]/.test(k[e - 1])) e -= 1;
    k = k.slice(0, e);
    return k.length > 400 ? `#${createHash('sha1').update(k).digest('hex')}` : k;
  };
  /** @type {Map<string, number>} */
  const firstSeen = new Map();
  prepped.forEach((p, i) => {
    const k = p.s ? fold(p.s) : '';
    if (k && !firstSeen.has(k)) firstSeen.set(k, i);
  });
  /**
   * A line of quoted email (after "On ... wrote:", an Outlook header block, or ">"). Fail closed: it is skipped only when the same
   * text is already earlier in this paste (`add` also skips it when the same text is already in the ledger); any other quoted line
   * may be a complaint nobody has recorded, so it is kept as a flagged item.
   */
  const quotedLine = (n, s, idx, rawLine) => {
    const qt = clean(stripMarker(s).rest);
    if (!/[\p{L}\p{N}]/u.test(qt)) return skip(n, s, 'no text');
    if (fold(qt) && (firstSeen.get(fold(qt)) ?? idx) < idx) return skip(n, s, 'quoted email content (the same text is earlier in this paste)');
    current = null;
    last = null;
    rootIndent = -1;
    indentStack = [];
    items.push({ text: qt, detail: [], tags: tagsNow(), checked: null, line: n, unsure: 'quoted in an email — request?', original: rawLine.trim(), gated: true, quoted: true });
    contentSince = true;
    return undefined;
  };
  const processLine = (rawLine, idx) => {
    const n = idx + 1;
    curN = n;
    rowNow = meta[idx]?.row ?? null;
    rowLine = idx;
    inQuoteZone = false;
    const P = prepped[idx];
    const raw = P.raw;
    const indent = indentOf(raw);
    const s = P.s;
    if (!s) {
      blankBefore = true;
      siblingDetail = false;
      // a blank line ends the attribution, unless it only separates a header from its message
      if (!lastWasHeader) headerSender = '';
      lastWasHeader = false;
      if (contentSince) {
        // a plain "X:" heading ends at the first blank line after its content; markdown headings go on to the next heading
        while (headings.length > 0 && headings[headings.length - 1].blank) headings.pop();
        if (confirm && confirm.content > 0) confirm = null;
      }
      return;
    }
    const wasBlank = blankBefore;
    blankBefore = false;
    // a bold or plain heading that says something is the section of the list below it, and of nothing else: a plain line ends it
    if (headings.length > 0 && headings[headings.length - 1].plainEnds && !stripMarker(s).marked && !MD_HEADING.test(s)) headings.pop();
    lastWasHeader = Boolean(P.header || P.headerOne || P.stampedName || /^chat header/.test(meta[idx]?.skip ?? ''));
    const prev = prevReason;
    prevReason = null;
    const M = meta[idx];

    curSender = P.sender || '';
    // the quoted region ends where a new message starts after a blank line (another sender, a heading, a title)
    if (quoteStart >= 0 && idx >= quoteStart && !quoteEnded && idx > 0 && !prepped[idx - 1].s && (P.sender || P.header || P.headerOne || P.stampedName || MD_HEADING.test(s) || isTitleShape(s) || tables.headerLines.has(idx))) quoteEnded = true;
    if (quoteStart >= 0 && idx >= quoteStart && !quoteEnded) {
      if (P.quoted) return quotedLine(n, s, idx, rawLine);
      // Below "On ... wrote:" a line with no ">" is the sender's own reply unless it is text that is already here: only a repeat of
      // earlier text in the paste counts as a quote (`add` also checks the ledger, through `quotedZone`).
      const qt = clean(stripMarker(s).rest);
      if (fold(qt) && (firstSeen.get(fold(qt)) ?? idx) < idx) return skip(n, s, 'quoted email content (the same text is earlier in this paste)');
      inQuoteZone = true;
    }
    if (emailHeader[idx]) return skip(n, s, 'email header line (not a request)');
    if (confirm && endsConfirmation(s, P, confirm, M)) confirm = null;
    if (P.system) return skip(n, s, 'chat system line');
    // A header line ("Sam Okafor  09:16", "Priya (studio) — 03/12/2026 10:40", "[08:49] Sam") names the sender of the lines below it.
    const hn = P.header || P.headerOne || /^chat header/.test(M?.skip ?? '') ? (P.stampedName ? s : headerName(s)) : null;
    if (hn) headerSender = hn;
    // Attribution is carried only until the next line that looks like ANY header or timestamp, recognised or not: a header
    // the parser does not know means the sender is unknown, so the lines under it are ordinary items.
    else if (!P.sender && (P.header || P.headerOne || /^(?:chat header|timestamp)/.test(M?.skip ?? '') || looksLikeHeader(s))) headerSender = '';
    // The list owner's own replies in a chat ("--owner Dana", or "owner" in config.json): an acknowledgement is skipped,
    // anything else the owner wrote is kept as an item, flagged.
    const who = P.sender || (hn ? '' : headerSender);
    // (the owner's own "Fixed:" list is read like anyone's: its heading and the lines under it go through the confirmation rules)
    const ownerList = Boolean(confirm) || confirmHeadingTitle(stripMarker(s).rest) !== null;
    if (opts.owner && who && !hn && sameName(who, opts.owner) && !ownerList) return skip(n, s, `a reply from the list owner (${opts.owner}), not a request`);
    // An en or em dash and a name ("— Dana") closes a message.
    if (/^[–—]\s*\p{Lu}[\p{L}'’.-]{1,20}(?:\s+\p{Lu}[\p{L}'’.-]{1,20})?\s*$/u.test(s)) return skip(n, s, 'sign-off (a name)');
    if (/^\d{1,3}$/.test(s) && prev === 'chat system line') return skip(n, s, 'reaction count (not a request)');
    if (P.header) {
      endChat();
      return skip(n, s, 'chat header (name and time)');
    }
    if (SEPARATOR.test(s)) return skip(n, s, 'separator');
    if (M?.skip) {
      if (/^(?:timestamp|chat header)/.test(M.skip)) endChat();
      return skip(n, s, M.skip);
    }
    if (M?.status) {
      sawStatusHeading = true;
      pushHeading(2, M.status, true);
      skip(n, s, 'status column heading (not a request)');
      contentSince = false;
      return undefined;
    }
    // A row the tracker itself marks as closed (Status Done, Completed or Closed; a Completed At date) is not an open request.
    // It is recorded as a closed row with its trace; a row closed as "won't do" or a duplicate is not a confirmation either.
    if (M?.row?.closed) return skip(n, s, `closed row of a table (${M.row.closed})`, s, M.row.closedValue || true);
    // The card or issue title of a tracker row is the request by position: a noun phrase there ("Dark mode") is an item, not a doubt.
    if (rowNow?.titleCell && !confirm) {
      newItem(n, clean(s), null, indent, undefined, s);
      return undefined;
    }

    // Quoted email text (">"): earlier messages, probably not requests, but never dropped: flagged.
    if (P.quoted) {
      return quotedLine(n, s, idx, rawLine);
    }

    const next = nextMarker(lines, idx);
    let m = s.match(MD_HEADING);
    if (m) {
      // "# Tidepool beta 3 – feedback from the parents' group" is a title, not a section of the product.
      if (m[1].length === 1 && ((m[2].split(/\s+/).length >= 4 && noiseReason(m[2]) === 'intro') || (m[2].split(/\s+/).length <= 8 && BUILD_TITLE.test(m[2])))) return skip(n, m[2], 'intro');
      const ct = confirmHeadingTitle(m[2]);
      if (ct && gate(m[2], 'confirmation')) return skip(n, m[2], 'confirmed with a problem in the heading');
      if (!ct && CONFIRM_START.test(m[2]) && gate(m[2], 'confirmation')) return skip(n, m[2], 'confirmed with a problem in the heading');
      const why = !ct ? gate(m[2], 'label') : null;
      if (why) {
        contentHeading(n, m[2], m[2], m[1].length, false, idx, why);
        return undefined;
      }
      if (ct) confirmHeading(n, s, m[1].length, m[2], false, false);
      else pushHeading(m[1].length, m[2], false, genericTitle(m[2]));
      return undefined;
    }
    if ((m = s.match(BOLD_HEADING)) && !BULLET.test(s)) {
      const ct = confirmHeadingTitle(m[1]);
      if (ct && gate(m[1], 'confirmation')) return skip(n, m[1], 'confirmed with a problem in the heading');
      if (!ct && CONFIRM_START.test(m[1]) && gate(m[1], 'confirmation')) return skip(n, m[1], 'confirmed with a problem in the heading');
      const why = !ct ? gate(m[1], 'label') : null;
      if (why) {
        contentHeading(n, m[1], m[1], 2, false, idx, why, true);
        return undefined;
      }
      if (ct) confirmHeading(n, s, 2, m[1], false, false);
      else pushHeading(2, m[1], false, genericTitle(m[1]));
      return undefined;
    }
    // "Fixed:", "Done", "Working now", "✅ Fixed": a plain line made only of completion words. Without a colon it is a
    // heading only when it opens a block (after a blank line or a heading) with content on the next line; a stray
    // "fixed" after a request is just a confirmation.
    if (!stripMarker(s).marked || (/^✅\uFE0F?\s/u.test(s) && !BULLET.test(s) && !NUMBERED.test(s))) {
      const ct = confirmHeadingTitle(s);
      if (ct && gate(s, 'confirmation')) {
        // "Fixed, but not on Android:" is not a heading: it falls through as an ordinary line
      } else if (ct) {
        const colon = /[:：]\s*$/.test(s);
        const opens = wasBlank || !last || sawStatusHeading;
        const direct = idx + 1 < lines.length && prepped[idx + 1].s !== '';
        if (colon || (opens && direct)) {
          confirmHeading(n, s, 2, ct, true, !colon && !sawStatusHeading);
          return undefined;
        }
      }
    }

    const wrapped = Boolean(current && last && !wasBlank && rootIndent >= 0 && indent > rootIndent);
    if (!wrapped) while (sections.length > 0 && indent <= sections[sections.length - 1].indent) sections.pop();
    const loose = wrapped ? null : looseHeading(s, indent, next);
    if (loose?.explicit) {
      const why = gate(loose.title, 'label');
      if (why) {
        contentHeading(n, s, loose.title, 2, true, idx, why, true);
        return undefined;
      }
      pushHeading(2, loose.title, true, genericTitle(loose.title));
      return undefined;
    }

    const { rest, checked, marked } = stripMarker(s);
    let text = clean(rest);
    let confirmFlag = null;
    const struck = text.match(STRIKE);
    if (struck) return skip(n, s, 'confirmation (struck through)', struck[1]);
    let weakTitle = null;
    if (confirm) {
      if (!/[\p{L}\p{N}]/u.test(text)) return skip(n, s, 'no text');
      const title = confirm.title.replace(/[:\s]+$/, '');
      if (confirm.content === 0) confirm.plain = !marked;
      confirm.content += 1;
      // Fail-closed: under "Fixed:" a line is a confirmation only when it is a bare "fixed" / "works" reply, or (decided by
      // `add`, which knows the ledger) when it is the same sentence as an item that is already tracked. Every other line is
      // kept, flagged: a confirmation, or a problem still open?
      if (isBareReply(text)) return skip(n, s, `confirmed working (under "${title}")`, text);
      weakTitle = title;
      confirmFlag = `under "${title}" — confirmation or still a problem?`;
    }
    if (marked) text = text.replace(ISSUE_KEY, '');
    const kidOf = sections.length > 0 && sections[sections.length - 1].flagKids && indent > sections[sections.length - 1].indent ? sections[sections.length - 1].flagKids : null;

    if (marked) {
      if (!/[\p{L}\p{N}]/u.test(text)) return skip(n, s, 'no text');
      const nr = checked === false ? null : noiseReason(text);
      if (!confirm && checked === true && isExactConfirmation(text)) return skip(n, s, 'confirmation (ticked)', text);
      if (!confirm && nr === 'confirmation') return skip(n, s, nr, text);
      if (nr === 'filler') return skip(n, s, nr);
      if (nr === 'intro' && /\b(?:build|round|batch|pass|v\d)\b|feedback|notes\b/i.test(text) && text.split(/\s+/).length <= 8) return skip(n, s, 'intro');
      if (siblingDetail && current && !wasBlank) {
        current.detail.push(text);
        last = { kind: 'detail' };
        return undefined;
      }
      if (current && rootIndent >= 0 && indent > rootIndent) {
        while (indentStack.length > 0 && indent <= indentStack[indentStack.length - 1]) indentStack.pop();
        const level = indentStack.length;
        indentStack.push(indent);
        current.detail.push(`${'  '.repeat(Math.max(0, level - 1))}${text}`);
        last = { kind: 'detail' };
        return undefined;
      }
      // A short line with sub-items under it may be a section label or a request with detail. It becomes a tag only
      // when that is explicit: a numbered line whose enumerated sub-items are full requests, or a "Label:" whose
      // sub-items are. A bullet whose sub-items all read as requests is kept as an item, flagged, and so are its
      // sub-items ("detail or separate request?"). Anything else is an item with detail: nothing is ever turned into a tag
      // silently, and no sub-item is dropped.
      let ambiguous;
      let splitKids = false;
      const kids = childInfo(lines, idx, indent);
      if (kids.count > 0 && looksLikeLabel(text)) {
        const allEnum = kids.enumerated && kids.count >= 2 && kids.kids.every((k) => kidIsRequest(k.text, true));
        const allReq = kids.count >= 2 && kids.kids.every((k) => kidIsRequest(k.text, false));
        const colonLabel = /:\s*$/.test(text) && kids.kids.every((k) => kidIsRequest(k.text, false)) && !gate(text, 'label');
        if ((NUMBERED.test(s) && allEnum) || colonLabel) {
          const slug = slugTag(text.replace(/:\s*$/, ''));
          headingLines.push({ line: n, text: s });
          if (slug) sections.push({ indent, slug });
          current = null;
          last = null;
          rootIndent = -1;
          indentStack = [];
          return undefined;
        }
        if (allReq) {
          splitKids = true;
          ambiguous = `a short line with ${kids.count} sub-items that read as requests: a request, or a section title? (the sub-items are separate items below)`;
        } else if (kids.count >= 2 && kids.kids.filter((k) => kidIsRequest(k.text, false)).length * 2 >= kids.count) ambiguous = `a short line with ${kids.count} sub-items: a request with detail, or a section title? (the sub-items are kept as its detail)`;
      }
      const closing = /^(?:cheers|thanks|thank you|thx|ta|sorry|appreciate|many thanks|kind regards|best wishes)\b/i.test(text) && text.split(/\s+/).length <= 16 && !RESIDUAL.test(text);
      bareOk = bareFirst || (markedCount >= 3 && idx >= firstMarked && idx <= lastMarked && !who && kids.count === 0);
      newItem(n, text, checked, indent, confirmFlag ?? (closing ? 'a thank-you or closing remark' : (ambiguous ?? (kidOf ? `a sub-item of "${kidOf}": detail of it, or a separate request?` : null) ?? chatFlag(text) ?? commonFlag(text, { checked }))), s);
      bareOk = false;
      if (weakTitle && current) current.confirmUnder = weakTitle;
      if (splitKids) {
        const slug = slugTag(text);
        sections.push({ indent, slug, flagKids: text });
        current = null;
        last = null;
        rootIndent = -1;
        indentStack = [];
      }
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
    const mention = body.match(/^@[\w.-]+[,:]?\s+(?=\S)/);
    const reason = noiseReason(s, prev === 'sign-off') ?? (body !== s ? noiseReason(body) : null) ?? (mention ? noiseReason(clean(body.slice(mention[0].length))) : null);
    // "Supposedly fixed:" or "Release notes say fixed:" over a list is a heading, not a confirmation line: it is kept in the trace as a heading
    if (reason === 'confirmation' && !confirm && /[:：]\s*$/.test(s) && !problemSignal(clean(s.replace(/[:：]\s*$/, '')), { allowNow: true }) && !CONTRAST_CONFIRMED.test(s)) {
      pushHeading(2, clean(s.replace(/[:：]\s*$/, '')), true, true);
      return undefined;
    }
    if (reason && !(confirm && reason === 'confirmation')) return skip(n, s, reason, reason === 'confirmation' ? s : undefined);
    if (gm && body !== s && body.split(/\s+/).length <= 30 && HOPE_TRIED.test(body) && !RESIDUAL.test(body)) return skip(n, s, 'intro');

    // "On Thu, 3 Dec 2026 at 09:15, Sam Okafor <sam@example.com> wrote:" introduces a quoted email
    if (/^On .{6,120}\bwrote:?$/.test(body) || /^-{2,}\s*(?:original|forwarded) message\s*-{2,}$/i.test(body)) return skip(n, s, 'intro (an email quote header)');

    // A plain status heading ("Still open", "Not fixed yet", "Outstanding", "Other things") says nothing about the product: it ends
    // the block above it and is kept in the trace as a heading, not as an item.
    {
      const st = body.length > 80 ? '' : clean(body.replace(/^(?:[✗✘]|\p{Extended_Pictographic}|\uFE0F)+\s*/gu, '').replace(/[:：]\s*$/, ''));
      if (st && st.length <= 60 && st.split(/\s+/).length <= 4 && !st.includes('?') && genericTitle(st)) {
        pushHeading(2, st, true, true);
        return undefined;
      }
    }
    // Short plain line ending in ":" is a heading that tags what follows.
    // A sentence ending in a colon ("Quick one after Saturday's shift. Top ones first:") introduces the list; it is not a section.
    if (body.endsWith(':') && /[.!?]\s+\p{L}/u.test(body.slice(0, -1))) return skip(n, s, 'intro');
    const colonWhy = body.endsWith(':') ? gate(body.slice(0, -1), 'label') : null;
    const colonSignal = colonWhy ? 'a line ending in a colon that reads as content: a heading, or a request?' : null;
    // "Still broken:" and "Bugs:" are headings whatever they say: every word of them is generic
    const genericColon = body.endsWith(':') && body.split(/\s+/).length <= 4 && labelRemainder(body.slice(0, -1)) === '' && /\p{L}/u.test(body);
    if (body.endsWith(':') && body.split(/\s+/).length <= 8 && body.length <= 60 && (colonSignal || genericColon || !hasRequestSignal(body) || (next?.marked && !hasRequestSignal(body.replace(/\b(?:still|again|broken|bugs?|issues?|errors?|crash\w*|but|not|working|wrong|missing)\b/gi, ' ')) && !body.includes('?')))) {
      if (isFillerHeading(body.slice(0, -1))) return skip(n, s, 'filler');
      // "weather fields:" above "- still no wind direction" / "- cloud cover would be enough": when the lines below read as
      // detail of the label, the label is the request and they are its detail, not a section.
      if (colonSignal) {
        contentHeading(n, s, body.slice(0, -1), 2, true, idx, colonWhy, true);
        return undefined;
      }
      const below = listBelow(lines, idx);
      if (below.length > 0 && below.filter((t) => DETAIL_START.test(t)).length * 2 >= below.length) {
        newItem(n, clean(body.slice(0, -1)), null, indent, 'a short line ending in a colon, with lines below that read as its detail: a request, or a section title?', s);
        siblingDetail = true;
        return undefined;
      }
      pushHeading(2, body.slice(0, -1), true, genericTitle(body.slice(0, -1)));
      return undefined;
    }
    if (!/[\p{L}\p{N}]/u.test(body) || /^\(?\d{1,4}[.)]$/.test(body)) return skip(n, s, 'no text');
    body = body.replace(/^(?:new|bug|feature|idea|todo|request|improvement|enhancement)\s*:\s+(?=\S)/i, '').replace(ISSUE_KEY, '');
    // In a list written with bullets or numbers, plain prose before the first and after the last item is
    // usually the sender talking, not a request. A line with a request word in it is kept unflagged.
    // (in a chat export each message has its own sender: what one person typed above or below another's bulleted list is a message, not an introduction)
    let outside = !who && markedCount >= 3 && (idx < firstMarked || idx > lastMarked) && !(hasRequestSignal(body) && body.split(/\s+/).length >= 5) ? 'prose outside the bulleted list (an introduction or a sign-off?)' : null;
    // A list of plain lines has no markers to lean on; its first and last lines are the likeliest chat.
    if (!outside && markedCount < 3 && nonBlank >= 4 && (idx === firstLine || idx === lastLine) && body.split(/\s+/).length <= 12 && !M?.row && !(hasRequestSignal(body) && body.split(/\s+/).length >= 5) && !((who || body.split(/\s+/).length >= 5) && (VERBISH.test(body) || SHAPE_VERBS.test(body)) && !ANNOUNCEMENT.test(body))) outside = 'first or last line of a list without bullets (a title or a sign-off?)';
    const headerOne = P.headerOne ? 'looks like a chat header (name and time): not a request?' : null;
    // A short line straight above a bulleted list, naming a thing and not asking for one, is a probable heading. It is kept as
    // a flagged item (it may be a request) and, until the next blank line or heading, it is also the section context of
    // the lines below it, so the same sentence under "iPhone" and under "Android" is never merged.
    const probableHeading = Boolean(loose) || Boolean(next?.marked && body.split(/\s+/).length <= 3 && !hasRequestSignal(body) && !VERBISH.test(body) && !/[.!?]$/.test(body) && /^[\p{Lu}\p{Extended_Pictographic}]/u.test(body));
    const label = probableHeading ? 'a short line above a list: a heading, or a request of its own?' : null;
    const unsure =
      confirmFlag ??
      colonSignal ??
      M?.flag ??
      uncertainReason(s, body, { greeting: Boolean(gm && body !== s), last: idx === lastLine && !rowNow && !bareFirst, listFollows: Boolean(next?.marked) }) ??
      chatFlag(s, prev === 'sign-off') ??
      (mention ? chatFlag(clean(body.slice(mention[0].length))) : null) ??
      headerOne ??
      label ??
      commonFlag(body) ??
      outside;
    bareOk = bareFirst || (marked && markedCount >= 3 && idx >= firstMarked && idx <= lastMarked && !probableHeading && !who) || Boolean(rowNow && !rowNow.loose && rowNow.form && !isContextQuestion(rowNow.header) && !PRAISE_QUESTION.test(rowNow.header));
    answerOk = Boolean(rowNow && !rowNow.loose && rowNow.form && /\b(?:wrong|problem|issue|bug|broken|fix|improve|add|feature|build|want|missing|better)\b/i.test(rowNow.header ?? ''));
    newItem(n, body, null, indent, unsure ?? undefined, s);
    bareOk = false;
    answerOk = false;
    if (weakTitle && current) current.confirmUnder = weakTitle;
    if (probableHeading && current && !weakTitle) {
      const slug = slugTag(body.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, ' '));
      if (slug) {
        headings = headings.filter((h) => h.level < 2);
        headings.push({ level: 2, slug, blank: true });
        sections = [];
        current = null;
        last = null;
        rootIndent = -1;
        indentStack = [];
        contentSince = false;
        siblingDetail = false;
      }
    }
    return undefined;
  };
  /** @type {Map<string, {item: any, line: number, n: number}>} */
  const answers = new Map();
  /** Is this answer the same as one already given in the same column of an earlier row? If so it is counted there (and traced). */
  const sameAnswer = (it, header, idx) => {
    if (!tableMode || !header) return null;
    const key = `${header.toLowerCase()}|${it.text.toLowerCase().replace(/[\s.!?]+$/, '')}`;
    const first = answers.get(key);
    if (!first) {
      answers.set(key, { item: it, line: idx + 1, n: 1 });
      return null;
    }
    first.n += 1;
    first.item.count = first.n;
    first.item.detail = [...first.item.detail.filter((d) => !/^given \d+ times in this paste/.test(d)), `given ${first.n} times in this paste (also on line ${idx + 1})`];
    skipped.splice(skipped.length, 0, { line: idx + 1, text: it.text, raw: (lines[idx] ?? it.text).trim(), reason: `the same answer as line ${first.line}, counted there (given ${first.n} times in the column "${header}")` });
    return first.item;
  };
  lines.forEach((rawLine, idx) => {
    const before = items.length;
    processLine(rawLine, idx);
    if (inQuoteZone) for (const it of items.slice(before)) it.quotedZone = true;
    // A row of a form with several free-text columns: every answer is a candidate line of its own, through the same gates, and
    // each item keeps the question it answers.
    const row = meta[idx]?.row;
    if (!row || row.closed) return;
    const own = items.slice(before).filter((it) => it.line === idx + 1);
    const praiseQ = (h) => PRAISE_QUESTION.test(h);
    // the wording of a question can only add a flag, never hide an answer
    const flagAnswer = (it, header) => {
      if (it.unsure) return;
      if (row.loose) Object.assign(it, { unsure: 'a cell of a CSV row that has no header row above it: a request?', original: it.original ?? lines[idx].trim(), gated: true });
      else if (praiseQ(header)) Object.assign(it, { unsure: `an answer to "${header}" (praise?): a request?`, original: it.original ?? lines[idx].trim(), gated: true });
      else if (isContextQuestion(header) && !problemSignal(it.text)) Object.assign(it, { unsure: `an answer to "${header}" (where or what, not a request?): a request?`, original: it.original ?? lines[idx].trim(), gated: true });
    };
    // a status cell that starts with a closed word and says more ("Done - not for me"), or a closed row whose notes say it still fails
    if (row.statusFlag && own[0]) {
      if (!own[0].unsure) Object.assign(own[0], { unsure: `the status cell says "${row.statusFlag}" (a closed word with more in it, or notes that say it still fails): closed, or a problem report?`, original: lines[idx].trim(), gated: true });
      own[0].detail.push(`Status: ${row.statusFlag}`);
    }
    if (row.multi && row.header) for (const it of own) it.detail.push(`(answer to "${row.header}")`);
    for (const it of own) flagAnswer(it, row.header);
    // the same answer in the same column of several rows is one item with a count, not several silent duplicates
    for (const it of own) {
      const first = sameAnswer(it, row.header, idx);
      if (first) items.splice(items.indexOf(it), 1);
    }
    // a short label next to the title in a tracker ("Screen: Reminders") is detail of the request, and stays in the ledger
    if (own[0]) for (const d of row.details) if (!own[0].detail.includes(d)) own[0].detail.push(d);
    for (const x of row.extra) {
      const sub = parseFeedback(x.text, { bare: !row.loose && row.form && !isContextQuestion(x.header) && !PRAISE_QUESTION.test(x.header) });
      const mine = sub.items.length > 0 ? sub.items : sub.skipped.length > 0 ? [] : [{ text: clean(x.text), detail: [], tags: [], checked: null, unsure: 'an answer in another column of the row: a request?', original: x.text }];
      for (const it of mine) {
        const flagged = it.unsure || row.form ? it : { ...it, unsure: `the "${x.header}" cell of the row: detail of the request in the first column, or a request of its own?`, original: it.original ?? x.text, gated: true };
        const out = { ...flagged, tags: [...tagsNow()], detail: x.header ? [...(it.detail ?? []), `(answer to "${x.header}")`] : [...(it.detail ?? [])], line: idx + 1 };
        if (sameAnswer(out, x.header, idx)) continue;
        flagAnswer(out, x.header);
        items.push(out);
      }
      // (each of these lines already went through the gate in the parse of the answer on its own)
      skipped.splice(skipped.length, 0, ...sub.skipped.map((k) => ({ ...k, line: idx + 1, raw: (lines[idx] ?? k.raw).trim(), reason: `${k.reason} (the answer to "${x.header}")` })));
    }
  });

  // Every item remembers the line as typed when that differs from its text (a chat header, a CSV row), so the ledger holds all of it.
  for (const it of items) {
    const typed = (lines[it.line - 1] ?? '').trim();
    if (typed && typed !== it.text && typed.replace(/^(?:[-*•–—]|\d{1,3}[.)]|[a-z]{1,4}[.)]|#\d+)\s+/i, '').replace(/^\[[ xX✓✔]\]\s+/, '').trim() !== it.text) it.raw = typed;
    // an answer from a row of a table: the original line is the whole row, not the cell
    if (it.raw && it.unsure && meta[it.line - 1]?.row) it.original = meta[it.line - 1].row.display;
  }
  const skippedLines = new Set(skipped.map((k) => k.line));
  const headingList = headingLines.filter((h, i, all) => !skippedLines.has(h.line) && all.findIndex((x) => x.line === h.line) === i);
  const lineCount = lines.filter((l) => l.trim()).length;
  // Email addresses are masked (a***@example.com) in everything that is stored or shown
  const mask = (o) => {
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (typeof v === 'string') o[k] = maskEmails(v);
      else if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === 'string') v[i] = maskEmails(x); else if (x && typeof x === 'object') mask(x); });
      else if (v && typeof v === 'object') mask(v);
    }
  };
  mask(items);
  mask(skipped);
  mask(headingList);
  return { items, skipped, headings: headingList, lineCount, ...(csvHint ? { hint: 'looks like a CSV: rerun with --csv (or pass a .csv file) to read it as a table' } : {}) };
}
