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
2. The parser never drops a line it is unsure about. Such a line is added with a "?" and the question
   "is this a request?" and its original text (a quoted email line, a "works now" note, a short ALL-CAPS
   line, a chat header, "detail or separate request?" for lines under a request, "a short line above a list"). Greetings, titles, sign-offs and "X works now" lines that slip through are junk:
   \`fixledger remove FB-031 --reason "not a request"\`. A line that is a request stays:
   \`fixledger new FB-031\`. Never link or claim junk. \`add\` also lists every skipped line with its reason:
   read that list once; a request in it should be added by hand. Lines under a confirmation heading ("Fixed:",
   "Done", "Working now:", "Sorted") and ~~struck-through~~ lines are never items, re-raises or regressions: \`add\`
   lists them as "confirmed working" with the matching item id, and no status changes. \`remove\` refuses an item that has detail
   lines (sub-items) unless you pass \`--force\`: read them first, because they can be requests. A numbered
   section is a tag only when each line under it is a full request; a line that reads as a request is never turned
   into a tag.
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
   \`fixledger link\`. Only the same sentence is merged automatically: the same words in the same order, ignoring
   case, spacing, accents and plain punctuation (. , ; : ! ? quotes). Every symbol, emoji, digit and currency sign
   counts, so "+" and "-", a thumbs-up and a thumbs-down, "10%" and "£10" are different requests, and the same
   line under a different heading ("iPhone" and "Android") is a different request too (candidates say "same text,
   different section"). Every other plausible repeat is added with a "?" and candidates for you to decide.
   A line of praise about a verified item ("dark mode 😍😍", "paid ✅") is listed as "confirmed working"; if one
   is added as an item instead, remove it, and never link it: \`link\` onto a verified item marks it regressed.
   If a merge was wrong (by \`add\` or \`link\`), undo it: \`fixledger split FB-007 "<the merged wording>"\` makes
   that wording its own item again, restores FB-007, and later pastes of it will not merge into FB-007.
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
