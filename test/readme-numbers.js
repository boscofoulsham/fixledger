// Every measured figure in README.md is produced here, from the current code and the fixture lists (or, for the first
// measurement of each blind set, from test/fixtures/blind-first-measurements.json, which records what an older build did).
// `npm run readme` rewrites the generated blocks; test/readme.test.js fails when the README differs from this output.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluate } from './eval-lib.js';
import { evaluateR2 } from './eval-r2-lib.js';
import { evaluateBlind, evaluateBlind7, evaluateBlind8, evaluateBlind9, evaluateBlind10, evaluateR4, evaluateR5, evaluateR6, evaluateR7, evaluateR8, evaluateR9, evaluateR10, evaluateR11, evaluateBlind11, evaluateR12, evaluateBlind12 } from './eval-r4-lib.js';

const README = fileURLToPath(new URL('../README.md', import.meta.url));
export const BLIND = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/blind-first-measurements.json', import.meta.url)), 'utf8'));

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '0%');
const ofN = (a, b) => `${a} of ${b} (${pct(a, b)})`;
const NM = 'not measured';

/** One column of the table, from whichever evaluator the set uses. */
function column(label, lists, t, kind) {
  if (kind === 'r4') {
    const unflagged = t.junkPlain.length + t.junkTriageUnflagged.length;
    const total = t.requestLines + t.lost.length;
    return {
      label, lists,
      repeats: t.repeats, recall: t.autoCorrect + t.triageHit, merged: t.autoCorrect, listed: t.triageHit,
      silent: t.noCandidate.length, wrong: t.wrongCandidates.length,
      falseMerges: t.autoWrong.length, triage: t.triage, items: t.items,
      later: `${t.triageLater} of ${t.itemsLater}`, chat: t.junkFlagged, requestsFlagged: t.requestsFlagged.length, requests: t.requestLines,
      junk: unflagged, lost: t.lost.length, total,
    };
  }
  if (kind === 'r1') {
    return { label, lists, repeats: t.reRaises, recall: t.inTop3, merged: t.autoCorrect, listed: t.inTop3 - t.autoCorrect, silent: t.missed.length, falseMerges: t.autoWrong.length, triage: t.triaged, items: t.reRaises + t.newItems };
  }
  return {
    label, lists, repeats: t.reraises, recall: t.autoCorrect + t.triageHit, merged: t.autoCorrect, listed: t.triageHit, silent: t.noCandidates.length, falseMerges: t.autoWrong.length,
    triage: t.triageTotal, items: t.items, chat: t.junkTriaged.length, requestsFlagged: t.unsureRequests, requests: t.reraises + t.newItems, junk: t.junk.length, lost: t.hidden.length, total: t.reraises + t.newItems,
  };
}

export function columns() {
  return [
    column('Round 1 lists', '4 lists', evaluate(), 'r1'),
    column('Held-out lists', '2 lists', evaluate({ set: 'h' }), 'r1'),
    column('Round 2 lists', '4 apps x 3 builds', evaluateR2(), 'r2'),
    column('Round 3 lists', '4 apps x 3 builds', evaluateR2({ set: 'r3' }), 'r2'),
    column('Round 4 lists', '4 apps x 3 builds', evaluateR4(), 'r4'),
    column('Round 5 lists', '4 apps x 3 builds', evaluateR5(), 'r4'),
    column('Round 6 lists', '3 apps x 3 builds', evaluateR6(), 'r4'),
    column('Round 7 lists', '3 apps x 3 builds', evaluateR7(), 'r4'),
    column('Round 8 lists', '3 apps x 3 builds', evaluateR8(), 'r4'),
    column('Round 9 lists', '3 apps x 3 builds', evaluateR9(), 'r4'),
    column('Round 10 lists', '3 apps x 3 builds', evaluateR10(), 'r4'),
    column('Round 11 lists', '3 apps x 3 builds', evaluateR11(), 'r4'),
    column('Round 12 lists', '3 apps x 3 builds', evaluateR12(), 'r4'),
  ];
}

export function blindNow() {
  return [
    ['blind1', evaluateBlind()],
    ['blind2', evaluateBlind7()],
    ['blind3', evaluateBlind8()],
    ['blind4', evaluateBlind9()],
    ['blind5', evaluateBlind10()],
    ['blind6', evaluateBlind11()],
    ['blind7', evaluateBlind12()],
  ];
}

const row = (cells) => `| ${cells.join(' | ')} |`;

