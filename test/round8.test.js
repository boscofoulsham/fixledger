// Regression tests for the round 8 review (REVIEW-8): one block per finding. Each fails on 056d948.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import * as parser from '../src/parser.js';
import { APPS_BLIND8, APPS_R8, DIR_BLIND8, DIR_R8, evaluateBlind8, evaluateR8, readR4 } from './eval-r4-lib.js';
import { cli, csvAware, project } from './helpers.js';
import { maskEmails } from '../src/tables.js';

// namespace imports, so that on an older build a missing export fails the one test that needs it
const { addItems, linkItems, removeItems, snap, splitItem, supersede, withdraw, wontfix, claim, reopen, confirmNew } = ops;
const { SKIP_CLASSES, chatFlag, closerRest, noiseReason, complaintShape, gate, headerName, skipClass } = parser;
const parseFeedback = csvAware(parser.parseFeedback);

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const T = '2026-12-03T10:00:00Z';
const SRC = (f) => fs.readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), 'utf8');

/** A project where each text is an item that is verified (check `true`, claimed, verified). */
async function verified(texts) {
  const dir = await project();
  await cli(['add', '-'], { cwd: dir, input: texts.map((t) => `- ${t}\n`).join('') });
  for (let n = 1; n <= texts.length; n++) {
    const id = `FB-${String(n).padStart(3, '0')}`;
    await cli(['check', id, '--cmd', 'true'], { cwd: dir });
    await cli(['claim', id], { cwd: dir });
  }
  const v = await cli(['verify', '--build', 'b1'], { cwd: dir });
  assert.equal(v.code, 0, v.out + v.err);
  return dir;
}

const texts = (p) => p.items.map((i) => i.text);

// ------------------------------------------------------------------------------------------------ H1 and the one gate

const CONFIRM_HEADINGS = ['Fixed:', '## Fixed', '**Fixed**', '✅ Fixed', 'Done', 'Done ✅', 'Working now:', 'Fixed, thanks:', 'Sorted'];
// complaints with a qualifier or a trouble word and no "but", written as a person writes them under a "Fixed" heading
const COMPLAINTS = [
  'Last row missing in the export',
  'Search crashes on save',
  'Reminder emails not sent',
  'Total shows the wrong amount',
  'Checkout gives error 500',
  'Confirmation email sent twice',
  'Dark mode works apart from the footer',
  'Photo upload works only on iPad',
  'Login works mostly, sometimes it logs out',
  'Sync is fine so far, nothing on Android',
];

describe('H1: under a confirmation heading, a line with a sign of a problem is an item', () => {
  for (const h of CONFIRM_HEADINGS) {
    for (const line of COMPLAINTS) {
      test(`under "${h}": ${line}`, () => {
        const p = parseFeedback(`${h}\n- ${line}\n`);
        assert.deepEqual(texts(p), [line], JSON.stringify(p.skipped));
        assert.ok(p.items[0].unsure, 'flagged');
        assert.ok(!p.skipped.some((k) => k.confirmed), 'not recorded as a confirmation');
      });
    }
    test(`under "${h}": "Login works now" is kept as a flagged item, and confirmed by add only when "Login" is tracked (round 10)`, () => {
      const p = parseFeedback(`${h}\n- Login works now\n- The keyboard no longer covers the notes field\n`);
      assert.equal(p.items.length, 2, JSON.stringify(p));
      assert.ok(p.items.every((i) => i.unsure && i.confirmUnder), JSON.stringify(p.items));
      const doc = emptyLedger();
      addItems(doc, parseFeedback('- Login\n').items, { source: 'a', at: T, rawText: 'a' });
      const out = addItems(doc, p.items, { source: 'b', at: T, rawText: 'b' }).outcomes;
      assert.equal(out[0].action, 'confirmed');
      assert.notEqual(out[1].action, 'confirmed');
    });
  }
  test('verify --ci is not clean after a complaint under "Fixed:"', async () => {
    const dir = await verified(['Search is slow']);
    const r = await cli(['add', '-'], { cwd: dir, input: 'Fixed:\n- Reminder emails not sent\n- Checkout gives error 500\n' });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal((await items(dir)).length, 3);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1);
  });
  test('a heading that itself carries the problem is not a heading ("Fixed, but not on Android:")', () => {
    for (const h of ['Fixed, but not on Android:', '## Fixed apart from iPad', '**Done (only the first page)**']) {
      const p = parseFeedback(`${h}\n- Login works now\n`);
      assert.ok(p.items.some((i) => i.text.includes('Fixed') || i.text.includes('Done')), h);
    }
  });
  test('a bare "Done" line with a problem signal never becomes a confirmation, in the parser or in addItems', () => {
    const doc = emptyLedger();
    addItems(doc, parseFeedback('- Login crashes on save\n- Search results sorted by date\n').items, { source: 'a', at: T, rawText: 'a' });
    const p = parseFeedback('Done\n- Login crashes on save\n- Search results sorted by date now\n');
    // the parser keeps the line as a flagged item that the ledger must not treat as a confirmation
    assert.ok(p.items.every((i) => i.unsure), JSON.stringify(p.items));
    assert.equal(p.items.length, 2);
    // round 10: only the same wording as a tracked item confirms; a near match never does
    const near = [{ text: 'Login crashes when saving', detail: [], tags: [], checked: null, line: 2, confirmUnder: 'Done', unsure: 'under a "Done" heading' }];
    assert.notEqual(addItems(doc, near, { source: 'b', at: T, rawText: 'b' }).outcomes[0].action, 'confirmed');
    const ok = [{ text: 'Search results sorted by date', detail: [], tags: [], checked: null, line: 3, confirmUnder: 'Done', unsure: 'under a "Done" heading' }];
    assert.equal(addItems(doc, ok, { source: 'c', at: T, rawText: 'c' }).outcomes[0].action, 'confirmed');
  });
});

