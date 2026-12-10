// Replays the round 4 reviewer's labelled lists (4 invented apps x 3 builds, test/fixtures/r4/specs/*.spec) and
// two lists of mine in new formats (m7 Teams paste, m8 voice-note transcript) through the parser and addItems.
// Spec lines end with "  ## LABEL":
//   B blank   J junk (chat, header, system line)   C confirmation   Q quoted email line   K section label   D detail
//   N:key new request   NS:key new request under a section label   R:key / RS:key repeat of key
//   S:key>old supersedes old   W:old withdraws old
// An oracle decides every triage item the way a careful agent would: link when the right item is a candidate,
// otherwise new; remove for junk.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emptyLedger } from '../src/ledger.js';
import { addItems, confirmNew, linkItems, removeItems, supersede, withdraw } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';

const DIR = fileURLToPath(new URL('./fixtures/r4/specs/', import.meta.url));
export const DIR_R5 = fileURLToPath(new URL('./fixtures/r5/specs/', import.meta.url));
export const APPS_R4 = ['pb', 'lk', 'td', 'gm'];
export const MESSY_R4 = ['m7', 'm8'];
export const APPS_R5 = ['qb', 'fl', 'hs', 'sm'];
export const DIR_R6 = fileURLToPath(new URL('./fixtures/r6/specs/', import.meta.url));
export const APPS_R6 = ['ch', 'ka', 'tr'];
// the blind set: written and measured once before the round 6 changes (test/fixtures/r6b)
export const DIR_BLIND = fileURLToPath(new URL('./fixtures/r6b/specs/', import.meta.url));
export const APPS_BLIND = ['bk', 'gw'];
export const DIR_R7 = fileURLToPath(new URL('./fixtures/r7/specs/', import.meta.url));
export const APPS_R7 = ['tp', 'pl', 'gs'];
// the round 7 blind set: written and measured once before the round 7 changes (test/fixtures/r7b)
export const DIR_BLIND7 = fileURLToPath(new URL('./fixtures/r7b/specs/', import.meta.url));
export const APPS_BLIND7 = ['cl', 'rk'];
const REQUEST = /^(N|NS|R|RS|S|W)$/;

