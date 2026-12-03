import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { parseFeedback, noiseReason, slugTag, clean } from '../src/parser.js';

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
    const { items } = parseFeedback('- [ ] open one\n- [x] done one\n[X] bare ticked\n[ ] bare open\n1. [ ] numbered\n☐ glyph open\n☑ glyph ticked\n✓ tick glyph');
    assert.deepEqual(items.map((i) => i.text), ['open one', 'done one', 'bare ticked', 'bare open', 'numbered', 'glyph open', 'glyph ticked', 'tick glyph']);
    assert.deepEqual(items.map((i) => i.checked), [false, true, true, false, false, false, true, true]);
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
    const { items } = parseFeedback('# Build 3\n## Home Page\n- a\n## Settings!\n- b\nProfile screen:\n- c\n**Checkout**\n- d');
    assert.deepEqual(items.map((i) => i.tags), [
      ['build-3', 'home-page'], ['build-3', 'settings'], ['build-3', 'profile-screen'], ['build-3', 'checkout'],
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
    const r = parseFeedback('---\n- - -\n***\n===\n-\n- \n1.\n•\n!!!\n404\n- real');
    assert.deepEqual(r.items.map((i) => i.text), ['real']);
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
    assert.ok(Date.now() - t < 3000);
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
