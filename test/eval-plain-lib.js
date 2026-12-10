// Replays the converted lists (test/fixtures/plain/<set>/<app><build>.spec) through parseList and addItems.
//
// The lists are the labelled lists of earlier review rounds with everything that is not a request taken out: the messy text
// (chat headers, greetings, quotes, confirmations, form metadata) is what the coding agent now converts before `add`, so the
// tool is measured on what it is given. A request line keeps the tester's wording. Spec lines end with "  ## LABEL":
//   N:key       a new request          R:key   a repeat of key          S:key>old   a new request that supersedes old
//   H           a "## Section" heading
// An oracle decides every triage item the way a careful agent would: link when the right item is a candidate, otherwise new.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emptyLedger } from '../src/ledger.js';
import { addItems, confirmNew, linkItems, supersede } from '../src/ops.js';
import { parseList } from '../src/parser.js';

const root = (d) => fileURLToPath(new URL(`./fixtures/plain/${d}/`, import.meta.url));
/** The converted sets: [name, directory, apps]. r4 to r13 are the reviewers' natural lists, b1 to b7 the blind sets, e10 to e13 the edge subsets. */
export const SETS = {
  r4: ['r4', ['pb', 'lk', 'td', 'gm']],
  r5: ['r5', ['qb', 'fl', 'hs', 'sm']],
  r6: ['r6', ['ch', 'ka', 'tr']],
  r7: ['r7', ['tp', 'pl', 'gs']],
  r8: ['r8', ['kb', 'ft', 'pw']],
  r9: ['r9', ['lc', 'gr', 'sm']],
  r10: ['r10', ['kb', 'fl', 'ps']],
  r11: ['r11', ['sp', 'pt', 'rh']],
  r12: ['r12', ['km', 'sl', 'mo']],
  r13: ['r13', ['lw', 'cs', 'pp']],
  b1: ['b1', ['bk', 'gw']],
  b2: ['b2', ['cl', 'rk']],
  b3: ['b3', ['sk', 'mb']],
  b4: ['b4', ['tk', 'ls']],
  b5: ['b5', ['pd', 'cl']],
  b6: ['b6', ['tw', 'pl', 'fw']],
  b7: ['b7', ['lk', 'qp', 'rv']],
  e10: ['e10', ['ea', 'eb']],
  e11: ['e11', ['ex', 'ey']],
  e12: ['e12', ['ez', 'ew']],
  e13: ['e13', ['ex', 'ey']],
};
export const NATURAL = ['r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13'];

/** @param {string} dir @param {string} name e.g. "pb1" */
export function readPlain(dir, name) {
  const raw = fs.readFileSync(`${root(dir)}${name}.spec`, 'utf8').replace(/\n$/, '').split('\n');
  const lines = raw.map((l) => {
    const i = l.lastIndexOf('  ## ');
    const label = i >= 0 ? l.slice(i + 5).trim() : '?';
    const [kind, rest] = label.split(':');
    let key = rest;
    let old;
    if (kind === 'S' && rest) [key, old] = rest.split('>');
    return { content: i >= 0 ? l.slice(0, i) : l, kind, key, old };
  });
  return { text: `${lines.map((l) => l.content).join('\n')}\n`, lines };
}

/** @param {string} set a key of SETS */
export function evaluatePlain(set) {
  const [dir, apps] = SETS[set];
  const t = { set, items: 0, requestLines: 0, lost: [], repeats: 0, autoCorrect: 0, autoWrong: [], triageHit: 0, rank1: 0, noCandidate: [], wrongCandidates: [], triage: 0, triageLater: 0, itemsLater: 0, merged: 0, docs: {} };
  for (const app of apps) {
    const doc = emptyLedger();
    /** @type {Map<string, Set<string>>} */
    const keyIds = new Map();
    for (const b of [1, 2, 3]) {
      const name = `${app}${b}`;
      if (!fs.existsSync(`${root(dir)}${name}.spec`)) continue;
      const { text, lines } = readPlain(dir, name);
      const parsed = parseList(text);
      const at = `2026-12-0${b}T10:00:00Z`;
      const { outcomes } = addItems(doc, parsed.items, { source: `${name}.txt`, at, rawText: text, trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings } });
      const byLine = new Map(parsed.items.map((p, i) => [p.line, outcomes[i]]));
      const decisions = [];
      const closers = [];
      lines.forEach((L, idx) => {
        if (L.kind === 'H') return;
        t.requestLines += 1;
        const out = byLine.get(idx + 1);
        if (!out) {
          t.lost.push(`${name}:${idx + 1} ${L.content}`);
          return;
        }
        t.items += 1;
        if (out.action === 'needs-triage') {
          t.triage += 1;
          if (b > 1) t.triageLater += 1;
        }
        if (b > 1) t.itemsLater += 1;
        if (out.action === 'merged') t.merged += 1;
        if (L.kind === 'R') {
          t.repeats += 1;
          const targets = keyIds.get(L.key) ?? new Set();
          if (out.action === 're-raised' || out.action === 'merged') {
            if (targets.has(out.id)) t.autoCorrect += 1;
            else t.autoWrong.push(`${name}:${idx + 1} ${L.content} -> ${out.id}`);
          } else if (out.action === 'needs-triage') {
            const ids = out.candidates.map((c) => c.id);
            const right = ids.find((c) => targets.has(c));
            if (right) {
              t.triageHit += 1;
              if (ids[0] === right) t.rank1 += 1;
              decisions.push(['link', out.id, right]);
            } else {
              (ids.length ? t.wrongCandidates : t.noCandidate).push(`${name}:${idx + 1} ${L.content}`);
              decisions.push(['new', out.id]);
              targets.add(out.id);
              keyIds.set(L.key, targets);
            }
          } else {
            t.noCandidate.push(`${name}:${idx + 1} ${L.content}`);
            targets.add(out.id);
            keyIds.set(L.key, targets);
          }
          return;
        }
        // N and S: a new request. A false automatic merge is a failure.
        if (out.action === 're-raised' || out.action === 'merged') t.autoWrong.push(`${name}:${idx + 1} NEW ${L.content} -> ${out.id}`);
        else if (out.action === 'needs-triage') decisions.push(['new', out.id]);
        if (L.key) keyIds.set(L.key, new Set([out.id]));
        const oldId = L.old ? [...(keyIds.get(L.old) ?? [])][0] : undefined;
        if (L.kind === 'S' && oldId) closers.push([out.id, oldId]);
      });
      for (const [what, a, c] of decisions) {
        if (what === 'new') confirmNew(doc, a, at);
        else linkItems(doc, a, c, at);
      }
      for (const [a, c] of closers) supersede(doc, a, c, at);
    }
    t.docs[app] = doc;
  }
  t.recallAt3 = t.repeats ? (t.autoCorrect + t.triageHit) / t.repeats : 1;
  return t;
}
