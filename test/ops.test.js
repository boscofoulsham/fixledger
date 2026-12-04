import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { emptyLedger } from '../src/ledger.js';
import { addItems, ciFailures, claim, getItem, removeCheck, reopen, selectItems, setCheck, summarize, verify, wontfix } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';
import { renderLedgerMd, reportJson, reportText, buildLine } from '../src/render.js';
import { tmpDir, write } from './helpers.js';

const T = '2026-12-03T10:00:00Z';
const addFull = (doc, text, source = 'list-1', opts = {}) => addItems(doc, parseFeedback(text).items, { source, at: T, rawText: text, ...opts });
const add = (doc, text, source = 'list-1', opts = {}) => addFull(doc, text, source, opts).outcomes;
const ledger = () => emptyLedger();

describe('add / re-raise', () => {
  test('new items get sequential ids, open status, history, tags', () => {
    const d = ledger();
    const out = add(d, '## Home\n- one\n- two');
    assert.deepEqual(out.map((o) => o.id), ['FB-001', 'FB-002']);
    assert.equal(d.nextId, 3);
    assert.deepEqual(d.items[0].tags, ['home']);
    assert.equal(d.items[0].status, 'open');
    assert.equal(d.items[0].raised, 1);
    assert.equal(d.items[0].history[0].event, 'added');
  });
  test('extra tags are applied and de-duplicated', () => {
    const d = ledger();
    add(d, '## Home\n- one', 's', { extraTags: ['home', 'ios'] });
    assert.deepEqual(d.items[0].tags, ['home', 'ios']);
  });
  test('re-raise of a failing item says "still failing" and counts', () => {
    const d = ledger();
    add(d, '- Remove the debug banner at the top');
    d.items[0].status = 'failing';
    // the same sentence after a "Still broken:" line is a repeat; the same words with different punctuation are not
    const [near] = add(d, '- remove the debug banner at the top!', 'list-1b');
    assert.equal(near.action, 'needs-triage');
    d.items.pop();
    const [o] = add(d, 'Still broken:\n- Remove the debug banner at the top', 'list-2');
    assert.equal(o.action, 're-raised');
    assert.equal(o.message, 'FB-001 re-raised (2nd time) — still failing');
    assert.equal(d.items.length, 1);
    assert.equal(d.items[0].raised, 2);
    const [o3] = add(d, 'Remove the debug banner at the top', 'list-3');
    assert.match(o3.message, /\(3rd time\)/);
    // a looser wording is a triage candidate, not a re-raise
    const [o4] = add(d, "Please remove the debug banner, it's still there", 'list-4');
    assert.equal(o4.action, 'needs-triage');
    assert.equal(d.items[0].raised, 3);
  });
  test('re-raise withdraws a claim or verification the human disagrees with and flags suspect', () => {
    const cases = [
      ['claimed', true, 'open', true],
      ['claimed', false, 'open', false],
      ['unchecked', false, 'open', false],
      ['verified', true, 'regressed', false],
      ['open', false, 'open', false],
      ['regressed', true, 'regressed', false],
      ['failing', true, 'failing', false],
    ];
    for (const [status, hasCheck, expectStatus, suspect] of cases) {
      const d = ledger();
      add(d, '- Login button colour is wrong');
      d.items[0].status = status;
      if (hasCheck) d.items[0].check = { type: 'cmd', cmd: 'true' };
      add(d, 'Still broken:\n- Login button colour is wrong', 'list-2');
      assert.equal(d.items[0].status, expectStatus, status);
      assert.equal(Boolean(d.items[0].suspect), suspect, `${status} suspect`);
    }
  });
  test('re-raise of a wontfix item keeps wontfix and points at reopen', () => {
    const d = ledger();
    add(d, '- Support Internet Explorer');
    wontfix(d, 'FB-001', 'out of scope', T);
    const [o] = add(d, 'Still broken:\n- Support Internet Explorer', 'list-2');
    assert.equal(o.action, 're-raised');
    assert.equal(d.items[0].status, 'wontfix');
    assert.match(o.message, /wontfix \(out of scope\).*reopen FB-001/);
  });
  test('detail from the new mention is merged into the item', () => {
    const d = ledger();
    add(d, '- Fix the footer');
    add(d, '- Fix the footer\n  - on mobile too', 'list-2');
    assert.deepEqual(d.items[0].detail, ['on mobile too']);
  });
  test('distinct-but-similar items are added, not merged', () => {
    const d = ledger();
    add(d, '- Make the logo bigger\n- Fix step 3 of onboarding\n- Add a "Print recipe" button');
    const out = add(d, '- Make the logo smaller\n- Fix step 4 of onboarding\n- Add a "Share recipe" button', 'list-2');
    assert.ok(out.every((o) => o.action === 'added' || o.action === 'needs-triage'), JSON.stringify(out.map((o) => o.action)));
    assert.equal(d.items.length, 6);
    assert.ok(d.items.every((i) => i.raised === 1));
  });
  test('importing the same list twice is idempotent (no phantom re-raises)', () => {
    const d = ledger();
    add(d, '- The save button does nothing\n- The footer overlaps the text');
    const again = add(d, '- The save button does nothing\n- The footer overlaps the text');
    assert.deepEqual(again.map((o) => o.action), ['already-imported', 'already-imported']);
    assert.equal(d.items.length, 2);
    assert.equal(d.items[0].raised, 1);
    // a re-raise from list-2 imported twice is also idempotent
    add(d, '- The save button does nothing', 'list-2');
    const twice = add(d, '- The save button does nothing', 'list-2');
    assert.equal(twice[0].action, 'already-imported');
    assert.equal(d.items[0].raised, 2);
  });
  test('duplicates inside one pasted list are merged and are not re-raises', () => {
    const d = ledger();
    const out = add(d, '- Fix the footer overlap\n* Fix the footer overlap');
    assert.deepEqual(out.map((o) => o.action), ['added', 'merged']);
    assert.equal(d.items.length, 1);
    assert.equal(d.items[0].raised, 1);
    // different punctuation is a different sentence: both are kept, the second as a candidate
    const e = ledger();
    assert.deepEqual(add(e, '- Fix the footer overlap\n- fix the footer overlap.').map((o) => o.action), ['added', 'needs-triage']);
  });
  test('dry run changes nothing but reports the same outcomes', () => {
    const d = ledger();
    add(d, '- The save button does nothing');
    const snapshot = JSON.stringify(d);
    const out = add(d, '- The save button does nothing\n- Add a brand new settings page', 'list-2', { dryRun: true });
    assert.deepEqual(out.map((o) => o.action), ['re-raised', 'added']);
    assert.equal(out[1].id, 'FB-002');
    assert.equal(JSON.stringify(d), snapshot);
  });
  test('only the same sentence merges: a longer wording of the same request goes to triage whatever the threshold', () => {
    for (const autoThreshold of [undefined, 0.75, 0.99]) {
      const d = ledger();
      add(d, '- Fix the login button colour');
      const out = add(d, '- Fix the login button colour on mobile', 'list-2', { autoThreshold });
      assert.equal(out[0].action, 'needs-triage');
      assert.equal(d.items.length, 2);
    }
  });
});

