// Agent integration files for `fixledger init --agent`.
//
// Formats this is built on (checked 3 Dec 2026):
//  - Claude Code skills: project skills live at .claude/skills/<name>/SKILL.md, a markdown file
//    with optional YAML frontmatter (name, description). https://code.claude.com/docs/en/skills
//  - AGENTS.md: plain markdown at the repo root, no required structure, nearest file wins.
//    https://agents.md
// Whether a particular agent loads these files is up to that agent; see README "Limits".

import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './ledger.js';
import { closedRule } from './tables.js';

export const SKILL_REL = '.claude/skills/fixledger/SKILL.md';
export const AGENTS_REL = 'AGENTS.md';
export const MARK_START = '<!-- fixledger:start -->';
export const MARK_END = '<!-- fixledger:end -->';

export const RULES = `Every fix the user asks for is tracked in .fixledger/ledger.json. The commands below are written as
\`fixledger ...\`; if it is not installed globally, run \`npx fixledger ...\` instead (same arguments).

1. When the user gives you feedback, you convert it into a plain list FIRST, then add the list. \`fixledger add\` reads
   exactly two forms of input and understands nothing else: it does not read chats, emails, quotes, headers or confirmations.
   a. A plain list: ONE REQUEST PER LINE. A leading marker (\`-\`, \`*\`, \`+\`, \`•\`, \`1.\`, \`1)\`) is taken off, blank lines are ignored, and
      \`## Section\` headings (two to six \`#\`, then a space) set the place (a tag) of the lines below them. Every other line
      becomes an item, including one that starts with a single \`# \` ("# of sets resets to 3" is a request, not a heading).
   b. A table, ONLY when each cell of the request column(s) is already one request (a tracker export with one title per row, say).
      A form or spreadsheet export whose answers can hold several requests ("The PDF cuts the last line. Also the cover page has
      the wrong date") is NOT read this way: a cell is one item, so the second request would be lost inside the first. Convert
      it like a chat (below): one line per request, answers split in two, the respondent's wording kept. When every cell is
      one request, a .csv or .tsv file, or \`--csv\`, with the column(s) that hold requests named by you:
      \`fixledger add form.csv --column "What went wrong?" --column "What should we add?"\`. Optional
      \`--status-column "Status"\`: a row whose status cell is ${closedRule()} Such a closed row is noted "closed in tracker (<status>)" and not added. Nothing is guessed: if you do
      not know which column holds requests, run \`add --dry-run\` without \`--column\` to see the headers, or ask the user. Each
      non-empty cell is one item, an empty cell is skipped with a trace and a cell with line breaks is one item.
   Anything else (a chat export, an email, a TestFlight or App Store Connect copy, a Slack thread, a voice-note transcript, a
   form export with compound answers, a message from the user in conversation) is for you to convert into form (a). How to convert:
   - One request per line. If a message asks for two things, write two lines. Split on "and", "also", "plus" and sentence
     boundaries when each part could be done or checked on its own, but not a question and its own qualification; keep one line when the parts are one request.
   - Keep the tester's own wording. Cut only what is not the request: the greeting, the thanks, the sign-off, "I love the app
     but", time stamps, names, e-mail addresses, device and version lines, "Sent from my iPhone". Do not rewrite a complaint as a
     feature, correct the grammar, or add detail the tester did not give. If you need the context (a version, a device) to
     understand the request, put it in the line in plain words ("on iPad, ...") or under a \`## Section\` heading.
   - Drop what asks for nothing: praise, "thanks, will try it", "no issues", "not tested yet", the founder's own replies and
     acknowledgements, quoted text from earlier messages (the tester's own new words are the request, not the quote above them).
   - A line that repeats something already in the ledger still goes in the list, in the tester's words: \`add\` finds repeats. Do
     not skip it because you think it is tracked, and do not decide yourself that it is the same request.
   - A tester who says something WORKS is not a list line. Run \`fixledger confirm FB-007 --note "<their words>"\`
     (find the id with \`fixledger list\` or \`show\`). It is written to the item's history and changes no status: only a passing
     check verifies an item. A tester who says something still fails IS a request: add the line.
   - A reply that points at another message ("+1 to 2", "same here") is a line of its own: write what it points at in plain
     words ("The share sheet should remember the last app", from the message it refers to), keeping the second tester's +1 as a
     separate line so the count of people who asked is not lost: an identical line in one paste is one item raised once per line. Drop "(edited)", "2 replies", reactions and similar labels.
   - "Same here, <their own words>", "same!! <their own words>" or "+1, the pins also overlap on mine": one rule. The earlier
     request ALWAYS gets a line for this person, even when it is already in the list: that line is the second person's raise, and
     "+1 to 2" works the same way. If the words after the agreement add something the earlier message did not say, that is one more
     line. If they only restate the earlier message ("same!! checkout button is invisible when typing the address", after "The
     checkout button is invisible when I type the address"), write ONE line: the earlier request again, worded as
     the SECOND tester's restatement (their words, not a copy of the first person's line). If the words are only a platform or a place ("happens on my Android too"), they are context, not a line.
     A bare "+1" or "same here" with nothing to point at is a question for the user, not a line.
     Worked examples: fern wrote "1) let me group plants by room" and pete replies "+1 to 1, and rooms should have their own light
     level": write "Let me group plants by room" again for pete (his raise) and "Rooms should have their own light level" (the new
     thing), two lines for pete. "+1, and it also wipes the day's notes" gives the earlier request again plus "The timer also wipes
     the day's notes". "same!! checkout button is invisible when typing the address" gives one line.
   - A checklist, subtasks or a card title that restate the description of the SAME person are that request: write it once. Only a
     box or subtask that adds something new is a new line. (A card "Customers ordering for Saturday get Friday's cutoff time. Also
     the preorder confirmation never mentions the pickup address" with the boxes "[x] Saturday cutoff", "[ ] Pickup address in
     confirmation" and "[ ] Let customers edit a preorder" gives three lines: the two from the description, written once, and the
     edit request.)
   - A box that is only a label, with indented sub-items under it ("☐ Player colours" with "◦ red and orange look the same" and "◦ let
     me pick any colour"): the sub-items are the lines and the label is only their context ("Red and orange player colours look the
     same", "Let me pick any player colour"); the label alone is not a line.
   - A generated summary (an AI meeting recap, "Quick recap" and "Summary" sections) that states the same person's request twice
     is that request once: write it once, in the words of its first statement.
   - Decode XML and HTML entities in what you write ("&amp;" is "&", "&apos;" and "&quot;" are quote marks, "&deg;" is "°"): the
     line is the tester's own wording, never the markup. A test-script table (Step / Expected / Actual / Result) with a Fail row: write
     one line that says what was expected and what was seen, in the tester's words ("The map does not load offline: blank grey map");
     a Pass row is not a line.
   - A ticked box or an Org "DONE" line whose own words say the thing now works ("DONE Plot map is bigger on the tablet now") is a
     \`confirm\`, not a line; only a ticked or DONE line that still states a request stays a line.
   - A take-back with no "works now" ("ignore the sideways thing, it was my camera setting") is a \`withdraw\` of that item, not a
     \`confirm\`. An annotation with no words of its own (a highlight or a strikethrough on some text) is context or a question for
     the user, not a line. A reply or child line that only adds a place or platform ("also happens on the tablet") is context for the
     request it sits under, in whatever layout (a Logseq child block, an indented comment reply, a chat line).
   - Reactions are not requests: "👍 2", "+1 (3)", Messages tapbacks ("Liked", "Emphasised "..."" , "Loved") and "(edited)" are dropped.
     A reaction count on a line is a count of people, not words: write the line once per person only when the user asks for
     the count to be kept; otherwise once.
   - A bug report with a "steps to reproduce" list (1. open the map, 2. zoom in, 3. the pin jumps): the steps are context, not
     requests. Write ONE line for what went wrong ("The pin jumps when I zoom in on the map"), not one line per step. Task-list
     boxes ("- [ ] Export", "- [x] Dark mode") are requests only when each box is a thing to do; ticked boxes are not "done" for you:
     keep them as lines and let a check decide.
   - A Markdown table in a paste is a table of requests only when each row is one request; write each row's request as a line.
     Rows that hold a status or a person as well as a request keep only the request. The header row and the \`---|---\` row are dropped.
   - "+1 on the double reminders, happens on my Android too": the platform is context, not a request of its own. Write the line
     for what is asked ("The reminders fire twice, on Android too") or, when you cannot tell what the second person adds,
     the same line as the first. Never write "happens on my Android too" alone as an item.
   - A comment that a designer or developer marked "Resolved" is still the tester's feedback: keep the line (as with a ticked
     box) and let a check decide. Vote counts ("▲ 14 ▼"), "Reply · Resolve" and similar footers are not requests: drop them.
   - An observer's note of a struggle with no quote from the participant ("Pat could not find the timer"): it is a request
     only if the user says so; ask when unsure, and write the observed problem in the observer's words.
   - A cut-off message ("Show more", "Read more", "..."): drop the label, keep what is shown, and ask the user for the rest only
     when the visible words are not a request on their own.
   - "same here, and it also wipes the day's notes": the words after the agreement name something the earlier message
     carries ("it"). Write the line with the thing named ("The timer also wipes the day's notes"), not the bare pronoun.
   - A forwarded message is feedback: keep its requests (the forwarder's header lines are metadata, the forwarded words are the
     tester's). A tester who agrees to a change the founder proposed ("an undo would be fine") makes that change part of their
     line ("Add an undo for deleting an entry"); the founder's proposal alone is not a request.
   - Several people in one paste: one line per request, no names. A request with no clear ask ("hmm, the map") is a line
     only if the tester plainly meant something; if you cannot tell, ask the user before adding it.
   - Never invent a request, merge two testers' different requests into one, or drop a line you do not understand: ask.
   Example, a chat paste (invented):
     \`[07.12.26 19:04] Pip: hi! loving the timer so far\` / \`[07.12.26 19:05] Pip: the pause button does nothing on my iPad and
     the sound is too quiet. also can you add a dark mode?\` / \`[07.12.26 19:09] Pip: sorry, ignore the pause thing, it works now\`
     becomes the list \`The pause button does nothing on my iPad\` / \`The sound is too quiet\` / \`Can you add a dark mode?\` and
     then \`fixledger confirm FB-0xx --note "Pip: it works now"\` for the pause item once it is added (or, if the user withdrew a
     request, \`withdraw\`).
   Example, an e-mail reply (invented): "Hi, thanks for build 4. Export still crashes for me, and could the share sheet
     remember the last app? Cheers, Ana <ana@example.com>" becomes \`Export still crashes\` and \`Could the share sheet remember
     the last app?\`.
   Example, a TestFlight feedback copy (invented): the lines "Feedback from Dev (dev@example.com)", "App version 1.4 (12)",
     "iPhone, iOS 18", "Submitted 3 Dec 2026" are metadata: drop them, keep the tester's sentence ("Map pin drifts when I
     zoom"), and put the device in the line only if it matters ("Map pin drifts when I zoom, iPhone").
   Then write the list to a NEW file with your file-writing tool, for example \`.fixledger/inbox/<date>-<n>.txt\` (a different
   name for each paste; the inbox is git-ignored), and run \`fixledger add .fixledger/inbox/<date>-<n>.txt\`. NEVER pass the pasted
   text through a shell: quotes, \`$\` and backticks in it would be changed or executed (a backticked word runs as
   a command). If you have no file tool and must use a shell, use a quoted heredoc, with the delimiter on a line of its own:
   \`cat <<'FIXLEDGER_EOF' | fixledger add -\` ... \`FIXLEDGER_EOF\`. Add \`--dry-run\` first if unsure. If the ledger already has
   checks, run \`fixledger verify\` BEFORE \`add\`, so a regression is recorded as one before the new list changes anything. A paste
   that is byte-identical to one imported earlier the same day is skipped (\`add\` says "byte-identical"); anything else is
   processed, so a list sent again later records its items as raised again. Use \`--reimport\` only when the user really sent the
   same text again. If \`add\` prints a warning that lines look like a pasted chat or email, you skipped the conversion: the lines
   were added as items; \`remove\` them and add the converted list.
2. Nothing in the file is dropped without a trace: each non-blank line becomes an item, a repeat of an item, or an entry under
   "Lines that did not become items" in LEDGER.md (a separator, a table header row, an empty cell, a closed row). \`add\` prints
   each skipped line with its reason: read that list once. A line is an item whatever it says, so check the list before you
   add it. Email addresses are masked (a***@example.com) before anything is stored or shown, whether they are in the list or in a
   flag such as \`--source\`, \`--note\`, \`--reason\` or \`--quote\`; the flags of \`check\` define code and are stored as written. \`remove\`
   deletes items that should not exist (for example a line that was not a request); \`remove\` refuses an item that has
   a check, a claim, a verification or a marker unless you pass \`--force\`.
3. Triage BEFORE you work on anything. Run \`fixledger triage --format compact\`: one line per pending
   item with its candidates, their status and what is doubtful about them. Write one decision per line
   to a file and apply them together with \`fixledger triage --decide <file>\`:
     FB-031 link FB-007       same request as FB-007 (recorded as raised again)
     FB-032 new               a different request
     FB-033 remove            not a request
     FB-034 supersedes FB-010   FB-034 is the user asking for the opposite of FB-010
     FB-035 withdraws FB-010    FB-035 is the user taking FB-010 back
   Read candidates marked "possible opposite", "possible over-correction/opposite" or "possible narrower
   or broader request": "stop X" is the opposite of "X", "the font is too big now" complains about
   "make the font bigger" (it is not a repeat of it; the label is on the new line only), and "list item" is not "list". "shares only: word" means weak evidence. If the right
   item is not listed, run \`fixledger triage --more\` and \`fixledger list\` before choosing "new". Do not
   start work while \`fixledger triage\` lists items. A duplicate you spot later can still be merged with
   \`fixledger link\`. Only the same sentence is merged automatically: identical after trimming the line and a
   leading list marker (- * + • 1. 1) and a [ ] or [x] box), folding runs of spaces, tabs, no-break spaces and zero-width characters
   into one space, and under the same section context (the same \`##\` place headings; generic headings such as
   "Still broken" do not count). Nothing
   else is folded: case, punctuation, accents, symbols, emoji and digits all count, so "the ? icon" and "the ! icon",
   "To Buy" and "To buy", "+" and "-", and "10%" and "£10" are different requests. The same line under a different
   heading ("iPhone" and "Android"), or under none, is a candidate that says "same text, different section". Every
   other plausible repeat is added with a "?" and candidates for you to decide, so expect a lot of triage: that is by design.
   \`verify --ci\` fails while any item waits for triage. A line that is not a request (praise, a remark) that was
   added as an item: remove it (praise belongs in \`fixledger confirm\`), and never link it, because \`link\` onto a verified item marks it regressed. If a merge was wrong (by \`add\` or \`link\`),
   undo it: \`fixledger show FB-007\` numbers each repeat (#3), then \`fixledger split FB-007 --event 3\`. \`link\` prints that
   command for you; never type pasted text into a shell command. Split makes that wording an item of its own, tagged
   only with the headings it was raised under, and puts FB-007 back exactly as it was before that repeat (a verified item
   stays verified, with its check) unless a later claim or repeat changed it. The two items are then marked as different
   requests: neither's wording is merged into the other automatically, they only appear as triage candidates.
4. Reversals and withdrawals. If the user asks for the opposite of something already tracked ("remove
   the round-end sound" after "add a round-end sound"), the old item would fail on every build once you
   implement it. Record it: \`fixledger supersede FB-050 FB-026\` (FB-050 is the new request). If the user
   takes a request back ("don't bother with negative marking"): \`fixledger withdraw FB-007 --quote
   "<their words>"\` (or \`--from FB-msg\` to use the item that holds their message and remove it). Use the
   user's own words, never your paraphrase, and only when they said it. If you are unsure whether they
   meant it, ask them. You may not use \`wontfix\`: that is the user's decision.
5. Find ids with \`fixledger list\` (\`--status open,failing,regressed\`) and \`fixledger show FB-007\`.
6. Before you say anything is done, make sure each item has a check:
   \`fixledger check FB-007 --cmd "npm test -- --grep star"\`
   or \`--grep "src/**/*.tsx" --contains "Save"\` (literal text; add \`--regex\` for a pattern),
   or \`--http URL --expect-status 200\`. Run it with \`--try\` first and read the failure lines it prints:
   a check that already passes before your change proves nothing, and one that fails for the wrong
   reason (a bad path, a typo in the command) proves nothing either. Saving needs the same command
   without \`--try\`. An item can have several checks that must all pass: add another with \`--add\`.
7. Implement the change.
8. Only then run \`fixledger claim FB-007 --note "what you changed"\`.
9. Run \`fixledger verify\` before telling the user you are finished. Report its summary as it is:
   items that fail, regressed, or are claimed without a check are NOT done. An item the user raised
   again after it was verified is "regressed (reported)": the user's word is the evidence. If the check now fails
   it is a real regression to fix. If it still passes, the check is the problem: replace it with one that fails on
   the user's report (\`fixledger check FB-007 ... --force\`, try it with \`--try\`), fix the code, claim, then run
   \`fixledger verify\`. However the check was changed, a passing check does not clear the report: \`verify\` says "a
   person must confirm" and the item stays open and marked \`*\`, and \`verify --ci\` keeps failing, until the user runs
   \`fixledger check FB-007 --confirm\`. Tell the user which check passes and ask them to confirm it.
10. An item marked \`*\` was raised again while its check passed (or the claim had not been verified), so the check
   may be testing the wrong thing. Only a person clears the marker, with \`check FB-007 --confirm\`, after reading the
   check: never run \`--confirm\` yourself, and do not try to get round it by re-saving, re-adding or re-spelling a check.
   After the person confirms, claim and verify as usual. The marker also survives \`link\` (it moves to the target) and \`split\` (both
   items keep it), and \`supersede\`, \`withdraw\`, \`wontfix\` and \`remove\` refuse a marked item unless a person passes \`--confirm\` (so does \`link\` when either item is marked and the target is not open, verified or regressed): never
   pass it. \`verify --ci\` fails while any item is marked, whatever its status. Do not \`split\` a marked item unless the two wordings really are different requests, and tell the user when you do.
11. Never edit .fixledger/ledger.json or LEDGER.md by hand. Use the CLI.`;