/** Cells of one CSV row (double quotes group a comma). @param {string} line */
function csvCells(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (const c of line) {
    if (c === '"') q = !q;
    else if (c === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** @param {string} name e.g. "pb1" */
export function readR4(name, dir = DIR) {
  const raw = fs.readFileSync(`${dir}${name}.spec`, 'utf8').replace(/\n$/, '').split('\n');
  const lines = raw.map((l) => {
    const i = l.lastIndexOf('  ## ');
    // "@cK" after a form row's label: the request is in the Kth cell of the row (round 10)
    const colM = i >= 0 ? l.slice(i + 5).match(/@c(\d+)/) : null;
    const label = i >= 0 ? l.slice(i + 5).trim().replace(/@c\d+/, '').replace(/@e$/, '') : '?';
    const one = (lab) => {
      const [kind, rest] = lab.split(':');
      let key = rest;
      let old;
      if (kind === 'S' && rest) [key, old] = rest.split('>');
      if (kind === 'W') {
        old = rest;
        key = undefined;
      }
      return { kind, key, old };
    };
    // round 11: "N:key~snippet || D~snippet || J~snippet" labels several cells of one row; each names the text that holds it
    const multi = label.includes('~') || label.includes(' || ');
    const subs = multi
      ? label.split(' || ').map((part) => {
          const [lab, snippet] = part.split('~');
          return { ...one(lab.trim()), snippet: snippet?.trim() };
        })
      : undefined;
    const first = subs ? subs[0] : one(label);
    return { content: label === 'B' ? '' : i >= 0 ? l.slice(0, i) : l, label, kind: subs ? 'MULTI' : first.kind, key: first.key, old: first.old, ...(subs ? { subs } : {}), ...(colM ? { col: Number(colM[1]) } : {}) };
  });
  return { text: `${lines.map((l) => l.content).join('\n')}\n`, lines };
}

/** @param {{apps?: string[], dir?: string, opts?: object}} [o] */
export function evaluateR4(o = {}) {
  const dir = o.dir ?? DIR;
  // requests that sit in a second free-text cell of a form row (one per line of <dir>/cells.txt): each must be an item of its own
  const cellFile = `${dir}cells.txt`;
  const cellRequests = new Set(fs.existsSync(cellFile) ? fs.readFileSync(cellFile, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean) : []);
  const t = {
    items: 0, requestLines: 0, lost: [], folded: [], junkPlain: [], junkFlagged: 0, junkTriageUnflagged: [], junkAutoMerged: [], requestsFlagged: [],
    repeats: 0, autoCorrect: 0, autoWrong: [], triageHit: 0, rank1: 0, noCandidate: [], wrongCandidates: [], triage: 0, triageRequests: 0, triageLater: 0, itemsLater: 0, chatLines: 0, docs: {},
  };
  for (const app of o.apps ?? APPS_R4) {
    const doc = emptyLedger();
    // <app>.config.json next to the specs may name the list owner (the CLI reads the same file)
    const cfgPath = `${dir}${app}.config.json`;
    const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
    const owner = cfg.owner;
    /** @type {Map<string, Set<string>>} */
    const keyIds = new Map();
    for (const b of [1, 2, 3]) {
      const name = `${app}${b}`;
      const { text, lines } = readR4(name, dir);
      const parsed = parseFeedback(text, { ...(owner ? { owner } : {}), ...((cfg.csv ?? []).includes(name) ? { csv: true } : {}) });
      const at = `2026-12-0${b}T10:00:00Z`;
      const { outcomes } = addItems(doc, parsed.items, { source: `${name}.txt`, at, rawText: text, ...o.opts });
      const byLine = new Map();
      parsed.items.forEach((p, i) => byLine.set(p.line, [...(byLine.get(p.line) ?? []), { p, out: outcomes[i] }]));
      const detailTexts = new Set(parsed.items.flatMap((p) => p.detail.map((d) => d.trim())));
      const decisions = [];
      const closers = [];
      // round 11: a line labelled "N:key~snippet || D~snippet" becomes one virtual line per cell; the items of the row that no cell names are junk
      const claimed = new Set();
      const expanded = [];
      const extras = [];
      lines.forEach((L, idx) => {
        if (!L.subs) {
          expanded.push({ ...L, n: idx + 1 });
          return;
        }
        const onLine = byLine.get(idx + 1) ?? [];
        const has = (h, sn) => h.p.text.toLowerCase().includes(sn.toLowerCase());
        for (const sub of L.subs) {
          const mine = [...onLine, ...[...byLine.values()].flat()].filter((h) => !claimed.has(h) && sub.snippet && has(h, sub.snippet));
          // the cell that IS the snippet wins over an item that merely contains it ("Menu" against "Print the menu as a PDF")
          const exact = mine.find((h) => h.p.text.trim().toLowerCase() === (sub.snippet ?? '').toLowerCase());
          const hit = exact ?? mine.find((h) => h.p.text.trim().toLowerCase().startsWith((sub.snippet ?? '').toLowerCase())) ?? (REQUEST.test(sub.kind) ? mine[0] : undefined);
          if (hit) claimed.add(hit);
          const snip = sub.snippet ?? '';
          const inDetail = !hit && parsed.items.some((p) => p.text.toLowerCase().includes(snip.toLowerCase()) || p.detail.some((d) => d.toLowerCase().includes(snip.toLowerCase())) || (p.raw ?? '').includes(snip));
          expanded.push({ ...L, ...sub, label: `${sub.kind}~${snip}`, content: snip || L.content, n: idx + 1, hits: hit ? [hit] : [], foldedIn: inDetail });
        }
        extras.push(...onLine.map((h) => ({ L, h, n: idx + 1 })));
      });
      for (const { L, h, n } of extras) if (!claimed.has(h)) expanded.push({ ...L, kind: 'J', key: undefined, old: undefined, label: 'J(extra)', content: h.p.text, n, hits: [h] });
      expanded.forEach((L) => {
        const n = L.n;
        if (L.label === 'B' || !L.content.trim()) return;
        const lineIsRequest = REQUEST.test(L.kind);
        const hitsAll = L.hits ?? byLine.get(n) ?? [];
        const isRequest = lineIsRequest;
        if (!lineIsRequest) t.chatLines += 1;
        if (hitsAll.length === 0) {
          if (isRequest) {
            if (L.foldedIn) t.folded.push(`${name}:${n} ${L.content.trim()}`);
            else if ([...detailTexts].some((d) => L.content.includes(d.slice(0, 25)) || d.includes(L.content.trim().slice(0, 25)))) t.folded.push(`${name}:${n} ${L.content.trim()}`);
            else t.lost.push(`${name}:${n} ${L.content.trim()}`);
          }
          return;
        }
        // the request of a form row is in the cell the label names; the other answers of the row are items of their own (junk unless they are the request)
        const cell = L.col ? csvCells(L.content)[L.col - 1]?.trim() : undefined;
        const mainHit = lineIsRequest ? (cell ? hitsAll.find((h) => h.p.text.trim() === cell) ?? hitsAll[0] : hitsAll[0]) : null;
        for (const hit of hitsAll) {
          const isRequest = lineIsRequest && hit === mainHit;
          const { out } = hit;
          if (!isRequest && cellRequests.has(hit.p.text.trim())) {
            // a request in another cell of a form row: a request line of its own
            t.requestLines += 1;
            if (out.unsure) t.requestsFlagged.push(`${name}:${n} ${hit.p.text} (${out.unsure})`);
            if (out.action === 'needs-triage') decisions.push(['new', out.id]);
            continue;
          }
          // a quoted email line that repeats a ledger item is skipped with a record (a request there is lost)
          if (out.action === 'quoted-skipped') {
            if (isRequest) t.lost.push(`${name}:${n} ${L.content.trim()} (quoted, skipped)`);
            continue;
          }
          // a line under a bare "Done" heading that matched a ledger item is a confirmation, not an item (a request there is lost)
          if (out.action === 'confirmed') {
            if (isRequest) t.lost.push(`${name}:${n} ${L.content.trim()} (confirmed)`);
            continue;
          }
          t.items += 1;
          if (out.action === 'needs-triage') {
            t.triage += 1;
            if (isRequest) t.triageRequests += 1;
            if (b > 1) t.triageLater += 1;
          }
          if (b > 1) t.itemsLater += 1;
          if (!isRequest) {
            if (out.action === 'added') {
              t.junkPlain.push(`${name}:${n} [${L.label}] ${L.content.trim()}`);
              decisions.push(['remove', out.id]);
            } else if (out.action === 'needs-triage') {
              if (out.unsure) t.junkFlagged += 1;
              else t.junkTriageUnflagged.push(`${name}:${n} [${L.label}] ${L.content.trim()}`);
              decisions.push(['remove', out.id]);
            } else t.junkAutoMerged.push(`${name}:${n} [${L.label}] ${L.content.trim()} -> ${out.id}`);
            continue;
          }
          t.requestLines += 1;
          if (out.unsure) t.requestsFlagged.push(`${name}:${n} ${L.content.trim()} (${out.unsure})`);
          if (L.kind === 'R' || L.kind === 'RS') {
            t.repeats += 1;
            const targets = keyIds.get(L.key) ?? new Set();
            if (out.action === 're-raised' || out.action === 'merged') {
              if (targets.has(out.id)) t.autoCorrect += 1;
              else t.autoWrong.push(`${name}:${n} ${L.content.trim()} -> ${out.id}`);
            } else if (out.action === 'needs-triage') {
              const ids = out.candidates.map((c) => c.id);
              const right = ids.find((c) => targets.has(c));
              if (right) {
                t.triageHit += 1;
                if (ids[0] === right) t.rank1 += 1;
                decisions.push(['link', out.id, right]);
              } else {
                (ids.length ? t.wrongCandidates : t.noCandidate).push(`${name}:${n} ${L.content.trim()}`);
                decisions.push(['new', out.id]);
                targets.add(out.id);
                keyIds.set(L.key, targets);
              }
            } else {
              t.noCandidate.push(`${name}:${n} ${L.content.trim()}`);
              targets.add(out.id);
              keyIds.set(L.key, targets);
            }
            continue;
          }
          // N, NS, S, W: a new request. A false automatic merge is a failure.
          if (out.action === 're-raised' || out.action === 'merged') t.autoWrong.push(`${name}:${n} NEW ${L.content.trim()} -> ${out.id}`);
          else if (out.action === 'needs-triage') decisions.push(['new', out.id]);
          if (L.key) keyIds.set(L.key, new Set([out.id]));
          // a reversal closes the old item (supersede), a withdrawal closes it too (withdraw); both as a careful agent would
          const oldId = L.old ? [...(keyIds.get(L.old) ?? [])][0] : undefined;
          if (L.kind === 'S' && oldId) closers.push(['supersede', out.id, oldId]);
          if (L.kind === 'W' && oldId) closers.push(['withdraw', oldId, out.id]);

        }
      });
      for (const c of cellRequests) if (text.includes(c) && !parsed.items.some((p) => p.text.trim() === c)) t.lost.push(`${name} (cell) ${c}`);
      for (const [what, a, c] of decisions) {
        if (what === 'remove') removeItems(doc, [a], { at, reason: 'junk', force: true });
        else if (what === 'new') confirmNew(doc, a, at);
        else linkItems(doc, a, c, at);
      }
      for (const [what, a, c] of closers) {
        if (what === 'supersede') supersede(doc, a, c, at);
        else withdraw(doc, a, undefined, at, c);
      }
    }
    t.docs[app] = doc;
  }
  t.recallAt3 = t.repeats ? (t.autoCorrect + t.triageHit) / t.repeats : 0;
  return t;
}

/** One labelled list of mine (m7, m8: single build, requests and junk only). */
export function listCheck(name) {
  const { text, lines } = readR4(name);
  const parsed = parseFeedback(text);
  const byLine = new Map(parsed.items.map((p) => [p.line, p]));
  const r = { requests: 0, lost: [], requestsFlagged: [], chatLines: 0, junkPlain: [], junkFlagged: [], items: parsed.items.length };
  lines.forEach((L, i) => {
    if (L.label === 'B' || !L.content.trim()) return;
    const it = byLine.get(i + 1);
    if (REQUEST.test(L.kind)) {
      r.requests += 1;
      if (!it) r.lost.push(L.content);
      else if (it.unsure) r.requestsFlagged.push(L.content);
    } else {
      r.chatLines += 1;
      if (it) (it.unsure ? r.junkFlagged : r.junkPlain).push(L.content);
    }
  });
  return r;
}

/** The round 5 reviewer lists (qb, fl, hs, sm). */
export function evaluateR5(o = {}) {
  return evaluateR4({ apps: APPS_R5, dir: DIR_R5, ...o });
}

/** The round 6 reviewer lists (ch, ka, tr). */
export function evaluateR6(o = {}) {
  return evaluateR4({ apps: APPS_R6, dir: DIR_R6, ...o });
}

/** The blind set written before the round 6 changes (bk, gw). */
export function evaluateBlind(o = {}) {
  return evaluateR4({ apps: APPS_BLIND, dir: DIR_BLIND, ...o });
}

/** The round 7 reviewer lists (tp, pl, gs). */
export function evaluateR7(o = {}) {
  return evaluateR4({ apps: APPS_R7, dir: DIR_R7, ...o });
}

/** The blind set written before the round 7 changes (cl, rk). */
export function evaluateBlind7(o = {}) {
  return evaluateR4({ apps: APPS_BLIND7, dir: DIR_BLIND7, ...o });
}

// the round 8 reviewer lists (kb, ft, pw) and the round 8 blind set, written and measured once before the round 8 changes
export const DIR_R8 = fileURLToPath(new URL('./fixtures/r8/specs/', import.meta.url));
export const APPS_R8 = ['kb', 'ft', 'pw'];
export const DIR_BLIND8 = fileURLToPath(new URL('./fixtures/r8b/specs/', import.meta.url));
export const APPS_BLIND8 = ['sk', 'mb'];

/** The round 8 reviewer lists (kb, ft, pw). */
export function evaluateR8(o = {}) {
  return evaluateR4({ apps: APPS_R8, dir: DIR_R8, ...o });
}

/** The round 8 blind set (sk, mb). */
export function evaluateBlind8(o = {}) {
  return evaluateR4({ apps: APPS_BLIND8, dir: DIR_BLIND8, ...o });
}

// the round 9 reviewer lists (lc, gr, sm; lc and gr name a list owner) and the round 9 blind set (tk, ls), written and measured once before the round 9 changes
export const DIR_R9 = fileURLToPath(new URL('./fixtures/r9/specs/', import.meta.url));
export const APPS_R9 = ['lc', 'gr', 'sm'];
export const DIR_BLIND9 = fileURLToPath(new URL('./fixtures/r9b/specs/', import.meta.url));
export const APPS_BLIND9 = ['tk', 'ls'];

/** The round 9 reviewer lists (lc, gr, sm). */
export function evaluateR9(o = {}) {
  return evaluateR4({ apps: APPS_R9, dir: DIR_R9, ...o });
}

/** The round 9 blind set (tk, ls). */
export function evaluateBlind9(o = {}) {
  return evaluateR4({ apps: APPS_BLIND9, dir: DIR_BLIND9, ...o });
}

// the round 10 reviewer lists (kb, fl, ps; kb and ps name a list owner; fl1 is a form export with two free-text columns), the
// reviewer's edge subset (ea, eb; not rated) and the round 10 blind set (pd, cl), written and measured once before the round 10 changes
export const DIR_R10 = fileURLToPath(new URL('./fixtures/r10/specs/', import.meta.url));
export const APPS_R10 = ['kb', 'fl', 'ps'];
export const DIR_R10_EDGE = fileURLToPath(new URL('./fixtures/r10/edge/', import.meta.url));
export const APPS_R10_EDGE = ['ea', 'eb'];
export const DIR_BLIND10 = fileURLToPath(new URL('./fixtures/r10b/specs/', import.meta.url));
export const APPS_BLIND10 = ['pd', 'cl'];

/** The round 10 reviewer lists (kb, fl, ps). */
export function evaluateR10(o = {}) {
  return evaluateR4({ apps: APPS_R10, dir: DIR_R10, ...o });
}

/** The round 10 reviewer's edge subset (ea, eb). */
export function evaluateR10Edge(o = {}) {
  return evaluateR4({ apps: APPS_R10_EDGE, dir: DIR_R10_EDGE, ...o });
}

/** The round 10 blind set (pd, cl). */
export function evaluateBlind10(o = {}) {
  return evaluateR4({ apps: APPS_BLIND10, dir: DIR_BLIND10, ...o });
}

// the round 11 reviewer lists (sp, pt, rh; sp and rh name a list owner; labels may name several cells of one row), the reviewer's edge
// subset (ex, ey) and the round 11 blind set (tw, pl, fw), written and measured once before the round 11 changes
export const DIR_R11 = fileURLToPath(new URL('./fixtures/r11/specs/', import.meta.url));
export const APPS_R11 = ['sp', 'pt', 'rh'];
export const DIR_R11_EDGE = fileURLToPath(new URL('./fixtures/r11/edge/', import.meta.url));
export const APPS_R11_EDGE = ['ex', 'ey'];
export const DIR_BLIND11 = fileURLToPath(new URL('./fixtures/r11b/specs/', import.meta.url));
export const APPS_BLIND11 = ['tw', 'pl', 'fw'];

/** The round 11 reviewer lists (sp, pt, rh). */
export function evaluateR11(o = {}) {
  return evaluateR4({ apps: APPS_R11, dir: DIR_R11, ...o });
}

/** The round 11 reviewer's edge subset (ex, ey). */
export function evaluateR11Edge(o = {}) {
  return evaluateR4({ apps: APPS_R11_EDGE, dir: DIR_R11_EDGE, ...o });
}

/** The round 11 blind set (tw, pl, fw). */
export function evaluateBlind11(o = {}) {
  return evaluateR4({ apps: APPS_BLIND11, dir: DIR_BLIND11, ...o });
}

// the round 12 reviewer lists (km, sl, mo), the reviewer's edge subset (ez, ew) and the round 12 blind set (lk, qp, rv), written and
// measured once on 179f3b2 before the round 12 changes. A config.json may list "csv": the builds that are pasted from a CSV file
// (the user would pass --csv); tab-separated pastes are never listed.
export const DIR_R12 = fileURLToPath(new URL('./fixtures/r12/specs/', import.meta.url));
export const APPS_R12 = ['km', 'sl', 'mo'];
export const DIR_R12_EDGE = fileURLToPath(new URL('./fixtures/r12/edge/', import.meta.url));
export const APPS_R12_EDGE = ['ez', 'ew'];
export const DIR_BLIND12 = fileURLToPath(new URL('./fixtures/r12b/specs/', import.meta.url));
export const APPS_BLIND12 = ['lk', 'qp', 'rv'];

/** The round 12 reviewer lists (km, sl, mo). */
export function evaluateR12(o = {}) {
  return evaluateR4({ apps: APPS_R12, dir: DIR_R12, ...o });
}

/** The round 12 reviewer's edge subset (ez, ew). */
export function evaluateR12Edge(o = {}) {
  return evaluateR4({ apps: APPS_R12_EDGE, dir: DIR_R12_EDGE, ...o });
}

/** The round 12 blind set (lk, qp, rv). */
export function evaluateBlind12(o = {}) {
  return evaluateR4({ apps: APPS_BLIND12, dir: DIR_BLIND12, ...o });
}