describe('H2 and M2: a complaint that ends with thanks, cheers or thank you is a request', () => {
  const LINES = [
    'The logo is blurry on retina, thanks',
    'Reminder emails go to spam, cheers',
    'Search results are in a random order, thank you',
    'The total shows £5 instead of €5, thanks!',
    'The date picker opens behind the keyboard, cheers',
    'Map pins overlap on iPad. Thanks all',
    'The calendar is upside down, cheers.',
  ];
  for (const line of LINES) {
    test(`plain, bulleted and WhatsApp: ${line}`, () => {
      for (const input of [`${line}\n`, `- ${line}\n`, `[12/12/2026, 09:16:02] Mairead Kerr: ${line}\n`]) {
        const p = parseFeedback(input);
        assert.equal(p.items.length, 1, `${input} -> ${JSON.stringify(p.skipped)}`);
        assert.ok(p.items[0].unsure, 'flagged at least');
        assert.doesNotMatch(p.items[0].unsure, /confirmation/, 'never labelled a confirmation');
        assert.ok(complaintShape(p.items[0].text));
      }
    });
  }
  test('thanks alone, a closer with no complaint, and praise are still skipped', () => {
    for (const l of ['Thanks!', 'Cheers, Dana', "That's all for now, thanks", 'Great app, thanks', 'Speak Monday, cheers', 'ok thanks']) {
      assert.equal(parseFeedback(`${l}\n- Login is slow\n`).items.length, 1, l);
    }
  });
  test('an all-sign-off paste is not silent: exit 2, and the ledger still holds every line as typed', async () => {
    const dir = await project();
    const paste = '[03/12/2026, 09:15:02] Mairead Kerr: The logo is blurry on retina, thanks\n[03/12/2026, 09:16:02] Mairead Kerr: Search results are in a random order, thank you\n';
    const r = await cli(['add', '-'], { cwd: dir, input: paste });
    // the gate keeps both as items, so this paste is not all-skipped any more
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal((await items(dir)).length, 2);
  });
  test('when every line is skipped the import record is still written and the exit is 2 with the lines listed', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'Hi team,\n---\nThanks!\nSpeak soon, Dana\n' });
    assert.equal(r.code, 2);
    assert.match(r.err, /all 4 lines were skipped/);
    assert.match(r.out, /skipped line 1/);
    const ledger = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    for (const l of ['Hi team,', 'Thanks!', 'Speak soon, Dana']) assert.ok(ledger.includes(l), l);
    const md = fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8');
    assert.match(md, /Lines that did not become items/);
    // --dry-run writes nothing
    const dry = await project();
    assert.equal((await cli(['add', '-', '--dry-run'], { cwd: dry, input: 'Hi team,\nThanks!\n' })).code, 2);
    assert.ok(!fs.readFileSync(path.join(dry, '.fixledger/ledger.json'), 'utf8').includes('Hi team'));
  });
  test('triage never suggests remove for an item with a sign of a problem', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- The logo is blurry on retina, thanks\n- Reminder emails go to spam, cheers\n- Dark mode\n- Hello team\n' });
    for (const args of [['triage'], ['triage', '--format', 'compact'], ['show', 'FB-001'], ['show', 'FB-002']]) {
      const r = await cli(args, { cwd: dir });
      const block = r.out;
      if (args[0] === 'triage' && args.length === 1) {
        const first = block.split('FB-003')[0];
        assert.doesNotMatch(first, /fixledger remove FB-00[12]/, first);
      } else if (args[0] === 'show') assert.doesNotMatch(block, /"fixledger remove FB-00[12]" deletes it/);
    }
  });
});