export const SKILL_MD = `---
name: fixledger
description: Track every fix the user asks for until a check proves it. Use when the user pastes a feedback or bug list, when you are about to say a requested change is done, or when the repo has a .fixledger directory.
---

# fixledger

${RULES}
`;

export const AGENTS_SNIPPET = `${MARK_START}
## Fix ledger (fixledger)

${RULES}
${MARK_END}
`;

/**
 * @typedef {{path: string, action: 'create'|'append'|'skip', reason: string, content: string}} PlanEntry
 */

/**
 * What `init --agent` would write. Never overwrites: existing files are skipped unless
 * force, and with force the AGENTS.md snippet is appended (user content is never removed).
 * An existing SKILL.md is only replaced with force.
 * @param {string} root @param {{force?: boolean}} opts
 * @returns {PlanEntry[]}
 */
export function planAgentFiles(root, opts = {}) {
  /** @type {PlanEntry[]} */
  const plan = [];
  const skill = path.join(root, SKILL_REL);
  if (!fs.existsSync(skill)) plan.push({ path: SKILL_REL, action: 'create', reason: 'new file', content: SKILL_MD });
  else if (opts.force) plan.push({ path: SKILL_REL, action: 'create', reason: 'exists; replacing because of --force', content: SKILL_MD });
  else plan.push({ path: SKILL_REL, action: 'skip', reason: 'already exists; use --force to replace it', content: SKILL_MD });

  const agents = path.join(root, AGENTS_REL);
  if (!fs.existsSync(agents)) plan.push({ path: AGENTS_REL, action: 'create', reason: 'new file', content: AGENTS_SNIPPET });
  else {
    const existing = fs.readFileSync(agents, 'utf8');
    if (existing.includes(MARK_START)) plan.push({ path: AGENTS_REL, action: 'skip', reason: 'already contains the fixledger section', content: AGENTS_SNIPPET });
    else if (opts.force) plan.push({ path: AGENTS_REL, action: 'append', reason: 'exists; appending the section because of --force (your text is kept)', content: AGENTS_SNIPPET });
    else plan.push({ path: AGENTS_REL, action: 'skip', reason: 'already exists; use --force to append the fixledger section, or paste it yourself', content: AGENTS_SNIPPET });
  }
  return plan;
}

/** @param {string} root @param {PlanEntry[]} plan */
export function applyAgentPlan(root, plan) {
  for (const e of plan) {
    if (e.action === 'skip') continue;
    const abs = path.join(root, e.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (e.action === 'create') atomicWrite(abs, e.content);
    else {
      const existing = fs.readFileSync(abs, 'utf8');
      atomicWrite(abs, `${existing}${existing.endsWith('\n') ? '' : '\n'}\n${e.content}`);
    }
  }
}
