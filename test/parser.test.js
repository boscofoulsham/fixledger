import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { parseFeedback, noiseReason, slugTag, clean } from '../src/parser.js';
import { loadSlack } from './helpers.js';

const texts = (s) => parseFeedback(s).items.map((i) => i.text);

describe('parser: markers', () => {
  test('mixed bullets', () => {
    assert.deepEqual(texts('- one\n* two\n+ three\n• four\n‣ five\n◦ six\n▪ seven\n● eight\n○ nine\n– ten\n— eleven\n· twelve'), [
      'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    ]);
  });
  test('numbered with dots, parens, letters and roman numerals', () => {
    assert.deepEqual(texts('1. a thing\n2) b thing\n(3) c thing\na. d thing\nB) e thing\n(iv) f thing\n10. g thing'), [
      'a thing', 'b thing', 'c thing', 'd thing', 'e thing', 'f thing', 'g thing',
    ]);
  });
  test('checkbox lines, bare and after a bullet or number, record ticked state', () => {
    const { items, skipped } = parseFeedback('- [ ] open one\n- [x] done one\n[X] bare ticked\n[ ] bare open\n1. [ ] numbered\n☐ glyph open\n☑ glyph ticked\n✓ tick glyph');
    // A ticked box is dropped only when its text is an exact confirmation ("works", "fixed", "done"); other
    // ticked lines are kept and flagged, because "[x] add an undo button" can be a request.
    assert.deepEqual(items.map((i) => i.text), ['open one', 'done one', 'bare ticked', 'bare open', 'numbered', 'glyph open', 'glyph ticked', 'tick glyph']);
    assert.deepEqual(items.map((i) => i.checked), [false, true, true, false, false, false, true, true]);
    assert.deepEqual(items.filter((i) => i.checked).map((i) => Boolean(i.unsure)), [true, true, true, true]);
    assert.deepEqual(skipped, []);
    const done = parseFeedback('- [x] login works now\n[X] fixed\n✓ done\n☑ search sorted\n- real one');
    assert.deepEqual(done.items.map((i) => i.text), ['real one']);
    assert.deepEqual(done.skipped.map((k) => k.reason), ['confirmation (ticked)', 'confirmation (ticked)', 'confirmation (ticked)', 'confirmation (ticked)']);
  });
  test('plain lines are items; bullets need a following space', () => {
    assert.deepEqual(texts('Make the logo bigger\n-5 degrees is wrong\n*bold* start\n1.5 seconds is too slow'), [
      'Make the logo bigger', '-5 degrees is wrong', '*bold* start', '1.5 seconds is too slow',
    ]);
  });
  test('"e.g." and abbreviations are not list markers', () => {
    assert.deepEqual(texts('e.g. the header is broken'), ['e.g. the header is broken']);
  });
  test('unicode: accents, emoji and CJK survive', () => {
    assert.deepEqual(texts('- Café menu shows “naïve” text 🍕\n- 日本語のラベルが切れる'), ['Café menu shows “naïve” text 🍕', '日本語のラベルが切れる']);
  });
});

describe('parser: structure', () => {
  test('nested sub-bullets become detail of the parent, at any depth', () => {
    const { items } = parseFeedback('- Parent one\n  - child a\n    - grandchild\n  - child b\n- Parent two\n\t- tab child');
    assert.equal(items.length, 2);
    assert.deepEqual(items[0].detail, ['child a', '  grandchild', 'child b']);
    assert.deepEqual(items[1].detail, ['tab child']);
  });
  test('an indented list as a whole is still top level', () => {
    assert.deepEqual(texts('    - a\n    - b\n        - c'), ['a', 'b']);
    assert.deepEqual(parseFeedback('    - a\n    - b\n        - c').items[1].detail, ['c']);
  });
  test('dedenting below the first indent starts a new top-level item', () => {
    assert.deepEqual(texts('  - a\n- b'), ['a', 'b']);
  });
  test('wrapped continuation lines join the item', () => {
    const { items } = parseFeedback('- Make the header\n  sticky on scroll\n- next');
    assert.deepEqual(items.map((i) => i.text), ['Make the header sticky on scroll', 'next']);
  });
  test('a blank line stops continuation: indented plain line after a blank becomes a new item', () => {
    assert.deepEqual(texts('- first\n\n  second'), ['first', 'second']);
  });
  test('headings become tags: markdown, bold and colon', () => {
    const { items } = parseFeedback('# Mobile\n## Home Page\n- a\n## Settings!\n- b\nProfile screen:\n- c\n**Checkout**\n- d');
    assert.deepEqual(items.map((i) => i.tags), [
      ['mobile', 'home-page'], ['mobile', 'settings'], ['mobile', 'profile-screen'], ['mobile', 'checkout'],
    ]);
  });
  test('a long line ending in a colon is an item, not a heading', () => {
    const { items } = parseFeedback('Please make sure that the login page redirects to the dashboard after sign in, always:');
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].tags, []);
  });
  test('"#12 is broken" is an item, not a heading', () => {
    assert.deepEqual(texts('#12 is broken'), ['#12 is broken']);
  });
  test('tags are not attached to items before the heading', () => {
    const { items } = parseFeedback('- early\n## Later\n- late');
    assert.deepEqual(items.map((i) => i.tags), [[], ['later']]);
  });
});

