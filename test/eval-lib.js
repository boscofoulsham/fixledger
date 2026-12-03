// Replays the five reviewer lists through addItems and measures matching quality against hand labels.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emptyLedger } from '../src/ledger.js';
import { addItems, confirmNew, linkItems } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const allLabels = JSON.parse(fs.readFileSync(`${dir}labels.json`, 'utf8')).reRaises;
const heldOutLabels = JSON.parse(fs.readFileSync(`${dir}heldout-labels.json`, 'utf8')).reRaises;
export const readList = (n, set = 'b') => fs.readFileSync(`${dir}${set}${n}.txt`, 'utf8');

/**
 * @param {{autoThreshold?: number, triageThreshold?: number, builds?: number[], set?: string}} [opts] set: 'b' (reviewer lists) or 'h' (held out)
 */
export function evaluate(opts = {}) {
  const set = opts.set ?? 'b';
  const labels = set === 'h' ? heldOutLabels : allLabels;
  const doc = emptyLedger();
  /** key "bN.K" -> ledger id of the item that request ended up in */
  const idOf = {};
  const m = { reRaises: 0, autoCorrect: 0, autoWrong: [], inTop3: 0, missed: [], triaged: 0, triagedNew: 0, newItems: 0, autoNew: 0, rows: [] };
  for (const n of opts.builds ?? (set === 'h' ? [1, 2] : [1, 2, 3, 4])) {
    const parsed = parseFeedback(readList(n, set));
    // The round 1 labels pre-date the round 4 hard rule: a ticked line that is not a plain confirmation is now
    // kept (flagged) instead of dropped. The labels call it chat, so it is left out of the labelled replay.
    // Likewise a short plain line above a list ("Home screen"), which was a tag then, is now an item flagged "a heading, or a request?".
    parsed.items = parsed.items.filter((i) => !(i.unsure && /^(?:ticked in the paste|a short line above a list)/.test(i.unsure)));
    const at = `2026-12-0${n}T10:00:00Z`;
    const { outcomes } = addItems(doc, parsed.items, { source: `${set}${n}.txt`, at, ...opts });
    // resolve with the labels, the way a careful agent would
    const pendingLinks = [];
    outcomes.forEach((o, i) => {
      const key = `${set}${n}.${i + 1}`;
      const truth = labels[key];
      const truthId = truth ? idOf[truth] : undefined;
      if (truth) m.reRaises += 1;
      else m.newItems += 1;
      if (o.action === 're-raised') {
        idOf[key] = o.id;
        if (truth && o.id === truthId) {
          m.autoCorrect += 1;
          m.inTop3 += 1;
          m.rows.push({ key, kind: 'auto-correct', text: o.text });
        } else {
          m.autoWrong.push({ key, text: o.text, got: o.id, matched: o.matchedText, truth });
        }
      } else if (o.action === 'needs-triage') {
        m.triaged += 1;
        idOf[key] = o.id;
        if (truth) {
          const hit = o.candidates.findIndex((c) => c.id === truthId);
          if (hit >= 0) {
            m.inTop3 += 1;
            m.rows.push({ key, kind: `triage-rank-${hit + 1}`, text: o.text, score: o.candidates[hit].score });
            pendingLinks.push([o.id, truthId, key]);
          } else {
            m.missed.push({ key, text: o.text, truth, candidates: o.candidates.map((c) => `${c.id} ${c.score} ${c.text}`) });
            pendingLinks.push([o.id, null, key]);
          }
        } else {
          m.triagedNew += 1;
          pendingLinks.push([o.id, null, key]);
        }
      } else if (o.action === 'added') {
        idOf[key] = o.id;
        if (truth) m.missed.push({ key, text: o.text, truth, candidates: [] });
        else m.autoNew += 1;
      } else if (o.action === 'merged') {
        idOf[key] = o.id;
      }
    });
    for (const [id, target, key] of pendingLinks) {
      if (target) {
        linkItems(doc, id, target, at);
        idOf[key] = target;
      } else confirmNew(doc, id, at);
    }
  }
  m.recallAt3 = m.reRaises ? m.inTop3 / m.reRaises : 0;
  m.autoRecall = m.reRaises ? m.autoCorrect / m.reRaises : 0;
  const autoTotal = m.autoCorrect + m.autoWrong.length;
  m.autoPrecision = autoTotal ? m.autoCorrect / autoTotal : 1;
  m.falseMerges = m.autoWrong.length;
  m.doc = doc;
  return m;
}

export { allLabels as labels };
