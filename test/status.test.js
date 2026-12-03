import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { STATUSES, afterCheck, afterCheckRemoved, afterCheckSet, afterClaim, afterReraise, isDone } from '../src/status.js';

describe('status transitions (table-driven)', () => {
  const afterCheckTable = [
    // status, outcome, expected
    ['open', 'pass', 'verified'],
    ['open', 'fail', 'failing'],
    ['open', 'skip', 'open'],
    ['claimed', 'pass', 'verified'],
    ['claimed', 'fail', 'failing'],
    ['claimed', 'skip', 'claimed'],
    ['failing', 'pass', 'verified'],
    ['failing', 'fail', 'failing'],
    ['verified', 'pass', 'verified'],
    ['verified', 'fail', 'regressed'],
    ['verified', 'skip', 'verified'],
    ['regressed', 'pass', 'verified'],
    ['regressed', 'fail', 'regressed'],
    ['unchecked', 'pass', 'verified'],
    ['unchecked', 'fail', 'failing'],
    ['wontfix', 'pass', 'wontfix'],
    ['wontfix', 'fail', 'wontfix'],
  ];
  for (const [from, outcome, to] of afterCheckTable) {
    test(`check ${outcome}: ${from} -> ${to}`, () => assert.equal(afterCheck(from, outcome), to));
  }

  const claimTable = [
    ['open', true, 'claimed'],
    ['open', false, 'unchecked'],
    ['failing', true, 'claimed'],
    ['failing', false, 'unchecked'],
    ['regressed', true, 'claimed'],
    ['claimed', true, 'claimed'],
    ['claimed', false, 'unchecked'],
    ['unchecked', false, 'unchecked'],
    ['unchecked', true, 'claimed'],
    ['verified', true, 'verified'],
    ['verified', false, 'verified'],
  ];
  for (const [from, hasCheck, to] of claimTable) {
    test(`claim ${from} (check: ${hasCheck}) -> ${to}`, () => assert.equal(afterClaim(from, hasCheck), to));
  }
  test('claim on wontfix throws', () => assert.throws(() => afterClaim('wontfix', true)));

  const reraiseTable = [
    ['open', 'open'],
    ['claimed', 'open'],
    ['unchecked', 'open'],
    ['verified', 'open'],
    ['failing', 'failing'],
    ['regressed', 'regressed'],
    ['wontfix', 'wontfix'],
  ];
  for (const [from, to] of reraiseTable) test(`re-raise ${from} -> ${to}`, () => assert.equal(afterReraise(from), to));

  test('setting a check on an unchecked item makes it claimed', () => {
    assert.equal(afterCheckSet('unchecked'), 'claimed');
    for (const s of STATUSES.filter((x) => x !== 'unchecked')) assert.equal(afterCheckSet(s), s);
  });
  test('removing a check never leaves an item counted as done', () => {
    assert.equal(afterCheckRemoved('verified'), 'unchecked');
    assert.equal(afterCheckRemoved('regressed'), 'unchecked');
    assert.equal(afterCheckRemoved('claimed'), 'unchecked');
    assert.equal(afterCheckRemoved('failing'), 'open');
    assert.equal(afterCheckRemoved('open'), 'open');
    assert.equal(afterCheckRemoved('wontfix'), 'wontfix');
  });
  test('only verified counts as done', () => {
    for (const s of STATUSES) assert.equal(isDone(s), s === 'verified');
  });
});
