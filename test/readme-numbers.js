// Every measured figure in README.md is produced here, from the current code and the plain-list fixtures in
// test/fixtures/plain. `npm run readme` rewrites the generated blocks; test/readme.test.js fails when the README differs.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NATURAL, SETS, evaluatePlain } from './eval-plain-lib.js';
import { inPasteRule } from '../src/ops.js';
import { PASTED_PATTERNS } from '../src/parser.js';
import { closedRule } from '../src/tables.js';

const README = fileURLToPath(new URL('../README.md', import.meta.url));

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '0%');
const ofN = (a, b) => `${a} of ${b} (${pct(a, b)})`;
const row = (cells) => `| ${cells.join(' | ')} |`;

const LABELS = { b: 'Blind set', e: 'Edge set', r: 'Round' };
const label = (set) => (set.startsWith('r') ? `Round ${set.slice(1)} lists` : `${LABELS[set[0]]} ${set.slice(1)}`);

/** The numbers of one set, or of several summed. @param {string[]} sets */
export function measure(sets) {
  const ts = sets.map((s) => evaluatePlain(s));
  const sum = (f) => ts.reduce((n, t) => n + f(t), 0);
  return {
    requests: sum((t) => t.requestLines),
    lost: sum((t) => t.lost.length),
    repeats: sum((t) => t.repeats),
    merged: sum((t) => t.autoCorrect),
    listed: sum((t) => t.triageHit),
    silent: sum((t) => t.noCandidate.length),
    falseMerges: sum((t) => t.autoWrong.length),
    triage: sum((t) => t.triage),
    items: sum((t) => t.items),
    later: sum((t) => t.triageLater),
    itemsLater: sum((t) => t.itemsLater),
  };
}

const HEAD = ['', 'Requests', 'Requests lost', 'Repeats', 'Right item merged or among the top 3 (recall@3)', 'Silent duplicates (no candidate)', 'False automatic merges', 'Sent to triage', 'Sent to triage after the first build'];
const cells = (name, m) => [name, String(m.requests), `${m.lost} of ${m.requests}`, String(m.repeats), `${ofN(m.merged + m.listed, m.repeats)}: ${m.merged} merged, ${m.listed} listed`, `${m.silent} of ${m.repeats}`, String(m.falseMerges), ofN(m.triage, m.items), `${m.later} of ${m.itemsLater}`];

/** The generated table, as Markdown. */
export function renderTables() {
  const out = [row(HEAD), row(HEAD.map(() => '---'))];
  for (const s of NATURAL) out.push(row(cells(label(s), measure([s]))));
  out.push(row(cells('**All round lists**', measure(NATURAL))));
  for (const s of Object.keys(SETS).filter((k) => !NATURAL.includes(k))) out.push(row(cells(label(s), measure([s]))));
  return out.join('\n');
}

/** The sentences with figures in them, generated from the same numbers. */
export function renderNotes() {
  const all = measure(NATURAL);
  return `Across the ${NATURAL.length} round lists (${all.requests} requests), ${all.lost} were lost, ${all.falseMerges} merged into the wrong item, the right item was merged or among the top 3 candidates for ${all.merged + all.listed} of ${all.repeats} repeats (${pct(all.merged + all.listed, all.repeats)}), and ${all.later} of ${all.itemsLater} items (${pct(all.later, all.itemsLater)}) added after the first build of an app went to triage.`;
}

const BLOCKS = [
  ['tables', () => `Measured by the current code on plain lists, one request per line (the labelled lists of earlier review rounds with the chat, e-mail and form text taken out, the tester's wording kept). Triage decisions are made by a script that links when the right item is a candidate and otherwise marks the item new, as a careful agent would:\n\n${renderTables()}`],
  ['notes', renderNotes],
  ['pasted', () => `If a line matches one of these layouts, it is still added, and \`add\` prints one warning saying the conversion step was skipped (a pasted chat, ticket or e-mail that uses none of them gets no warning):\n\n${PASTED_PATTERNS.map(([d]) => `- ${d}`).join('\n')}`],
  ['inpaste', inPasteRule],
  ['closed', () => `A row whose status cell is ${closedRule()}.`],
];

const re = (name) => new RegExp(`(<!-- generated:${name} -->\\n)[\\s\\S]*?(<!-- /generated:${name} -->)`);

/** README text with every generated block replaced by fresh output. @param {string} text */
export function regenerate(text) {
  let out = text;
  for (const [name, fn] of BLOCKS) {
    if (!re(name).test(out)) throw new Error(`README has no generated:${name} block`);
    const body = fn();
    out = out.replace(re(name), (_, a, b) => `${a}${body}\n${b}`);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--write')) {
  fs.writeFileSync(README, regenerate(fs.readFileSync(README, 'utf8')));
  process.stdout.write('README.md regenerated\n');
}