describe('check / claim / wontfix / reopen', () => {
  const base = () => {
    const d = ledger();
    add(d, '- one\n- two');
    return d;
  };
  test('claim without a check -> unchecked, with a check -> claimed', () => {
    const d = base();
    assert.equal(claim(d, 'FB-001', { at: T }).item.status, 'unchecked');
    setCheck(d, 'FB-002', { type: 'cmd', cmd: 'true' }, T);
    assert.equal(claim(d, 'FB-002', { at: T, note: 'did it', commit: 'abc1234', dirty: true }).item.status, 'claimed');
    const h = d.items[1].history.at(-1);
    assert.equal(h.note, 'did it');
    assert.equal(h.commit, 'abc1234 (+uncommitted changes)');
  });
  test('setting a check on an unchecked item upgrades it to claimed and keeps suspect', () => {
    const d = base();
    claim(d, 'FB-001', { at: T });
    d.items[0].suspect = true;
    const r = setCheck(d, 'FB-001', { type: 'cmd', cmd: 'true' }, T);
    assert.equal(r.item.status, 'claimed');
    assert.equal(r.item.suspect, true, 'attaching a check must not clear the re-raise marker (M5)');
    assert.equal(r.replaced, false);
    assert.throws(() => setCheck(d, 'FB-001', { type: 'cmd', cmd: 'false' }, T), /--force/);
    const again = setCheck(d, 'FB-001', { type: 'cmd', cmd: 'false' }, T, { force: true });
    assert.equal(again.replaced, true);
    assert.equal(again.item.suspect, true, 'replacing a check with --force still keeps the marker');
  });
  test('invalid check is rejected before touching the item', () => {
    const d = base();
    assert.throws(() => setCheck(d, 'FB-001', { type: 'cmd', cmd: '' }, T), /non-empty/);
    assert.equal(d.items[0].check, undefined);
  });
  test('claiming a verified item is a no-op; claiming wontfix is refused', () => {
    const d = base();
    d.items[0].status = 'verified';
    const r = claim(d, 'FB-001', { at: T });
    assert.equal(r.noop, true);
    assert.equal(r.item.status, 'verified');
    wontfix(d, 'FB-002', 'no', T);
    assert.throws(() => claim(d, 'FB-002', { at: T }), /wontfix/);
  });
  test('wontfix requires a reason; reopen clears it', () => {
    const d = base();
    assert.throws(() => wontfix(d, 'FB-001', '  ', T), /reason/);
    wontfix(d, 'FB-001', ' too hard ', T);
    assert.equal(d.items[0].wontfixReason, 'too hard');
    reopen(d, 'FB-001', T, 'changed my mind');
    assert.equal(d.items[0].status, 'open');
    assert.equal(d.items[0].wontfixReason, undefined);
    assert.throws(() => reopen(d, 'FB-001', T), /already open/);
  });
  test('removeCheck', () => {
    const d = base();
    setCheck(d, 'FB-001', { type: 'cmd', cmd: 'true' }, T);
    d.items[0].status = 'verified';
    assert.equal(removeCheck(d, 'FB-001', T).status, 'unchecked');
    assert.throws(() => removeCheck(d, 'FB-001', T), /no check/);
  });
  test('getItem errors', () => {
    const d = base();
    assert.throws(() => getItem(d, 'FB-099'), /no item FB-099/);
    assert.throws(() => getItem(d, 'zzz'), /not an item id/);
    assert.equal(getItem(d, '2').id, 'FB-002');
  });
});

