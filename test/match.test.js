import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { AUTO_THRESHOLD, TRIAGE_THRESHOLD, buildWeights, compare, normalise, quotedPhrases, rankCandidates, stem } from '../src/match.js';

const auto = (a, b) => compare(a, b).auto;
const plausible = (a, b) => compare(a, b).score >= TRIAGE_THRESHOLD;

describe('match: only the same sentence is merged automatically', () => {
  // The same sentence is byte-identical after trimming the line and a leading list marker. Nothing is folded.
  const identical = [
    ['Fix the typo on the pricing page', 'Fix the typo on the pricing page'],
    ['  Fix the typo on the pricing page  ', '- Fix the typo on the pricing page'],
    ['• Make the Save button bigger', '* Make the Save button bigger'],
    ['2. The favourite star doesn\'t save', "The favourite star doesn't save"],
    ['Do it', 'Do it'],
  ];
  for (const [a, b] of identical) test(`identical: ${a} ~ ${b}`, () => assert.ok(auto(a, b), JSON.stringify(compare(a, b))));
  // Nothing is folded: case, punctuation, accents and spacing each make a different sentence (a labelled candidate).
  const folded = [
    ['Fix the typo on the pricing page', 'Fix the typo on the pricing page.'],
    ['CAFÉ menu is cut off', 'cafe menu is cut off'],
    ['Make the Save button bigger', 'make the   save button BIGGER!!'],
    ["The favourite star doesn't save", 'the favourite star doesnt save'],
    ['Do it', 'do it!'],
    ['Tapping the ? icon opens nothing', 'Tapping the ! icon opens nothing'],
    ['Rename the tab to "To Buy"', 'Rename the tab to "To buy"'],
    ['Show "N/A" when there is no price', 'Show "n/a" when there is no price'],
  ];
  for (const [a, b] of folded) {
    test(`not identical: ${a} ~ ${b}`, () => {
      assert.equal(auto(a, b), false, JSON.stringify(compare(a, b)));
      assert.equal(auto(b, a), false);
    });
  }
  test('case or punctuation only is labelled; case inside quotes ranks lower and is labelled apart', () => {
    assert.match(compare('Fix the typo on the pricing page', 'Fix the typo on the pricing page.').blockers.join(), /differs only in case or punctuation/);
    const q = compare('Rename the tab to "To Buy"', 'Rename the tab to "To buy"');
    assert.match(q.blockers.join(), /different case or spelling in quoted text/);
    assert.ok(q.score < 0.9);
  });
  // Everything else, however close, is a candidate for a person or an agent to judge. Automatic recall of looser
  // rules was 5 to 10 percent, and every false automatic merge found in the review rounds came from them.
  const near = [
    ['Remove the debug banner at the top', "Please remove the debug banner, it's still there"],
    ['Login button colour is wrong', 'The login button color is wrong'],
    ['Add a delete button to the recipe card', 'Add a delete button to the recipe card on mobile'],
    ['Search box too small', 'The search box is too small'],
    ['Save button does nothing', 'Save button does nothing on iPhone'],
    ['Settings screen crashes', 'Settings screen crashes again'],
    ['Images load slowly', 'Image loads slowly still'],
    ['Make the header sticky', 'Make the header sticky.. the sticky header'],
    ['Search results are slow', 'Search results are slow to load'],
  ];
  for (const [a, b] of near) {
    test(`near, not automatic but a candidate: ${a} ~ ${b}`, () => {
      assert.equal(auto(a, b), false);
      assert.equal(auto(b, a), false);
      assert.ok(plausible(a, b), `score ${compare(a, b).score}`);
    });
  }
  test('the same words in a different order are not the same sentence', () => {
    assert.equal(auto('French users see English text', 'English users see French text'), false);
  });
  test('different emoji-only or punctuation-only texts are never identical', () => {
    assert.equal(auto('👍', '👎'), false);
    assert.equal(auto('!!!', '!!'), false);
  });
});