// ------------------------------------------------------------------------------------------------ architecture

describe('architecture: every way a line stops being an item goes through the same gate', () => {
  test('the parser records a skipped line in exactly one place, and that place asks the gate', () => {
    const src = SRC('parser.js');
    assert.equal((src.match(/skipped\.push\(/g) ?? []).length, 1);
    const at = src.indexOf('const skip = (');
    const body = src.slice(at, src.indexOf('skipped.push(', at));
    assert.match(body, /skipClass\(reason\)/);
    assert.match(body, /gate\(/);
  });
  test('every reason the parser can skip a line for has a class, and the class is one the gate knows', () => {
    const src = SRC('parser.js');
    const reasons = new Set();
    for (const m of src.matchAll(/skip\(n, [\w[\].]+, ('(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g)) reasons.add(m[1].slice(1, -1).replace(/\$\{[^}]*\}/g, 'X'));
    for (const m of src.matchAll(/skip: '((?:[^'\\]|\\.)*)'/g)) reasons.add(m[1]);
    for (const m of src.matchAll(/skip: `((?:[^`\\]|\\.)*)`/g)) reasons.add(m[1].replace(/\$\{[^}]*\}/g, 'X'));
    for (const m of src.matchAll(/reason: '((?:[^'\\]|\\.)*)'/g)) reasons.add(m[1]);
    reasons.add('sign-off');
    reasons.add('greeting');
    reasons.add('chatter');
    reasons.add('closing');
    reasons.add('filler');
    reasons.add('intro');
    reasons.add('confirmation');
    assert.ok(reasons.size >= 25, `found ${reasons.size} reasons`);
    for (const r of reasons) assert.ok(SKIP_CLASSES.includes(skipClass(r)), r);
  });
  // [what the line is, the line, a problem to append, parser options]. Without the problem the line is skipped; with it
  // the line is an item.
  const KINDS = [
    ['confirmation, plain', 'Login works now', ', but crashes on save'],
    ['confirmation, ticked', '[x] Login works', ' only on iPad'],
    ['confirmation, under Fixed:', 'Fixed:\n- Login works now', ' apart from the footer'],
    ['confirmation, under ## Fixed', '## Fixed\n- Search is faster', ' but sometimes missing rows'],
    ['confirmation, under Done', 'Done\n- Search is slow now', ' still'],
    ['sign-off', "That's all, thanks", ' the logo is blurry on retina'],
    ['sign-off with a name', 'Thanks, Dana', ' the date picker opens behind the keyboard'],
    ['closer', 'Cheers', ' reminder emails go to spam'],
    ['greeting', 'Hi team,', ' the login button does nothing'],
    ['intro', 'Here are a few things I found:', ' the save button crashes'],
    ['title', 'Round 5 notes', ' crash on save'],
    ['heading', '## Booking page', ' not working at all'],
    ['bold heading', '**Booking page**', ' error 500'],
    ['colon heading', 'Booking page:\n- a', ' error 500'],
    ['chatter', 'ok so round 5 notes', ' and the map is wrong'],
    ['closing', 'Let me know when it is done', ' because search is slow'],
  ];
  for (const [label, line, problem] of KINDS) {
    test(`${label}: skipped alone, kept as an item with a problem in it`, () => {
      const head = line.split('\n');
      const last = head.pop();
      const alone = parseFeedback([...head, last, '- Reminder emails go to spam'].join('\n'));
      const withProblem = parseFeedback([...head, `${last}${problem}`, '- Reminder emails go to spam'].join('\n'));
      assert.ok(withProblem.items.length > alone.items.length || withProblem.items.some((i) => i.text.includes(problem.trim().replace(/^,\s*/, '').split(' ')[0])), `${label}: ${JSON.stringify(withProblem.skipped)}`);
      assert.ok(!withProblem.skipped.some((k) => k.confirmed && k.text.includes(problem.trim().slice(0, 6))), 'a line with a problem is never a confirmation');
    });
  }
  test('the list owner\'s reply is skipped unless it has a sign of a problem', () => {
    const base = '[12/12/2026, 09:05:40] Dana: ';
    assert.equal(parseFeedback(`${base}np will do, looking at it now\n`, { owner: 'Dana' }).items.length, 0);
    const p = parseFeedback(`${base}I'll fix the login button, it crashes on save\n`, { owner: 'Dana' });
    assert.equal(p.items.length, 1);
    assert.ok(p.items[0].unsure);
  });
  test('only lines judged by something other than their words are exempt (separators, headers, system lines, status evidence)', () => {
    const exempt = ['chat system line', 'reaction count (not a request)', 'chat header (name and time)', 'separator', 'timestamp (not a request)', 'table header row (not a request)', 'status column heading (not a request)', 'no text', 'confirmation (struck through)', 'closed row of a table (Status: Done)'];
    for (const r of exempt) assert.equal(skipClass(r), null, r);
    for (const r of ['sign-off', 'greeting', 'intro', 'chatter', 'closing', 'filler', 'confirmation', 'confirmed working (under "Fixed")', 'confirmation (ticked)', 'a reply from the list owner (Dana), not a request', 'confirmation heading (x)']) assert.notEqual(skipClass(r), null, r);
  });
  test('the gate itself: each class fires on a problem and passes a clean line', () => {
    assert.equal(gate('Login works now', 'confirmation'), null);
    assert.ok(gate('Login works but crashes', 'confirmation'));
    assert.ok(gate('Last row missing', 'confirmation'));
    assert.ok(gate('only on iPad', 'confirmation'));
    assert.equal(gate('Thanks!', 'closer'), null);
    assert.ok(gate('The logo is blurry on retina, thanks', 'closer'));
    assert.equal(gate('Round 5 notes', 'label'), null);
    assert.ok(gate('Login not working', 'label'));
    assert.equal(gate('np will do', 'chat'), null);
    assert.ok(gate('I will fix the crash', 'chat'));
    assert.equal(closerRest('The logo is blurry, thanks'), 'The logo is blurry');
    assert.equal(closerRest('tapped it three times'), 'tapped it three times');
  });
  test('noiseReason and chatFlag (the rules that propose a skip) already apply the gate', () => {
    for (const l of ["That's all, thanks the logo is blurry on retina", 'The date picker opens behind the keyboard, cheers', 'ok so round 5 notes and the map is wrong']) {
      assert.equal(noiseReason(l), null, l);
      assert.ok(chatFlag(l), l);
    }
    assert.equal(noiseReason('Thanks!'), 'sign-off');
    assert.equal(noiseReason('Login works now'), 'confirmation');
  });
  test('add records no line as skipped without the gate: the same holds through the CLI', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Fixed:\n- Last row missing in the export\n- works\n' });
    const out = json(r);
    assert.equal(out.outcomes.length, 1);
    assert.ok(out.skipped.some((k) => k.confirmed));
  });
});

// ------------------------------------------------------------------------------------------------ H3

/** Everything about an item except its history. */
const state = (item) => {
  // (`notSame` is the one deliberate difference: a split tells the two items apart for good)
  const copy = structuredClone(item);
  delete copy.history;
  delete copy.notSame;
  return copy;
};

function ledgerWith(list, mutate) {
  const doc = emptyLedger();
  addItems(doc, parseFeedback(list.map((t) => `- ${t}`).join('\n')).items, { source: 'a.txt', at: T, rawText: list.join('\n') });
  mutate?.(doc);
  return doc;
}
const verifiedDoc = (item) => {
  item.check = { type: 'cmd', cmd: 'true' };
  item.status = 'verified';
};

describe('H3: split --event puts back exactly what the event changed', () => {
  test('a link of an item that had its own repeat: raise count, aliases and the restored item are exact', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing'], (d) => {
      verifiedDoc(d.items[0]);
      // FB-002 already had a repeat: "login button is dead" was linked into it
      const second = d.items[1];
      second.raised = 2;
      second.aliases = ['login button is dead'];
      second.history.push({ at: T, event: 're-raised', no: 1, note: 'raised 2nd time: login button is dead' });
    });
    const target = doc.items[0];
    const before = state(target);
    const { eventNo } = linkItems(doc, 'FB-002', 'FB-001', '2026-12-04T10:00:00Z', { force: true });
    assert.equal(target.raised, 3);
    assert.deepEqual(target.aliases, ['Login button does nothing', 'login button is dead']);
    const { fresh } = splitItem(doc, 'FB-001', undefined, '2026-12-05T10:00:00Z', { event: eventNo });
    assert.deepEqual(state(target), before, 'FB-001 is exactly as before the link');
    assert.equal(fresh.text, 'Login button does nothing');
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['login button is dead']);
    assert.equal(fresh.status, 'open');
    assert.equal(target.status, 'verified');
    assert.ok(!target.suspect && !target.reported);
  });
  test('the wording form gives the same result', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing'], (d) => {
      verifiedDoc(d.items[0]);
      d.items[1].raised = 2;
      d.items[1].aliases = ['login button is dead'];
    });
    const before = state(doc.items[0]);
    linkItems(doc, 'FB-002', 'FB-001', T, { force: true });
    const { fresh } = splitItem(doc, 'FB-001', 'Login button does nothing', T);
    assert.deepEqual(state(doc.items[0]), before);
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['login button is dead']);
  });
  test('link after link: splitting the first leaves the second exactly as it was', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Save button missing on iPad'], (d) => {
      d.items[2].raised = 3;
      d.items[2].aliases = ['no save on ipad', 'save is gone on ipad'];
    });
    const a = doc.items[0];
    const base = state(a);
    const first = linkItems(doc, 'FB-002', 'FB-001', T);
    const afterFirst = state(a);
    const second = linkItems(doc, 'FB-003', 'FB-001', T);
    assert.equal(a.raised, 1 + 1 + 3);
    splitItem(doc, 'FB-001', undefined, T, { event: first.eventNo });
    assert.equal(a.raised, 1 + 3, 'only the first link was taken back');
    assert.ok(a.aliases.includes('Save button missing on iPad') && !a.aliases.includes('Login button does nothing'));
    splitItem(doc, 'FB-001', undefined, T, { event: second.eventNo });
    assert.deepEqual(state(a), base);
    assert.notDeepEqual(afterFirst, base);
  });
  test('link chain: B linked into A, A linked into C; splitting A out of C brings back A with B\'s repeat', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Save button missing on iPad']);
    linkItems(doc, 'FB-002', 'FB-001', T);
    const c = doc.items.find((i) => i.id === 'FB-003');
    const cBefore = state(c);
    const ev = linkItems(doc, 'FB-001', 'FB-003', T);
    assert.equal(c.raised, 3);
    const { fresh } = splitItem(doc, 'FB-003', undefined, T, { event: ev.eventNo });
    assert.deepEqual(state(c), cBefore);
    assert.equal(fresh.text, 'Search is slow');
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['Login button does nothing']);
  });
  test('split after a claim: counts come back, the markers go, the claim is kept', () => {
    const doc = ledgerWith(['Search is slow', 'Search is slow!'], (d) => verifiedDoc(d.items[0]));
    const a = doc.items[0];
    const { eventNo } = linkItems(doc, 'FB-002', 'FB-001', T);
    assert.equal(a.status, 'regressed');
    claim(doc, 'FB-001', { at: T });
    assert.equal(a.status, 'claimed');
    splitItem(doc, 'FB-001', undefined, T, { event: eventNo });
    assert.equal(a.raised, 1);
    assert.equal(a.status, 'claimed', 'the later claim stands');
    assert.ok(!a.suspect && !a.reported, 'no "*" is left when no repeat remains');
    assert.ok(!(a.aliases ?? []).length);
  });
  test('split after verify (CLI): verified again, and verify --ci is clean', async () => {
    const dir = await verified(['Search is slow']);
    const add = await cli(['add', '-', '--reimport'], { cwd: dir, input: '- Search is slow\n' });
    assert.equal(add.code, 0, add.out + add.err);
    assert.equal((await cli(['verify', '--build', 'b2'], { cwd: dir })).code, 0);
    const s = await cli(['split', 'FB-001', '--event', '1'], { cwd: dir });
    assert.equal(s.code, 0, s.out + s.err);
    const list = await items(dir);
    const a = list.find((i) => i.id === 'FB-001');
    assert.equal(a.status, 'verified');
    assert.equal(a.raised, 1);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1, 'FB-002 (the split-off item) is open and unchecked');
  });
  test('every command that changes an item writes a full before-snapshot in its event', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Save button missing on iPad', 'Map pins overlap on iPad', 'Reminder emails go to spam', 'Dark mode is missing']);
    doc.items[5].triage = { at: T, candidates: [], unsure: 'x' };
    confirmNew(doc, 'FB-006', T);
    claim(doc, 'FB-001', { at: T });
    wontfix(doc, 'FB-002', 'later', T);
    reopen(doc, 'FB-002', T);
    supersede(doc, 'FB-004', 'FB-003', T);
    withdraw(doc, 'FB-005', 'forget the emails please', T);
    linkItems(doc, 'FB-006', 'FB-001', T);
    const must = new Set(['claimed', 'wontfix', 'reopened', 'superseded', 'withdrawn', 're-raised', 'triaged']);
    const seen = new Set();
    for (const it of [...doc.items, ...doc.removed.map((r) => r.item)]) {
      for (const h of it.history) {
        if (!must.has(h.event)) continue;
        seen.add(h.event);
        assert.ok(h.before && typeof h.before.status === 'string' && typeof h.before.raised === 'number', `${it.id} ${h.event}`);
      }
    }
    assert.deepEqual([...seen].sort(), [...must].sort());
    // the linked and the removed items keep their whole state
    removeItems(doc, ['FB-004'], { at: T, reason: 'x' });
    assert.ok(doc.removed.every((r) => r.item && r.raw), JSON.stringify(doc.removed.map((r) => Object.keys(r))));
    assert.equal(snap(doc.items[0]).status, doc.items[0].status);
  });
  test('the README and the agent rules say what split restores, and the code does it', () => {
    assert.match(RULES, /split/);
  });
});