describe('verify', () => {
  const setup = (files = {}) => {
    const root = tmpDir();
    write(root, { 'a.txt': 'alpha\n', ...files });
    const d = ledger();
    add(d, '- The page should say alpha\n- The page should say beta\n- There is no check at all here\n- That item is gone from the page');
    setCheck(d, 'FB-001', { type: 'grep', glob: 'a.txt', contains: 'alpha' }, T);
    setCheck(d, 'FB-002', { type: 'grep', glob: 'a.txt', contains: 'beta' }, T);
    return { root, d };
  };
  const go = (d, root, build, extra = {}) => verify(d, { root, build, at: T, ...extra });

  test('runs every check, statuses follow the table, build is recorded', async () => {
    const { root, d } = setup();
    claim(d, 'FB-001', { at: T });
    claim(d, 'FB-003', { at: T });
    const run = await go(d, root, 'b1');
    const st = Object.fromEntries(d.items.map((i) => [i.id, i.status]));
    assert.deepEqual(st, { 'FB-001': 'verified', 'FB-002': 'failing', 'FB-003': 'unchecked', 'FB-004': 'open' });
    assert.deepEqual(run.summary.verified, 1);
    assert.equal(d.items[0].verifiedBuild, 'b1');
    assert.deepEqual(d.items[0].lastCheck, { build: 'b1', outcome: 'pass', detail: 'found in 1/1 file(s)' });
    assert.equal(d.builds.length, 1);
    assert.equal(d.builds[0].verified, 1);
    assert.equal(d.builds[0].failing, 1);
    assert.equal(d.builds[0].unchecked, 1);
    assert.match(buildLine(d.builds[0]), /^Build b1: 1 verified, 1 failing, 1 claimed without a check, 1 open$/);
  });
  test('previously verified items are re-run and regressions are detected', async () => {
    const { root, d } = setup();
    await go(d, root, 'b1');
    assert.equal(d.items[0].status, 'verified');
    write(root, { 'a.txt': 'something else\n' });
    const run = await go(d, root, 'b2');
    assert.equal(d.items[0].status, 'regressed');
    assert.deepEqual(run.newlyRegressed, ['FB-001']);
    assert.equal(d.items[0].history.at(-1).event, 'regressed');
    // staying broken is not "newly" regressed
    const again = await go(d, root, 'b3');
    assert.deepEqual(again.newlyRegressed, []);
    assert.equal(d.items[0].status, 'regressed');
    // fixed again
    write(root, { 'a.txt': 'alpha again\n' });
    await go(d, root, 'b4');
    assert.equal(d.items[0].status, 'verified');
    assert.deepEqual(d.builds.map((b) => b.label), ['b1', 'b2', 'b3', 'b4']);
    assert.deepEqual(d.builds[1].newlyRegressed, ['FB-001']);
  });
  test('re-running the same build label replaces the record but keeps newly-regressed ids', async () => {
    const { root, d } = setup();
    await go(d, root, 'b1');
    write(root, { 'a.txt': 'x\n' });
    await go(d, root, 'b2');
    await go(d, root, 'b2');
    assert.equal(d.builds.length, 2);
    assert.deepEqual(d.builds[1].newlyRegressed, ['FB-001']);
  });
  test('wontfix items are never run', async () => {
    const { root, d } = setup();
    wontfix(d, 'FB-001', 'nah', T);
    const run = await go(d, root, 'b1');
    assert.equal(d.items[0].status, 'wontfix');
    assert.ok(!run.results.some((r) => r.id === 'FB-001'));
  });
  test('--only by id and by status; unknown tokens are errors; no build record for partial runs', async () => {
    const { root, d } = setup();
    await go(d, root, 'b1');
    const run = await go(d, root, 'partial', { only: ['FB-001'] });
    assert.deepEqual(run.results.map((r) => r.id), ['FB-001']);
    assert.equal(d.builds.length, 1);
    assert.deepEqual(selectItems(d, ['failing']).map((i) => i.id), ['FB-002']);
    assert.deepEqual(selectItems(d, ['fb-1,open']).map((i) => i.id), ['FB-001', 'FB-003', 'FB-004']);
    assert.throws(() => selectItems(d, ['FB-099']), /no item/);
    assert.throws(() => selectItems(d, ['bogus']), /neither an item id nor a status/);
  });
  test('dry run executes nothing and changes nothing', async () => {
    const { root, d } = setup();
    const before = JSON.stringify(d);
    const run = await go(d, root, 'b1', { dryRun: true });
    assert.equal(JSON.stringify(d), before);
    assert.ok(run.results.every((r) => r.outcome === 'none'));
    assert.match(run.results[0].check, /grep: a\.txt/);
  });
  test('a skipped check (e.g. no screensweep report) leaves status alone and is reported', async () => {
    const { root, d } = setup();
    setCheck(d, 'FB-004', { type: 'screensweep', route: '/', noIssue: 'overflow' }, T);
    claim(d, 'FB-004', { at: T });
    const run = await go(d, root, 'b1');
    assert.equal(getItem(d, 'FB-004').status, 'claimed');
    assert.deepEqual(run.skipped, ['FB-004']);
    assert.ok(ciFailures(run.summary, run).some((r) => /skipped/.test(r)));
    assert.deepEqual(ciFailures(run.summary, run, { allowSkips: true }).filter((r) => /skipped/.test(r)), []);
  });
  test('a verified item whose check becomes skipped stays verified (not silently regressed)', async () => {
    const { root, d } = setup();
    setCheck(d, 'FB-004', { type: 'screensweep', route: '/', noIssue: 'overflow' }, T);
    d.items[3].status = 'verified';
    await go(d, root, 'b1');
    assert.equal(d.items[3].status, 'verified');
  });
  test('check that cannot run counts as a failure', async () => {
    const { root, d } = setup();
    d.items[1].check = { type: 'grep', glob: 'a.txt', contains: '(', regex: true };
    await go(d, root, 'b1');
    assert.equal(d.items[1].status, 'failing');
    assert.match(d.items[1].lastCheck.detail, /invalid check/);
  });
  test('onResult is called per item; verbose passes the log through', async () => {
    const { root, d } = setup();
    setCheck(d, 'FB-003', { type: 'cmd', cmd: 'true' }, T);
    const seen = [];
    const logs = [];
    await go(d, root, 'b1', { onResult: (r) => seen.push(r.id), verbose: true, log: (l) => logs.push(l) });
    assert.deepEqual(seen, ['FB-001', 'FB-002', 'FB-003', 'FB-004']);
    assert.deepEqual(logs, ['$ true']);
  });
  test('suspect items still fail CI after verify passes', async () => {
    const { root, d } = setup();
    claim(d, 'FB-001', { at: T });
    await go(d, root, 'b1');
    add(d, 'Still broken:\n- The page should say alpha', 'list-2');
    // round 3 M2: the user's report makes it "regressed (reported)", not a suspect check yet
    assert.equal(d.items[0].status, 'regressed');
    assert.equal(d.items[0].reported, true);
    assert.equal(d.items[0].suspect, undefined);
    // the check still passes: the user and the check disagree. Open, marked *, and a new claim is needed (L4)
    const early = await go(d, root, 'b1b');
    assert.equal(d.items[0].status, 'open');
    assert.equal(d.items[0].suspect, true);
    assert.match(d.items[0].lastCheck.detail, /check passes but you reported it broken/);
    assert.match(d.items[0].lastCheck.detail, /needs a new claim/);
    assert.equal(early.summary.verified, 0);
    claim(d, 'FB-001', { at: T });
    const run = await go(d, root, 'b2');
    assert.equal(d.items[0].status, 'verified');
    assert.ok(ciFailures(run.summary, run).some((r) => /re-raised/.test(r)));
  });
});