describe('match: plausible repeats with a contradiction go to triage, never auto-merge', () => {
  const pairs = [
    ['The favourite star must save after reload', "Favourite star still doesn't save after reload"],
    ['Login button is the wrong colour', 'Login button colour is still wrong'],
    ['Make the header sticky', 'Header is still not sticky!'],
    ['Page title should say "Recipe Box"', 'The page title still does not say "Recipe Box"'],
  ];
  for (const [a, b] of pairs) {
    test(`${a} ?~ ${b}`, () => {
      assert.ok(!auto(a, b));
      assert.ok(plausible(a, b), `score ${compare(a, b).score}`);
    });
  }
});

describe('match: distinct but similar items are never merged automatically', () => {
  const pairs = [
    ['Make the logo bigger', 'Make the logo smaller'],
    ['Show the price on the card', 'Hide the price on the card'],
    ['Add a delete button to the recipe card', 'Add a share button to the recipe card'],
    ['Fix the login button colour', 'Fix the logout button colour'],
    ['Fix the typo on the pricing page', 'Fix the typo on the about page'],
    ['Make the "Add recipe" button bigger on phones', 'Make the "Add recipe" button smaller on desktop'],
    ['Add a "Print recipe" button', 'Add a "Share recipe" button'],
    ['Button should be 12px tall', 'Button should be 16px tall'],
    ['Fix step 3 of onboarding', 'Fix step 4 of onboarding'],
    ['Enable dark mode', 'Disable dark mode'],
    ['Light theme text is unreadable', 'Dark theme text is unreadable'],
    ['Move the logo to the left', 'Move the logo to the right'],
    ['Make the "Add recipe" button bigger on phones', 'Make the "Add recipe" button bigger on tablets'],
    ['Search should match ingredient names', 'The search box needs the placeholder "Search recipes"'],
    ['Increase the font size', 'Decrease the font size'],
    ['Sort recipes by name', 'Sort recipes by date'],
    ['Allow sign up with Glint', 'Allow sign up with Orb'],
    ['The chart should use a log scale', 'The chart should not use a log scale'],
    ['Make the progress dots smaller, they are too big now', 'The progress dots should be bigger'],
  ];
  for (const [a, b] of pairs) test(`${a} !~ ${b}`, () => assert.ok(!auto(a, b), JSON.stringify(compare(a, b))));
});

describe('match: opposite words block an automatic merge even on long near-identical texts', () => {
  const long = 'on the recipe detail screen when the device is rotated into landscape orientation and the keyboard is open';
  for (const [a, b] of [['bigger', 'smaller'], ['show', 'hide'], ['enable', 'disable'], ['increase', 'decrease']]) {
    test(`${a} vs ${b}`, () => {
      const r = compare(`${a} the title ${long}`, `${b} the title ${long}`);
      assert.equal(r.auto, false);
      assert.match(r.veto ?? '', /opposite words/);
    });
  }
  test('without the opposite words the same long texts are still not merged unless identical, but rank high', () => {
    assert.equal(auto(`show the title ${long}`, `display the title ${long}`), false);
    assert.ok(compare(`show the title ${long}`, `display the title ${long}`).score > 0.75);
    assert.ok(auto(`show the title ${long}`, `- show the title ${long}`));
    assert.equal(auto(`show the title ${long}`, `Show the title ${long}.`), false);
  });
  test('an opposite word on only one side is not a veto when the other side has neither, but nothing merges', () => {
    const c = compare(`show the title ${long}`, `the title ${long}`);
    assert.equal(c.auto, false);
    assert.ok(c.score > 0.75);
  });
});

