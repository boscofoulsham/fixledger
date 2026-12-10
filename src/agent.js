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

export const SKILL_REL = '.claude/skills/fixledger/SKILL.md';
export const AGENTS_REL = 'AGENTS.md';
export const MARK_START = '<!-- fixledger:start -->';
export const MARK_END = '<!-- fixledger:end -->';

export const RULES = `Every fix the user asks for is tracked in .fixledger/ledger.json. The commands below are written as
\`fixledger ...\`; if it is not installed globally, run \`npx fixledger ...\` instead (same arguments).

1. When the user pastes a feedback list: first run \`fixledger verify\` if the ledger already has checks,
   so a regression is recorded as one before the new list changes anything. Then NEVER pass the pasted
   text through a shell: quotes, \`$\` and backticks in it would be changed or executed (a backticked word
   runs as a command). Write the list to a NEW file with your file-writing tool, for example
   \`.fixledger/inbox/<date>-<n>.txt\` (a different name for each paste; the inbox is git-ignored), then run
   \`fixledger add .fixledger/inbox/<date>-<n>.txt\`. Add \`--dry-run\` first if unsure. If you have no file tool
   and must use a shell, use a quoted heredoc, with the delimiter on a line of its own:
   \`cat <<'FIXLEDGER_EOF' | fixledger add -\` ... \`FIXLEDGER_EOF\`. A paste that is byte-identical to one imported earlier the same day is skipped (
   \`add\` says "byte-identical"); anything else is processed, so a list sent again later, with "Still broken:" above
   it, or with ticks changed, records its items as raised again. Use \`--reimport\` only when the user really sent the same text again.
2. Nothing the user pasted is dropped without a trace: each line becomes an item (possibly flagged "?"), a repeat of an
   item, a confirmation note on the item it is about, or an entry under "Lines that did not become items" in
   LEDGER.md (greetings, headings, separators, chat system lines such as "You sent" or "Liked a message", sign-offs,
   table header rows). \`add\` also prints each skipped line with its reason: read that list once; a request in it
   should be added by hand. A line is an unflagged item only when it clearly reads as a request or a problem. A name,
   a title, a reply, a bare remark or a short phrase with no verb in it is added with a "?" and the question "is this a
   request?" with its original text. Such lines that are junk: \`fixledger remove FB-031 --reason "not a request"\`; a line
   that is a request stays: \`fixledger new FB-031\`. Never link or claim junk. \`--owner <name>\` (or "owner" in
   config.json) skips the acknowledgements the list owner sent in a chat ("thanks", "on it", "fixed in build 14"; WhatsApp,
   \`[hh:mm] name: text\`, or the header line above a message in Teams, Slack and Discord; the name must match the whole name (capitals do not matter)), up to
   the next line that looks like any header, recognised or not, or a blank line; any other line from the owner is an item
   flagged "from the list owner — request?". One gate decides every line that would stop being an item (a confirmation under
   any heading, a sign-off, a greeting, a title, a heading, the owner's reply): a line stops being an item only when the
   whole line matches a narrow shape for its class and nothing is left over; a title is "<App> build 4 feedback" and nothing
   after it, a heading is a tag only when it is a short noun phrase with no verb or number, and a line with a sign of a
   problem, or thanks or cheers after a sentence that reads as a problem ("The logo is blurry, thanks"), stays an item,
   flagged at most. Never \`remove\` an item that has such a sign in it unless a person says it is not a
   request. If every line of a paste is skipped, \`add\` still records them (as typed) and exits 2: read them. A heading opens a confirmation block only when the whole heading is a completion phrase ("Fixed:", "Fixed in 1.3:", "Done:", "Fixed for me:", "Confirmed fixed:", "These work now:"); "Fixed in 1.5 but still happening for me:" or any heading with a contrast or a problem word is a problem heading, and its lines are items or re-raises. A line under "Fixed:", "Done" or a tick heading is a confirmation only if
   it is the same sentence as an item already in the ledger (its text or an alias; list marker, capitals, trailing
   punctuation and emoji do not matter) or a bare "fixed" or "works" reply, with nothing else in it; every other line there is kept
   as an item flagged "under Fixed: — confirmation or still a problem?", and the block ends at any blank line, heading-like
   line, line that starts with a negation or status word, or change of chat sender. Elsewhere a line is taken as a confirmation
   ("works now", praise, a struck-through line) only when it has no sign of a problem: any negation, "now",
   "still", "again", "twice", "wrong", "broken", "bug", "error", "crash", "missing", a count with "x" or "times", a
   question mark or a request verb makes it a request or a flagged item instead. CSV is read only when asked: a .csv or .tsv file, add --csv, or a tab-separated paste; a plain paste that merely looks like CSV is read
   line by line (a hint is printed). In table mode a column is metadata only if every non-empty value has a strict format (email, date or
   time, number or rating, URL, version, id); every other free-text column is items, one per answer (the question is kept as its detail),
   whatever the question says; identical answers in a column are one item with a count. A row is closed only if the WHOLE status cell is
   a closed word (Done, Closed, Fixed, Resolved, Completed, Won't fix, Duplicate); "Done - not for me" is an item flagged with the status
   text. A closed row is noted "closed in tracker (<status>)", never "confirmed working". Email addresses are masked (a***@example.com)
   everywhere. Metadata fields (Device:, OS:, Build:), App Store Connect feedback metadata (also "Feedback from Name (email)"), Telegram
   [In reply to] and [Forwarded from] lines and Slack thread lines are skipped with a reason, as are tester remarks with nothing to act
   on ("Nothing went wrong", "Not tested yet", "All good"). An unmarked line under "On ... wrote:" or in a forwarded body is new content
   and is never skipped for matching a tracked item; a quote (">") of a tracked item followed by "still happening" raises that item again. A confirmation is written to the
   history of the item it matches, with the line as typed, and no status changes; \`remove\` refuses an item that has
   detail lines (sub-items) unless you pass \`--force\`: read them first, because they can be requests. A numbered section
   is a tag only when each line under it is a full request; a heading that says something (a verb, a number: "Checkout takes 40 seconds") is an item, and a line that reads as a request is never turned into a tag.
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
   \`fixledger link\`. Only the same sentence is merged automatically: byte-identical after trimming the line and a
   leading list marker (- * • 1.), and under the same section context (the same place headings; generic headings such as
   "Still broken" do not count, and a short line above a list that the parser flagged as a probable heading does). Nothing
   is folded: case, punctuation, accents, spacing, symbols, emoji and digits all count, so "the ? icon" and "the ! icon",
   "To Buy" and "To buy", "+" and "-", and "10%" and "£10" are different requests. The same line under a different
   heading ("iPhone" and "Android"), or under none, is a candidate that says "same text, different section". Every
   other plausible repeat is added with a "?" and candidates for you to decide, so expect a lot of triage: that is by design.
   \`verify --ci\` fails while any item waits for triage. A line of praise that is added as an item instead of a
   confirmation note: remove it, and never link it, because \`link\` onto a verified item marks it regressed. If a merge was wrong (by \`add\` or \`link\`),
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
   again after it was verified is "regressed (reported)": \`verify\` runs its check, and if the check
   fails it is a real regression to fix. An item raised again stays open until you claim it again.
10. An item marked \`*\` was raised again while its check passed (or the claim had not been verified),
   so the check may be testing the wrong thing. Strengthen it with \`fixledger check FB-007 ... --force\`
   (or \`--add\`). Only the user clears the marker (\`check FB-007 --confirm\`); never run \`--confirm\`.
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
