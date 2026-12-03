import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { DEFAULT_THRESHOLD, findMatch, normalise, quotedPhrases, similarity, stem } from '../src/match.js';

const matches = (a, b, t = DEFAULT_THRESHOLD) => similarity(a, b).score >= t;

describe('match: true re-raises are matched', () => {
  const pairs = [
    ['Remove the debug banner at the top', "Please remove the debug banner, it's still there"],
    ['The favourite star must save after reload', "Favourite star still doesn't save after reload"],
    ['Login button is the wrong colour', 'Login button colour is still wrong'],
    ['Login button colour is wrong', 'The login button color is wrong'],
    ['Add a delete button to the recipe card', 'Add a delete button to the recipe card on mobile'],
    ['Make the header sticky', 'Header is still not sticky!'],
    ['Search box too small', 'The search box is too small'],
    ['Save button does nothing', 'Save button does nothing on iPhone'],
    ['Fix the typo on the pricing page', 'Fix the typo on the pricing page.'],
    ['CAFÉ menu is cut off', 'cafe menu is cut off'],
    ['Settings screen crashes', 'Settings screen crashes again'],
    ['Images load slowly', 'Image loads slowly still'],
    ['Page title should say "Recipe Box"', 'The page title still does not say "Recipe Box"'],
  ];
  for (const [a, b] of pairs) {
    test(`${a} ~ ${b}`, () => assert.ok(matches(a, b), `score ${similarity(a, b).score}`));
  }
});

describe('match: distinct but similar items are NOT merged', () => {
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
  ];
  for (const [a, b] of pairs) {
    test(`${a} !~ ${b}`, () => assert.ok(!matches(a, b), `score ${similarity(a, b).score} (${similarity(a, b).veto ?? 'no veto'})`));
  }
});

describe('match: opposite-word veto does the work on long near-identical texts', () => {
  const long = 'on the recipe detail screen when the device is rotated into landscape orientation and the keyboard is open';
  for (const [a, b] of [['bigger', 'smaller'], ['show', 'hide'], ['enable', 'disable'], ['increase', 'decrease']]) {
    test(`${a} vs ${b}`, () => {
      const r = similarity(`${a} the title ${long}`, `${b} the title ${long}`);
      assert.equal(r.score, 0);
      assert.match(r.veto ?? '', /opposite words/);
    });
  }
  test('without the opposite words the same long texts do match', () => {
    assert.ok(similarity(`show the title ${long}`, `display the title ${long}`).score >= DEFAULT_THRESHOLD);
  });
  test('an opposite word on only one side is fine when the other side has neither', () => {
    assert.ok(similarity(`show the title ${long}`, `the title ${long}`).score >= DEFAULT_THRESHOLD);
  });
});

describe('match: scale', () => {
  test('a 40-item list against 500 existing items is instant', () => {
    const existing = Array.from({ length: 500 }, (_, i) => ({ id: `FB-${i}`, text: `Make widget number${i} behave better in area${i % 17}` }));
    const t = Date.now();
    for (let i = 0; i < 40; i++) findMatch(`Fix the thing called gadget${i} in panel${i}`, existing);
    assert.ok(Date.now() - t < 1000);
  });
});

describe('match: internals', () => {
  test('number veto reports a reason', () => {
    assert.deepEqual(similarity('Fix step 3', 'Fix step 4'), { score: 0, veto: 'different numbers' });
  });
  test('same numbers do not veto', () => {
    assert.ok(similarity('Footer year is 2024', 'Footer year is 2024, should be current').score > 0.7);
  });
  test('one-sided numbers do not veto', () => {
    assert.equal(similarity('Add 3 recipes to the list', 'Add recipes to the list').veto, null);
  });
  test('quote veto and quote bonus', () => {
    assert.equal(similarity('Rename to "A"', 'Rename to "B"').veto, 'different quoted text');
    const same = similarity('Say "Hello there" on login', 'Login should say "Hello there"');
    assert.ok(same.score >= 0.9, String(same.score));
  });
  test('apostrophes are not quotes', () => {
    assert.deepEqual(quotedPhrases("don't and can't"), []);
    assert.deepEqual(quotedPhrases("the 'Save' button and \"Cancel\" and “Done” and `ok`"), ['cancel', 'done', 'ok', 'save']);
  });
  test('all-stopword texts compare by exact normalised string', () => {
    assert.equal(similarity('Do it', 'do it!').score, 1);
    assert.equal(similarity('Do it', 'Do this').score, 0);
  });
  test('stem handles plurals, -ing, -ed and spelling variants', () => {
    assert.equal(stem('buttons'), 'button');
    assert.equal(stem('showing'), 'show');
    assert.equal(stem('colors'), 'colour');
    assert.equal(stem('class'), 'class');
    assert.equal(stem('cities'), 'city');
  });
  test('normalise drops stop words but keeps negations', () => {
    const n = normalise("It still doesn't work, please");
    assert.ok(n.tokens.has('doesnt'));
    assert.ok(!n.tokens.has('still') && !n.tokens.has('please'));
  });
  test('symmetric', () => {
    const a = 'Make the header sticky on scroll';
    const b = 'Header should be sticky';
    assert.equal(similarity(a, b).score, similarity(b, a).score);
  });
  test('findMatch picks the best candidate and respects the threshold', () => {
    const items = [
      { id: 'FB-001', text: 'Fix the login button colour' },
      { id: 'FB-002', text: 'Fix the login button colour on mobile' },
      { id: 'FB-003', text: 'Something else entirely' },
    ];
    const m = findMatch('Fix the login button colour', items);
    assert.equal(m?.item.id, 'FB-001');
    assert.equal(findMatch('Unrelated request about billing', items), null);
    assert.equal(findMatch('Fix the login button colour on mobile', items, 0.99)?.item.id, 'FB-002');
    assert.equal(findMatch('Fix login colour', items, 1), null);
  });
});