describe('match: ranking', () => {
  test('rankCandidates orders by score, returns blockers and the auto flag', () => {
    const items = [
      { id: 'FB-001', text: 'Fix the login button colour' },
      { id: 'FB-002', text: 'Fix the login button colour on mobile' },
      { id: 'FB-003', text: 'Something else entirely' },
    ];
    const r = rankCandidates('Fix the login button colour', items);
    assert.deepEqual(r.map((x) => x.item.id), ['FB-001', 'FB-002']);
    assert.equal(r[0].auto, true);
    assert.deepEqual(rankCandidates('Unrelated request about billing', items), []);
    assert.equal(rankCandidates('Fix the login button colour', items, { limit: 1 }).length, 1);
  });
  test('aliases (earlier phrasings) are compared too', () => {
    const items = [{ id: 'FB-001', text: 'Cold start is slow', aliases: ['Search results appear slowly after typing'] }];
    const r = rankCandidates('Search results are slow to appear after I type', items);
    assert.equal(r[0]?.item.id, 'FB-001');
  });
  test('rare words weigh more than common ones', () => {
    const w = buildWeights(['the login button', 'the logout button', 'the save button', 'the zebra button', 'the cancel button', 'the print button']);
    assert.ok(w('zebra') > w('button'));
  });
  test('a 40-item list against 500 existing items finishes in seconds, not minutes (about 1.4 s on a quiet machine)', () => {
    const existing = Array.from({ length: 500 }, (_, i) => ({ id: `FB-${i}`, text: `Make widget number${i} behave better in area${i % 17}` }));
    const t = Date.now();
    for (let i = 0; i < 40; i++) rankCandidates(`Fix the thing called gadget${i} in panel${i}`, existing);
    assert.ok(Date.now() - t < 12000, `took ${Date.now() - t} ms`);
  });
});

describe('match: internals', () => {
  test('constants', () => {
    assert.ok(AUTO_THRESHOLD > TRIAGE_THRESHOLD);
  });
  test('different numbers block auto and report a reason', () => {
    const r = compare('Fix step 3', 'Fix step 4');
    assert.equal(r.auto, false);
    assert.equal(r.veto, 'different numbers');
  });
  test('same numbers do not block the candidate', () => {
    const c = compare('Footer year is 2024', 'Footer year is 2024, should be current');
    assert.ok(!c.blockers.includes('different numbers'));
    assert.ok(c.score >= 0.75);
  });
  test('one-sided numbers do not block', () => {
    assert.deepEqual(compare('Add 3 recipes to the list', 'Add recipes to the list').blockers, []);
  });
  test('quoted text blocks auto when different, and matches when the same', () => {
    assert.equal(compare('Rename to "A"', 'Rename to "B"').veto, 'different quoted text');
    const same = compare('Say "Hello there" on login', 'Login should say "Hello there"');
    assert.ok(!same.blockers.includes('different quoted text'));
    assert.equal(same.auto, false);
  });
  test('apostrophes are not quotes', () => {
    assert.deepEqual(quotedPhrases("don't and can't"), []);
    assert.deepEqual(quotedPhrases("the 'Save' button and \"Cancel\" and “Done” and `ok`"), ['cancel', 'done', 'ok', 'save']);
  });
  test('all-stopword texts compare by exact normalised string', () => {
    assert.equal(compare('Do it', 'Do it').auto, true); // the same sentence
    assert.equal(compare('Do it', 'do it!').auto, false);
    assert.equal(compare('Do it', 'Do this').score, 0);
    assert.equal(compare('Do it', 'Do it now').auto, false);
  });
  test('stem handles plurals, -ing, -ed and spelling variants', () => {
    assert.equal(stem('buttons'), 'button');
    assert.equal(stem('showing'), 'show');
    assert.equal(stem('class'), stem('classes'));
    assert.ok(compare('colour is wrong', 'color is wrong').score >= 0.75); // a spelling variant ranks high but is not the same sentence
    assert.equal(compare('colour is wrong', 'color is wrong').auto, false);
    assert.equal(stem('cities'), 'city');
  });
  test('normalise drops stop words but keeps negations in the raw words', () => {
    const n = normalise('It is not shown, please');
    assert.ok(n.neg.has('not'));
    assert.ok(!n.set.has('still') && !n.set.has('please'));
  });
  test('L9: version numbers stay whole and different versions differ', () => {
    assert.ok(normalise('Version number still says 0.0.1').numbers.has('0.0.1'));
    assert.equal(compare('Version says 0.0.1', 'Version says 0.0.2').auto, false);
    assert.ok(compare('Version says 0.0.1', 'Version says 0.0.2').blockers.includes('different numbers'));
  });
  test('score is symmetric', () => {
    const a = 'Make the header sticky on scroll';
    const b = 'Header should be sticky';
    assert.equal(compare(a, b).score, compare(b, a).score);
  });
});
