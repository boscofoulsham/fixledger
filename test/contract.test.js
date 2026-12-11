// The round 13 contract as a whole: measured on the plain-list fixtures, every line traced, dead code gone, the conversion guide present.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENTS_SNIPPET, RULES, SKILL_MD } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import { addItems } from '../src/ops.js';
import * as parser from '../src/parser.js';
import { NATURAL, SETS, evaluatePlain, readPlain } from './eval-plain-lib.js';

const src = (f) => fileURLToPath(new URL(`../src/${f}`, import.meta.url));
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

describe('measured on the plain-list sets', () => {
  const all = Object.keys(SETS).map((s) => evaluatePlain(s));
  test('no request line is lost on any set', () => {
    for (const t of all) assert.deepEqual(t.lost, [], t.set);
  });
  test('false automatic merges: none, except identical wording for different requests (one known case on round 8)', () => {
    const wrong = all.flatMap((t) => t.autoWrong.map((w) => `${t.set}: ${w}`));
    assert.ok(wrong.length <= 1, wrong.join('\n'));
    for (const w of wrong) assert.match(w, /^r8: /);
  });
  test('recall@3 on the round lists is at least 95 percent, and on every set at least 85 percent', () => {
    const nat = all.filter((t) => NATURAL.includes(t.set));
    const hit = nat.reduce((n, t) => n + t.autoCorrect + t.triageHit, 0);
    const rep = nat.reduce((n, t) => n + t.repeats, 0);
    assert.ok(hit / rep >= 0.95, `${hit} of ${rep}`);
    for (const t of all) assert.ok(t.recallAt3 >= 0.85, `${t.set} ${t.recallAt3}`);
  });
});

describe('every line of every fixture leaves a trace in the ledger', () => {
  for (const [set, [dir, apps]] of Object.entries(SETS)) {
    test(set, () => {
      const missing = [];
      for (const app of apps) {
        const doc = emptyLedger();
        for (const b of [1, 2, 3]) {
          const name = `${app}${b}`;
          let spec;
          try { spec = readPlain(dir, name); } catch { continue; }
          const p = parser.parseList(spec.text);
          addItems(doc, p.items, { source: name, at: `2026-12-0${b}T10:00:00Z`, rawText: spec.text, reimport: true, trace: { lineCount: p.lineCount, skipped: p.skipped, headings: p.headings } });
          const hay = JSON.stringify(doc);
          for (const raw of spec.text.split('\n')) {
            const t = raw.trim().replace(/^(?:[-*•]|\d{1,3}[.)])\s+/, '').replace(/^#{1,6}\s+/, '');
            if (t && !hay.includes(JSON.stringify(t).slice(1, -1))) missing.push(`${name}: ${t}`);
          }
        }
      }
      assert.deepEqual(missing, []);
    });
  }
});

describe('the classification code is gone', () => {
  test('the parser exports the two readers and two helpers, nothing else', () => {
    assert.deepEqual(Object.keys(parser).sort(), ['CONTROL', 'PASTED_PATTERNS', 'clean', 'parseList', 'parseTable', 'slugTag']);
  });
  test('src/shapes.js does not exist and no source mentions owner detection, quote zones or confirmation blocks', () => {
    assert.ok(!fs.existsSync(src('shapes.js')));
    for (const f of fs.readdirSync(src('.'))) {
      const text = fs.readFileSync(src(f), 'utf8');
      assert.doesNotMatch(text, /--owner|complaintShape|problemSignal|confirmUnder|quote zone|looks like a CSV|csvHint/i, f);
    }
  });
  test('the parser stays small', () => {
    assert.ok(read('src/parser.js').split('\n').length < 260);
  });
  test('add --help describes exactly the two forms', () => {
    const help = read('src/cli.js');
    assert.match(help, /It reads exactly two forms of input/);
    assert.doesNotMatch(help, /--owner/);
  });
});

describe('the agent instructions are the front door', () => {
  const all = `${RULES}\n${SKILL_MD}\n${AGENTS_SNIPPET}`;
  test('they tell the agent to convert first, one request per line, in the tester\'s wording', () => {
    assert.match(RULES, /convert it into a plain list FIRST/);
    assert.match(RULES, /ONE REQUEST PER LINE/);
    assert.match(RULES, /Keep the tester's own wording/);
    assert.match(RULES, /two things, write two lines/);
    assert.match(RULES, /greeting, the thanks, the sign-off/);
  });
  test('they give a chat, an e-mail and a TestFlight example', () => {
    assert.match(RULES, /Example, a chat paste/);
    assert.match(RULES, /Example, an e-mail reply/);
    assert.match(RULES, /Example, a TestFlight feedback copy/);
  });
  test('they name the table form with --column and the confirm command', () => {
    assert.match(all, /--column "What went wrong\?"/);
    assert.match(all, /fixledger confirm FB-007 --note/);
  });
  test('they keep the shell-safety and verify-before-add rules', () => {
    assert.match(all, /NEVER pass the pasted\s+text through a shell/);
    assert.match(all, /run `fixledger verify` BEFORE/);
  });
  test('the README says what goes in, links the instructions, states the cost and the limits', () => {
    const readme = read('README.md');
    assert.match(readme, /## What goes in/);
    assert.match(readme, /\(src\/agent\.js\)/);
    assert.match(readme, /\*\*The cost\.\*\*/);
    assert.match(readme, /The conversion is the agent's, and fixledger cannot check it/);
    assert.doesNotMatch(readme, /--owner/);
  });
});