/** The generated "Matching quality" tables, as Markdown. */
export function renderTables() {
  const cols = columns();
  const head = ['', ...cols.map((c) => `${c.label} (${c.lists}, ${c.repeats} repeats)`)];
  const out = [row(head), row(head.map(() => '---'))];
  const line = (name, f) => out.push(row([name, ...cols.map((c) => f(c) ?? NM)]));
  line('Right item among the top 3 candidates, or merged correctly (recall@3)', (c) => `${ofN(c.recall, c.repeats)}: ${c.merged} merged, ${c.listed} listed`);
  line('Repeats with no candidate at all (a silent duplicate)', (c) => `${c.silent} of ${c.repeats}`);
  line('Merged automatically, and correct', (c) => `${c.merged} of ${c.repeats}`);
  line('False automatic merges', (c) => String(c.falseMerges));
  line('Items sent to triage', (c) => `${c.triage} of ${c.items}`);
  line('Items sent to triage after the first build', (c) => c.later);
  line('Chat lines flagged "is this a request?"', (c) => (c.chat === undefined ? undefined : String(c.chat)));
  line('Real requests flagged "is this a request?"', (c) => (c.requestsFlagged === undefined ? undefined : ofN(c.requestsFlagged, c.requests)));
  line('Junk accepted without triage (a chat or title line added as a plain item, or sitting in triage unflagged)', (c) => (c.junk === undefined ? undefined : `${c.junk} of ${c.items}`));
  line('Requests lost by the parser', (c) => (c.lost === undefined ? undefined : `${c.lost} of ${c.total}`));

  const now = blindNow();
  const b = ['| | Items | Request lines | Repeats: recall@3 | False automatic merges | Junk accepted without triage | Real requests flagged | Requests lost |', row(['---', '---', '---', '---', '---', '---', '---', '---'])];
  for (const [i, s] of BLIND.sets.entries()) {
    const flagged = s.requestsFlagged === null ? NM : ofN(s.requestsFlagged, s.requestLines);
    b.push(row([`${s.label}, first measurement (${s.commit}, never re-run)`, s.items, s.requestLines, `${s.recallMerged + s.recallListed} of ${s.repeats}: ${s.recallMerged} merged, ${s.recallListed} listed`, `${s.falseAutoMerges}${s.falseAutoMergeNote ? ` (${s.falseAutoMergeNote})` : ''}`, ofN(s.junkUnflagged, s.items), flagged, `${s.requestsLost} of ${s.requestLines}${s.requestsMergedAway ? ` (and ${s.requestsMergedAway} request ${s.requestsMergedAway === 1 ? 'line' : 'lines'} merged into another item)` : ''}`]));
    const t = now[i][1];
    const c = column('', '', t, 'r4');
    b.push(row([`${s.label}, current code (tuned: the failures were seen)`, c.items, c.total, `${c.recall} of ${c.repeats}: ${c.merged} merged, ${c.listed} listed`, c.falseMerges, ofN(c.junk, c.items), ofN(c.requestsFlagged, c.requests), `${c.lost} of ${c.total}`]));
  }
  return { main: out.join('\n'), blind: b.join('\n') };
}

/** The sentences with figures in them, generated from the same numbers. */
export function renderNotes() {
  const cols = columns();
  const by = Object.fromEntries(cols.map((c) => [c.label, c]));
  const r5 = by['Round 5 lists'];
  const r7 = by['Round 7 lists'];
  const r8 = by['Round 8 lists'];
  const r9 = by['Round 9 lists'];
  const r10 = by['Round 10 lists'];
  const r11 = by['Round 11 lists'];
  const r12 = by['Round 12 lists'];
  const auto = (c) => `${c.merged} of ${c.repeats}`;
  return [
    `Automatic merging is only for byte-identical sentences under the same heading, so on realistic lists it merges little (${auto(r5)} repeats on the round 5 lists, ${auto(r7)} on the round 7 lists, ${auto(r8)} on the round 8 lists, ${auto(r9)} on the round 9 lists, ${auto(r10)} on the round 10 lists, ${auto(r11)} on the round 11 lists, ${auto(r12)} on the round 12 lists).`,
    `Nearly every repeat is therefore a decision: after the first build, ${r5.later} items on the round 5 lists went to triage, ${r7.later} on the round 7 lists, ${r8.later} on the round 8 lists and ${r9.later} on the round 9 lists ${r10.later} on the round 10 lists and ${r11.later} on the round 11 lists and ${r12.later} on the round 12 lists (the "after the first build" row).`,
  ].join(' ');
}

const BLOCKS = [
  ['tables', () => { const t = renderTables(); return `Measured by the current code on the labelled lists:\n\n${t.main}\n\nThe blind sets, first measured once with the build named, and again with the current code (the second line of each pair is tuned, so it is not blind):\n\n${t.blind}`; }],
  ['notes', renderNotes],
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
