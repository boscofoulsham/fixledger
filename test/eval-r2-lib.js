// Replays the round 2 reviewer's labelled lists (4 invented apps x 3 builds, test/fixtures/r2/*.spec)
// through addItems with an oracle triager, the way a careful agent would: link when the right item is
// among the candidates, new otherwise, remove for parse junk.
// Spec lines end with "## LABEL": J junk, H heading, D detail, N:key new request, R:key re-raise of key.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emptyLedger } from '../src/ledger.js';
import { addItems, confirmNew, linkItems, removeItems } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';

const dirs = { r2: fileURLToPath(new URL('./fixtures/r2/', import.meta.url)), r3: fileURLToPath(new URL('./fixtures/r3/', import.meta.url)) };
let dir = dirs.r2;
const LBL = /^(.*?)\s+## ([JDHNRW](?::[\w-]+)?)\s*$/;
export const APPS = ['tw', 'pl', 'kd', 'st'];
export const APPS_R3 = ['br', 'qs', 'th', 'iw'];
const CRLF = new Set(['kd2', 'th2']);

/** @param {string} name e.g. "tw1" @returns {{text: string, labels: (string|null)[]}} */
export function readSpec(name, set = 'r2') {
  dir = dirs[set];
  const lines = fs.readFileSync(`${dir}${name}.spec`, 'utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const labels = [];
  const text = [];
  for (const l of lines) {
    const m = l.match(LBL);
    if (m) {
      text.push(m[1]);
      labels.push(m[2]);
    } else {
      text.push(l);
      labels.push(null);
    }
  }
  const eol = CRLF.has(name) ? '\r\n' : '\n';
  return { text: text.join(eol) + eol, labels, lines: text };
}

/** @param {{apps?: string[], opts?: object}} [o] */
export function evaluateR2(o = {}) {
  const set = o.set ?? 'r2';
  const t = { set, junkTriaged: [], unsureRequests: 0, items: 0, newItems: 0, reraises: 0, autoCorrect: 0, autoWrong: [], triageHit: 0, rank1: 0, miss: [], noCandidates: [], junk: [], hidden: [], newToTriage: 0, triageTotal: 0, docs: {}, byBuild: { 1: [0, 0], 2: [0, 0], 3: [0, 0] } };
  for (const app of o.apps ?? (set === 'r3' ? APPS_R3 : APPS)) {
    const doc = emptyLedger();
    const keyIds = new Map();
    for (const b of [1, 2, 3]) {
      const name = `${app}${b}`;
      const { text, labels, lines } = readSpec(name, set);
      const parsed = parseFeedback(text);
      const at = `2026-12-0${b}T10:00:00Z`;
      const { outcomes } = addItems(doc, parsed.items, { source: 'feedback.txt', at, ...o.opts });
      const seen = new Set();
      const links = [];
      parsed.items.forEach((p, i) => {
        const out = outcomes[i];
        seen.add(p.line);
        const lab = labels[p.line - 1] ?? 'J?';
        const [kind, key] = lab.split(':');
        // a line under a bare "Done" heading that matched a ledger item is a confirmation: not an item. For a request that is a lost request.
        if (out.action === 'confirmed') {
          if (!['J', 'H', 'D', 'J?'].includes(kind)) t.hidden.push(`${name}:${p.line} [${lab}] "${p.text}" (confirmed)`);
          return;
        }
        if (out.unsure && !['J', 'H', 'D', 'J?'].includes(kind)) t.unsureRequests += 1;
        t.items += 1;
        t.byBuild[b][0] += 1;
        if (out.action === 'needs-triage') {
          t.triageTotal += 1;
          t.byBuild[b][1] += 1;
        }
        if (['J', 'H', 'D', 'J?'].includes(kind)) {
          if (out.action === 'needs-triage' && out.unsure) t.junkTriaged.push(`${name}:${p.line} [${kind}] "${p.text}" (${out.unsure})`);
          else t.junk.push(`${name}:${p.line} [${kind}] "${p.text}" -> ${out.action}`);
          if (out.action === 're-raised') t.autoWrong.push(`${name}:${p.line} JUNK "${p.text}" merged into ${out.id}`);
          else if (out.action === 'added' || out.action === 'needs-triage') links.push(['remove', out.id]);
          return;
        }
        if (kind === 'N') {
          t.newItems += 1;
          if (out.action === 're-raised' || out.action === 'merged') {
            t.autoWrong.push(`${name}:${p.line} NEW "${p.text}" merged into ${out.id} "${out.matchedText ?? ''}" (score ${out.score})`);
            keyIds.set(key, new Set([out.id]));
            return;
          }
          if (out.action === 'needs-triage') {
            t.newToTriage += 1;
            links.push(['new', out.id]);
          }
          keyIds.set(key, new Set([out.id]));
          return;
        }
        // R
        t.reraises += 1;
        const targets = keyIds.get(key);
        if (!targets) throw new Error(`unknown key ${key} in ${name}`);
        if (out.action === 're-raised' || out.action === 'merged') {
          if (targets.has(out.id)) t.autoCorrect += 1;
          else t.autoWrong.push(`${name}:${p.line} RE(${key}) "${p.text}" merged into WRONG ${out.id} "${out.matchedText}"`);
          return;
        }
        if (out.action === 'needs-triage') {
          const idx = out.candidates.findIndex((c) => targets.has(c.id));
          if (idx >= 0) {
            t.triageHit += 1;
            if (idx === 0) t.rank1 += 1;
            links.push(['link', out.id, out.candidates[idx].id]);
            return;
          }
          if (!out.candidates.length) t.noCandidates.push(`${name}:${p.line} (${key}) "${p.text}"; wanted ${[...targets].join(',')}`);
          t.miss.push(`${name}:${p.line} (${key}) "${p.text}" -> candidates ${out.candidates.map((c) => `${c.id}(${c.score})`).join(' ')}; wanted ${[...targets].join(',')}`);
          links.push(['new', out.id]);
          targets.add(out.id);
          return;
        }
        t.noCandidates.push(`${name}:${p.line} (${key}) "${p.text}"; wanted ${[...targets].join(',')}`);
        t.miss.push(`${name}:${p.line} (${key}) "${p.text}" -> NO candidates; wanted ${[...targets].join(',')}`);
        targets.add(out.id);
      });
      labels.forEach((lab, i) => {
        if (!lab) return;
        const kind = lab.split(':')[0];
        if ((kind === 'N' || kind === 'R') && !seen.has(i + 1)) t.hidden.push(`${name}:${i + 1} [${lab}] "${lines[i]}"`);
      });
      for (const [what, a, bId] of links) {
        if (what === 'remove') removeItems(doc, [a], { at, reason: 'parse junk' });
        else if (what === 'new') confirmNew(doc, a, at);
        else linkItems(doc, a, bId, at);
      }
    }
    t.docs[app] = doc;
  }
  t.recallAt3 = t.reraises ? (t.autoCorrect + t.triageHit) / t.reraises : 0;
  t.noCandidateRate = t.reraises ? t.noCandidates.length / t.reraises : 0;
  return t;
}

/** Parse a labelled spec of one messy list; returns what became items against what should not have. */
export function junkCheck(name, set = 'r2') {
  const { text, labels, lines } = readSpec(name, set);
  const parsed = parseFeedback(text);
  const got = new Set(parsed.items.filter((p) => !p.unsure).map((p) => p.line));
  const gotAny = new Set(parsed.items.map((p) => p.line));
  const junkAsItems = [];
  const hidden = [];
  labels.forEach((lab, i) => {
    if (!lab) return;
    const kind = lab.split(':')[0];
    if (['J', 'H', 'D'].includes(kind) && got.has(i + 1)) junkAsItems.push(lines[i]);
    if (kind === 'N' && !gotAny.has(i + 1)) hidden.push(lines[i]);
  });
  return { junkAsItems, hidden, items: parsed.items.length };
}