describe('parser: noise and input hygiene', () => {
  test('greetings, intros and sign-offs are skipped', () => {
    const input = "Hi Claude,\nHere's my feedback from build 4:\n\n- real item\n\nThanks!\nCheers, Bosco\nLet me know when it's done";
    const r = parseFeedback(input);
    assert.deepEqual(r.items.map((i) => i.text), ['real item']);
    assert.deepEqual(r.skipped.map((s) => s.reason), ['greeting', 'intro', 'sign-off', 'sign-off', 'closing']);
  });
  test('greeting prefix on a real line is stripped, not dropped', () => {
    assert.deepEqual(texts('Hey, the header overlaps the logo'), ['the header overlaps the logo']);
  });
  test('"Hi Claude, here are my notes:" is dropped entirely', () => {
    assert.deepEqual(texts('Hi Claude, here are my notes:\n- x'), ['x']);
  });
  test('lines that merely start with a filler word are kept (conservative)', () => {
    assert.deepEqual(texts('Thanks button does nothing\nHello world text is clipped\nPlease fix the login page\nHere is a bug the footer overlaps\nBest sellers list is empty'), [
      'Thanks button does nothing', 'Hello world text is clipped', 'Please fix the login page', 'Here is a bug the footer overlaps', 'Best sellers list is empty',
    ]);
  });
  test('a lone name after a sign-off is dropped', () => {
    assert.deepEqual(texts('- a\nBest,\nBosco'), ['a']);
  });
  test('separators, empty bullets and symbol-only lines are skipped', () => {
    const r = parseFeedback('---\n- - -\n***\n===\n-\n- \n1.\n•\n!!!\n🙌\n- The real button is broken');
    assert.deepEqual(r.items.map((i) => i.text), ['The real button is broken']);
    // digits are not punctuation: kept, flagged
    const d = parseFeedback('404\n- The real button is broken');
    assert.deepEqual(d.items.map((i) => [i.text, Boolean(i.unsure)]), [['404', true], ['The real button is broken', false]]);
  });
  test('Windows line endings, old-Mac CR, BOM, NBSP, zero-width chars, LS/PS', () => {
    const input = '﻿- one\r\n- two words\r\n\r\n- th​ree\r- four - five - six';
    assert.deepEqual(texts(input), ['one', 'two words', 'three', 'four', 'five', 'six']);
  });
  test('empty input and whitespace-only input give no items', () => {
    assert.deepEqual(parseFeedback('').items, []);
    assert.deepEqual(parseFeedback('  \n\t\n\n').items, []);
  });
  test('very long items are kept whole', () => {
    const long = 'word '.repeat(5000).trim();
    const r = parseFeedback(`- ${long}\n- short`);
    assert.equal(r.items[0].text.length, long.length);
    assert.equal(r.items.length, 2);
  });
  test('a 20,000-line list parses quickly', () => {
    const input = Array.from({ length: 20000 }, (_, i) => `- item number ${i}`).join('\n');
    const t = Date.now();
    assert.equal(parseFeedback(input).items.length, 20000);
    assert.ok(Date.now() - t < 3000 * loadSlack());
  });
  test('whitespace inside items collapses', () => {
    assert.deepEqual(texts('-   too    many \t spaces  '), ['too many spaces']);
  });
  test('line numbers are recorded', () => {
    assert.deepEqual(parseFeedback('\n\n- a\n- b').items.map((i) => i.line), [3, 4]);
  });
});

describe('parser helpers', () => {
  test('noiseReason: null for ordinary feedback', () => {
    for (const s of ['The footer overlaps the content', 'Notes app crashes on open', 'Feedback form does not submit', 'List view is empty']) {
      assert.equal(noiseReason(s), null, s);
    }
  });
  test('noiseReason: titles', () => {
    for (const s of ['Build 2 notes', 'Feedback from build 2', 'Notes for round 3', 'Feedback']) assert.equal(noiseReason(s), 'intro', s);
  });
  test('slugTag', () => {
    assert.equal(slugTag('  Home Page & Search!! '), 'home-page-search');
    assert.equal(slugTag('Café'), 'cafe');
    assert.equal(slugTag('???'), '');
  });
  test('clean', () => {
    assert.equal(clean('​ a   b\t'), 'a b');
  });
});

describe('parser: title lines that name a round or build are not items', () => {
  for (const t of ['Bike share app, round 1', 'Round 2', 'Feedback - build 3', 'Round 2 feedback', 'Notes, batch 4:']) {
    test(t, () => {
      const r = parseFeedback(`${t}\n\n- first real request\n- second real request`);
      assert.deepEqual(r.items.map((i) => i.text), ['first real request', 'second real request']);
      assert.equal(r.skipped[0].reason, 'intro');
    });
  }
  test('a real request that mentions a version or round is kept', () => {
    assert.deepEqual(parseFeedback('Update to version 2\nThe second round of animations is too slow\nBuild 3 crashes on launch').items.length, 3);
  });
});