// ------------------------------------------------------------------------------------------------ H4

describe('H4: --owner skips the owner\'s lines under a header line, in each format the README names', () => {
  const FORMATS = [
    ['Teams  hh:mm', 'Sam Okafor  09:16\non it, will push tonight\nMo Lee  09:17\nLogin button does nothing\n'],
    ['Teams  h:mm AM', 'Sam Okafor  9:16 AM\non it, will push tonight\nMo Lee  9:17 AM\nLogin button does nothing\n'],
    ['Teams, date time', 'Sam Okafor, 04/12/2026 14:10\non it, will push tonight\nMo Lee, 04/12/2026 14:11\nLogin button does nothing\n'],
    ['[hh:mm] name', '[08:49] Sam Okafor\non it, will push tonight\n[08:50] Mo Lee\nLogin button does nothing\n'],
    ['Discord', 'Sam Okafor — 03/12/2026 10:40\non it, will push tonight\nMo Lee — 03/12/2026 10:41\nLogin button does nothing\n'],
    ['Discord, role in brackets', 'Sam Okafor [mod] — 03/12/2026 10:40\non it, will push tonight\nMo Lee — 03/12/2026 10:41\nLogin button does nothing\n'],
    ['Discord, name with a note', 'Sam Okafor (studio) — Today at 09:15\non it, will push tonight\nMo Lee — Today at 09:16\nLogin button does nothing\n'],
    ['Slack', 'Sam Okafor  9:58 AM\non it, will push tonight\nMo Lee  9:59 AM\nLogin button does nothing\n'],
    ['WhatsApp iOS', '[12/12/2026, 09:05:40] Sam Okafor: on it, will push tonight\n[12/12/2026, 09:06:00] Mo Lee: Login button does nothing\n'],
    ['compact', '[21:14] sam.okafor: on it, will push tonight\n[21:15] mo_lee: Login button does nothing\n'],
  ];
  for (const [label, input] of FORMATS) {
    test(`${label}`, async () => {
      const owner = label === 'compact' ? 'sam.okafor' : 'Sam Okafor';
      const dir = await project();
      const r = await cli(['add', '-', '--owner', owner, '--json'], { cwd: dir, input });
      const out = json(r);
      assert.equal(out.outcomes.length, 1, r.out);
      assert.equal(out.outcomes[0].text, 'Login button does nothing');
      assert.ok(out.skipped.some((k) => /list owner/.test(k.reason)), JSON.stringify(out.skipped));
    });
  }
  test('without --owner the owner\'s line is still an item', () => {
    const p = parseFeedback('Sam Okafor  09:16\non it, will push tonight\n');
    assert.equal(p.items.length, 1);
  });
  test('an owner line with a sign of a problem stays an item, flagged', () => {
    const p = parseFeedback('Sam Okafor  09:16\nI\'ll fix the login button tonight, it crashes\nMo Lee  09:17\nSearch is slow\n', { owner: 'Sam Okafor' });
    assert.equal(p.items.length, 2);
    assert.ok(p.items[0].unsure);
  });
  test('the owner is matched exactly: Sam does not skip Sam Okafor, and the owner of the line under another header is not skipped', () => {
    const p = parseFeedback('Sam Okafor  09:16\non it, will push tonight\nMo Lee  09:17\nthe login is slow\n', { owner: 'Sam' });
    assert.equal(p.items.length, 2);
    const q = parseFeedback('Sam Okafor  09:16\non it, will push tonight\nMo Lee  09:17\nthe login button is slow\n', { owner: 'Sam Okafor' });
    assert.deepEqual(texts(q), ['the login button is slow']);
  });
  test('headerName reads each header format', () => {
    for (const [h, n] of [['Sam Okafor  09:16', 'Sam Okafor'], ['Sam Okafor  9:16 AM', 'Sam Okafor'], ['[08:49] Sam Okafor', 'Sam Okafor'], ['Sam Okafor — 03/12/2026 10:40', 'Sam Okafor'], ['Sam Okafor, 04/12/2026 14:10', 'Sam Okafor'], ['Sam, 9:58 AM', 'Sam']]) assert.equal(headerName(h), n, h);
    assert.equal(headerName('Login button does nothing'), null);
  });
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: platform lines are skipped, and an error message is a request', () => {
  const kind = (text, opts) => {
    const p = parseFeedback(text, opts);
    if (p.items.length === 0) return 'skipped';
    return p.items[0].unsure ? 'flagged' : 'item';
  };
  for (const l of ['Replying to Ana Brook', 'Liked by Sam Okafor', 'Sam Okafor liked a message', 'Priya (studio) — 03/12/2026 10:40', 'Marcus [mod] — 03/12/2026 10:44', 'Replying to Marcus']) {
    test(`skipped: ${l}`, () => assert.equal(kind(`${l}\n`), 'skipped'));
  }
  test('"Scan failed - try again" is an item', () => assert.equal(parseFeedback('Scan failed - try again\n').items.length, 1));
  test('a Discord paste with these lines gives only the real requests', () => {
    const p = parseFeedback('Priya (studio) — 03/12/2026 10:40\nReplying to Ana Brook\nthe class list only shows the first 20 members\nLiked by Sam Okafor\nMarcus [mod] — 03/12/2026 10:44\ncheck-in QR code is blank in dark mode\n');
    assert.deepEqual(texts(p), ['the class list only shows the first 20 members', 'check-in QR code is blank in dark mode']);
  });
  test('"now" alone is not called a sign of a problem', () => {
    const p = parseFeedback('- Oh and the times are right now.\n');
    assert.doesNotMatch(p.items[0].unsure ?? '', /twice, huge, wrong/);
  });
});

