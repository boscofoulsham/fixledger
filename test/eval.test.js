// Matching quality on hand-labelled lists. The numbers are measured, then asserted as floors so a
// change that makes matching worse fails the build. README "Matching quality" quotes these numbers.
//
//  - b1..b4: the five-list set from the round 1 review (invented habit-app feedback, 29 labelled
//    re-raises, 52 new requests including look-alikes). The matcher was tuned on these.
//  - h1, h2: held out. Written afterwards, measured once, never used for tuning.
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { parseFeedback } from '../src/parser.js';
import { evaluate, readList } from './eval-lib.js';

describe('matching quality: reviewer lists (tuned on)', () => {
  const m = evaluate();
  test('the labels cover what we think they cover', () => {
    assert.equal(m.reRaises, 29);
    assert.equal(m.newItems, 52);
  });
  test('recall@3 is at least 90% (measured 29/29)', () => {
    assert.ok(m.recallAt3 >= 0.9, `recall@3 ${m.recallAt3}; missed: ${JSON.stringify(m.missed)}`);
    assert.equal(m.inTop3, 29);
  });
  test('zero false automatic merges (measured 0 of 4)', () => {
    assert.deepEqual(m.autoWrong, []);
    assert.equal(m.falseMerges, 0);
    assert.equal(m.autoPrecision, 1);
  });
  test('automatic merging is exact identity only: none of the 29 reworded repeats merges on its own (measured 0), all are candidates', () => {
    assert.equal(m.autoCorrect, 0, `auto-correct ${m.autoCorrect}`);
  });
  test('the number of items sent to triage stays bounded (measured 50 of 81 items)', () => {
    assert.ok(m.triaged <= 55, `triaged ${m.triaged}`);
    assert.ok(m.triagedNew <= 25, `triaged but genuinely new ${m.triagedNew}`);
  });
  test('no duplicates are left behind once triage is resolved with the labels', () => {
    // 4 lists, 81 requests, 29 repeats -> 52 distinct items
    assert.equal(m.doc.items.length, 52);
    assert.ok(m.doc.items.every((i) => !i.triage));
  });
  test('the opposite look-alikes are never merged without a human (b2.6 vs b1.3, b2.15 vs b1.11)', () => {
    const r = evaluate({ builds: [1, 2] });
    assert.ok(!r.autoWrong.some((w) => ['b2.6', 'b2.15', 'b2.13', 'b2.10', 'b2.7'].includes(w.key)));
  });
});

describe('matching quality: held-out lists (not tuned on)', () => {
  const m = evaluate({ set: 'h' });
  test('recall@3 is at least 90% (measured 13/13)', () => {
    assert.equal(m.reRaises, 13);
    assert.equal(m.newItems, 23);
    assert.ok(m.recallAt3 >= 0.9, `recall@3 ${m.recallAt3}; missed: ${JSON.stringify(m.missed)}`);
  });
  test('zero false automatic merges', () => {
    assert.deepEqual(m.autoWrong, []);
  });
  test('the look-alikes are new items (Orb Watch vs Android Wear, 10 vs 30 minutes, CSV vs PDF, show vs hide)', () => {
    const items = m.doc.items.map((i) => i.text);
    for (const t of ['Add Android Wear support', 'Let me pause a ride for up to 30 minutes', 'Export rides as PDF', 'Hide the battery level from the list', 'Unlock button is too small on tablets']) {
      assert.ok(items.includes(t), t);
    }
  });
});

describe('matching quality: thresholds are not hiding anything', () => {
  test('raising the auto threshold to 1 sends everything non-identical to triage and still ranks the same', () => {
    const strict = evaluate({ autoThreshold: 1 });
    assert.ok(strict.recallAt3 >= 0.9);
    assert.equal(strict.falseMerges, 0);
  });
  test('a very low triage floor does not change what is merged automatically', () => {
    const wide = evaluate({ triageThreshold: 0.2 });
    assert.equal(wide.falseMerges, 0);
    assert.ok(wide.recallAt3 >= 0.9);
  });
});

describe('parsing: the reviewer lists produce no junk items (M2)', () => {
  test('b5 (emoji headings, ALL CAPS, "1 - ", "#3", greeting, confirmation, sign-off) parses to the 7 real requests', () => {
    const r = parseFeedback(readList(5));
    // "Signup flow works now, nice" is ticked and has a trailing remark, so it is not an exact plain confirmation:
    // since round 4 it is kept and flagged, never dropped.
    const kept = r.items.filter((i) => /^Signup flow works now/.test(i.text));
    assert.equal(kept.length, 1);
    assert.match(kept[0].unsure, /ticked/);
    assert.deepEqual(r.items.filter((i) => i !== kept[0]).map((i) => [i.text, i.tags[0]]), [
      ['Login with Glint spins forever', 'bugs'],
      ["Can't scroll the settings page on iPad", 'bugs'],
      ['Make the logo smaller in the header', 'ui'],
      ['Use our brand green (#1DB954) for primary buttons', 'ui'],
      ['The empty state on the dashboard is just blank, add an illustration', 'ui'],
      ['Onboarding copy: change "Lets go" to "Let\'s go" This is on the last onboarding screen.', 'ui'],
      ['The date format should be DD/MM/YYYY not MM/DD/YYYY (we\'re Veldmark based)', 'ui'],
    ]);
    assert.deepEqual(r.skipped.map((k) => k.reason), ['intro', 'sign-off']);
  });
  test('b1..b4: no item is a heading, greeting or confirmation', () => {
    for (const n of [1, 2, 3, 4]) {
      const r = parseFeedback(readList(n));
      for (const i of r.items) {
        // a short plain line above a list is kept and flagged: it may be a request ("a heading, or a request?")
        if (i.unsure && /^a short line above a list/.test(i.unsure)) continue;
        assert.ok(!/^(hi|hey|hello|ok|okay|thanks|cheers)\b/i.test(i.text), `b${n}: ${i.text}`);
        assert.ok(!/\bworks? now\b|\bfixed now\b/i.test(i.text), `b${n}: ${i.text}`);
        assert.ok(i.text.length > 8 && !/^[A-Z0-9 &/]+$/.test(i.text), `b${n}: short or ALL CAPS item ${i.text}`);
      }
    }
  });
});