describe('parser: M2 headings and chat lines (reviewer repros)', () => {
  const tagged = (t) => parseFeedback(t).items.map((i) => [i.text, i.tags]);
  test('ALL CAPS and "Label:" lines before a list are headings; a short plain line is kept as an item and flagged (round 5)', () => {
    assert.deepEqual(tagged('ONBOARDING\n- skip button does nothing\nstats page:\n- chart is blank\nGeneral\n- fonts are small'), [
      ['skip button does nothing', ['onboarding']],
      ['chart is blank', ['stats-page']],
      ['General', ['stats-page']],
      // a flagged short line above a list is also the section context of the lines below it (round 7)
      ['fonts are small', ['general']],
    ]);
    const plain = parseFeedback('stats page\n- chart is blank\n- legend overlaps').items;
    assert.equal(plain[0].text, 'stats page');
    assert.match(plain[0].unsure, /a short line above a list: a heading, or a request of its own/);
    assert.deepEqual(plain.slice(1).map((i) => i.tags), [['stats-page'], ['stats-page']]);
  });
  test('a heading resets the previous heading (items are not tagged with the section before)', () => {
    const items = parseFeedback('## Settings\n- a toggle is broken\nDisplay:\n- fonts are small').items;
    assert.deepEqual(items.map((i) => i.tags), [['settings'], ['display']]);
  });
  test('"Feedback - build 3 (tested on Zpix 7 + iPhone)" and "ok round 4. mostly the same annoying stuff tbh" are not items', () => {
    const a = parseFeedback('Feedback - build 3 (tested on Zpix 7 + iPhone)\n- real request one');
    assert.deepEqual(a.items.map((i) => i.text), ['real request one']);
    const b = parseFeedback('ok round 4. mostly the same annoying stuff tbh\n- real request two');
    assert.deepEqual(b.items.map((i) => i.text), ['real request two']);
    assert.ok(['chatter', 'intro'].includes(b.skipped[0].reason));
    // text after "round 4." that says something is kept and flagged, never skipped
    const d = parseFeedback('ok round 4. the search is broken on iPad\n- real request two');
    assert.ok(d.items.some((i) => /search is broken/.test(i.text)));
    const c = parseFeedback('ok round 4 notes\n- real request three');
    assert.deepEqual(c.items.map((i) => i.text), ['real request three']);
    assert.ok(['chatter', 'intro'].includes(c.skipped[0].reason));
  });
  test('emoji-prefixed sections, emoji bullets, "N - " and "#N" markers', () => {
    const r = parseFeedback('Few things after testing v0.4 on my phone 👇\n\n🐛 BUGS\n👉 Login with Glint spins forever\n✅ Signup flow works now, nice\n\nUI\n1 - Make the logo smaller\n#3 The empty state is blank');
    assert.deepEqual(r.items.map((i) => [i.text, i.tags[0]]), [
      ['Login with Glint spins forever', 'bugs'],
      ['Signup flow works now, nice', 'bugs'],
      ['Make the logo smaller', 'ui'],
      ['The empty state is blank', 'ui'],
    ]);
  });
  test('"works now" notes are confirmations, with or without a tick glyph', () => {
    for (const line of ['✔️ Login fixed', '- The login works now', 'Fixed!', 'FIXED, THANKS', 'search sorted 👍']) {
      const r = parseFeedback(`${line}\n- a real request`);
      // a bare "Fixed!" opens a confirmation block, but a line under it that matches nothing in the ledger stays an item
      assert.deepEqual(r.items.map((i) => i.text), ['a real request'], line);
    }
    // anything beyond an exact confirmation is kept and flagged ("again", "nice", ...)
    for (const line of ['✅ Signup flow works now, nice', 'Search is working again now thanks']) {
      const r = parseFeedback(`${line}\n- a real request`);
      assert.equal(r.items.length, 2, line);
      assert.ok(r.items[0].unsure, line);
    }
  });
  test('a real request that happens to contain a short title-like phrase is kept', () => {
    assert.deepEqual(parseFeedback('Make the search faster\nFix the footer').items.map((i) => i.text), ['Make the search faster', 'Fix the footer']);
  });
  test('L9: version numbers are not split at the dot', () => {
    const r = parseFeedback('- Version number still says 0.0.1');
    assert.equal(r.items[0].text, 'Version number still says 0.0.1');
  });
});

describe('parser: L5 no quadratic regex on long lines', () => {
  test('"thanks" + 40 000 "!" + "1" on one line parses in well under a second', () => {
    const line = `thanks${'!'.repeat(40000)}1`;
    const t = Date.now();
    const r = parseFeedback(`${line}\n- a real request`);
    assert.ok(Date.now() - t < 500 * loadSlack(), `took ${Date.now() - t} ms`);
    assert.equal(r.items.length, 2);
  });
  test('a 5 MB line of mixed punctuation does not hang', () => {
    const t = Date.now();
    parseFeedback(`ok${'. '.repeat(1_000_000)}x`);
    assert.ok(Date.now() - t < 20000, `took ${Date.now() - t} ms (measured 1 to 5 s; the bound is loose so that a busy machine does not fail it)`);
  });
});