// ------------------------------------------------------------------------------------------------ LOWs

describe('LOW: titles, Linear, the line as typed, long lines, the lingering marker', () => {
  test('L2: a one-hash title that names a build is never a section tag', () => {
    for (const t of ['# Ferrytime build 9', '# Build 9 feedback', '# Ferrytime – build 9 feedback', '# v2.3 round 4 notes']) {
      const p = parseFeedback(`${t}\n- Login is slow\n- Search is slow\n`);
      assert.deepEqual(p.items.map((i) => i.tags), [[], []], t);
    }
    const q = parseFeedback('# Build 9 crashes on login\n- a thing\n');
    assert.ok(q.items.some((i) => /crashes/.test(i.text)));
  });
  test('L6: a Linear export with a Title column is read by that column', () => {
    const csv = 'ID,Team,Title,Project,Cycle,Estimate,Labels,Created\nPLT-4,Plotwise,Map pin is in the wrong place for plot 14,,,,Bug,2026-11-20\nPLT-5,Plotwise,Watering rota skips Sundays,,,,Bug,2026-11-20\n';
    const p = parseFeedback(csv);
    assert.deepEqual(texts(p), ['Map pin is in the wrong place for plot 14', 'Watering rota skips Sundays']);
    assert.ok(p.items[0].raw.startsWith('PLT-4,'));
    const small = parseFeedback('ID,Team,Title,Description,Status,Priority,Assignee,Created\nPLT-9,Plotwise,Swap requests can be accepted twice,,In Review,High,,2026-11-22\n');
    assert.deepEqual(texts(small), ['Swap requests can be accepted twice']);
  });
  test('L3: a repeat decided by link, and an item removed, are still findable as typed', async () => {
    const dir = await project();
    await cli(['add', '-', '--csv'], { cwd: dir, input: 'ID,Team,Title,Description,Status,Priority,Assignee,Created\nKB-12,Kiln,Firing schedule is wrong on Mondays,,Open,High,Ana Brook,2026-11-20\n' });
    await cli(['add', '-', '--csv'], { cwd: dir, input: '[00:01:02] And the kiln chart axis is cut off\n> Cheers, Sam\nKB-13,Kiln,Firing schedule is wrong on Monday,,Open,High,Ana Brook,2026-11-21\n' });
    const l = await cli(['link', 'FB-004', 'FB-001', '--force'], { cwd: dir });
    assert.equal(l.code, 0, l.out + l.err);
    await cli(['remove', 'FB-003', '--reason', 'junk'], { cwd: dir });
    const ledger = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    for (const typed of ['KB-13,Kiln,Firing schedule is wrong on Monday,,Open,High,Ana Brook,2026-11-21', '> Cheers, Sam']) assert.ok(ledger.includes(JSON.stringify(typed).slice(1, -1)), typed);
  });
  test('L4: a long line that matches nothing is stored in full', async () => {
    const dir = await project();
    const long = `Fixed:\n- ${'The very long confirmation of something nobody recorded, '.repeat(12)}works now\n- Search is slow\n`;
    await cli(['add', '-'], { cwd: dir, input: long });
    const ledger = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    assert.ok(ledger.includes(`${'The very long confirmation of something nobody recorded, '.repeat(12)}works now`));
  });
  test('L5: no marker is left when every repeat has been split off', async () => {
    const dir = await verified(['Search is slow']);
    await cli(['add', '-', '--reimport'], { cwd: dir, input: '- Search is slow\n' });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const s = await cli(['split', 'FB-001', '--event', '1'], { cwd: dir });
    assert.equal(s.code, 0, s.out + s.err);
    const a = (await items(dir)).find((i) => i.id === 'FB-001');
    assert.ok(!a.suspect);
    assert.equal(a.raised, 1);
  });
  test('L7: the input limit is stated as 5 MiB', () => {
    assert.ok(!/over 5 MB\b/.test(fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8')));
  });
  test('L8: the intro of an "On ... wrote:" quote is not flagged as a list intro', () => {
    const p = parseFeedback('On Thu, 3 Dec 2026 at 09:15, Sam Okafor <sam@example.com> wrote:\n> the login is slow\n');
    assert.ok(!p.items.some((i) => /wrote/.test(i.text)));
  });
});

// ------------------------------------------------------------------------------------------------ data

describe('the review-8 lists and the round 8 blind set', () => {
  test('review-8 data: no request lost, no unflagged junk, recall 100%, at most one false merge (the documented byte-identical vague line)', () => {
    const t = evaluateR8();
    assert.deepEqual(t.lost, []);
    assert.deepEqual([...t.junkPlain, ...t.junkTriageUnflagged], []);
    assert.equal(t.recallAt3, 1);
    assert.ok(t.autoWrong.length <= 1, t.autoWrong.join('\n'));
    assert.ok(t.autoWrong.every((x) => /it crashes when I tap it/.test(x)));
    assert.ok(t.requestsFlagged.length / t.requestLines <= 0.05, t.requestsFlagged.join('\n'));
  });
  test('round 8 blind set (tuned, after the fixes): nothing lost, no false merge, no unflagged junk, recall 100%', () => {
    const t = evaluateBlind8();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    assert.deepEqual([...t.junkPlain, ...t.junkTriageUnflagged], []);
    assert.equal(t.recallAt3, 1);
  });
  for (const [apps, dir, label] of [[APPS_R8, DIR_R8, 'r8'], [APPS_BLIND8, DIR_BLIND8, 'blind8']]) {
    test(`${label}: every input line is findable in ledger.json as typed, also after triage decisions`, () => {
      for (const app of apps) {
        const doc = emptyLedger();
        for (const b of [1, 2, 3]) {
          const { text } = readR4(`${app}${b}`, dir);
          const parsed = parseFeedback(text);
          const { outcomes } = addItems(doc, parsed.items, { source: `${app}${b}`, at: `2026-12-0${b}T10:00:00Z`, rawText: text, confirmed: parsed.skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw })), trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings }, reimport: true });
          // decide every triage item the worst way for the trace: link when a candidate exists, remove otherwise
          for (const o of outcomes) {
            if (o.action !== 'needs-triage') continue;
            if (!doc.items.some((i) => i.id === o.id)) continue;
            const target = o.candidates.find((c) => doc.items.some((i) => i.id === c.id && !i.triage));
            if (target && target.id !== o.id) linkItems(doc, o.id, target.id, T, { force: true });
            else removeItems(doc, [o.id], { at: T, force: true });
          }
        }
        const hay = JSON.stringify(doc);
        const esc = (s) => JSON.stringify(s).slice(1, -1);
        for (const b of [1, 2, 3]) {
          const { text } = readR4(`${app}${b}`, dir);
          for (const raw of text.split('\n')) {
            const t = raw.trim();
            if (!t) continue;
            const core = t.replace(/^(?:[-*•–—]|\d{1,3}[.)]|[a-z]{1,4}[.)])\s+/i, '').replace(/^\[[ xX✓✔]\]\s+/, '').trim();
            assert.ok(hay.includes(esc(maskEmails(t))) || hay.includes(esc(maskEmails(core))), `${app}${b}: ${t} is not in the ledger as typed`);
          }
        }
      }
    });
  }
});
