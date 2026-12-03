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

export const RULES = `Every fix the user asks for is tracked in .fixledger/ledger.json. Follow these steps:

1. Before you say anything is done, make sure each item has a check:
   \`fixledger check FB-007 --cmd "npm test -- --grep star"\`
   or \`--grep "src/**/*.tsx" --contains "Save"\`, \`--http URL --expect-status 200\`.
   Run it with \`--try\` first. A check that already passes before your change proves nothing.
2. Implement the change.
3. Only then run \`fixledger claim FB-007 --note "what you changed"\`.
4. Run \`fixledger verify\` before telling the user you are finished. Report its summary as it is:
   items that fail, regressed, or are claimed without a check are NOT done.
5. Never edit .fixledger/ledger.json or LEDGER.md by hand. Use the CLI.
6. When the user pastes a new feedback list, run \`fixledger add\` (use \`--dry-run\` first) rather than
   re-implementing items by hand. It flags items the user has raised before.`;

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