describe('summaries and rendering', () => {
  const doc = () => {
    const d = ledger();
    add(d, '## Home\n- Logo is a one off\n- Button b should be two lines\n- Menu c should show three items\n- Screen d shows four tabs\n- Page e should be five wide\n- Footer f is six px high\n- Header g should be seven px');
    const st = ['regressed', 'failing', 'unchecked', 'claimed', 'open', 'verified', 'wontfix'];
    d.items.forEach((it, i) => (it.status = st[i]));
    d.items[6].wontfixReason = 'out of scope';
    d.items[5].suspect = true;
    d.items[1].check = { type: 'cmd', cmd: 'false' };
    d.items[1].lastCheck = { build: 'b1', outcome: 'fail', detail: 'exit 1' };
    d.builds.push({ label: 'b1', at: T, verified: 1, failing: 1, regressed: 1, unchecked: 1, claimed: 1, open: 1, wontfix: 1, suspect: 1, newlyRegressed: ['FB-001'], skipped: [] });
    return d;
  };
  test('summarize counts every status', () => {
    assert.deepEqual(summarize(doc()), { regressed: 1, failing: 1, unchecked: 1, claimed: 1, open: 1, verified: 1, wontfix: 1, suspect: 1, triage: 0, openNoCheck: 1, total: 7 });
  });
  test('LEDGER.md orders by urgency, marks unchecked clearly, and is deterministic', () => {
    const md = renderLedgerMd(doc());
    const order = ['Regressed', 'Failing', 'Claimed done, NO CHECK', 'Claimed, not yet verified', 'Open', 'Verified', "Won't fix"].map((h) => md.indexOf(`## ${h}`));
    assert.ok(order.every((n) => n > 0));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.match(md, /not counted as done/);
    assert.match(md, /reason: out of scope/);
    assert.match(md, /last run \(b1\): fail: exit 1/);
    assert.equal(md, renderLedgerMd(doc()));
  });
  test('report text, md and json', () => {
    const d = doc();
    const t = reportText(d);
    assert.match(t, /1 verified, 1 regressed, 1 failing, 1 claimed without a check, 1 claimed, 1 open, 1 wontfix, 1 re-raised after verification/);
    assert.match(t, /Needs attention/);
    assert.match(t, /Build b1: 1 verified, 1 regressed \(new: FB-001\)/);
    assert.match(reportText(d, { md: true }), /^# fixledger report/);
    const j = reportJson(d);
    assert.equal(j.summary.total, 7);
    assert.equal(j.items[5].suspect, true);
    assert.equal(j.items[1].check, 'cmd: false');
  });
});
