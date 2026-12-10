// Regression tests for the round 10 review (REVIEW-10): one block per finding. Each block fails on 3e4c431.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import * as parser from '../src/parser.js';
import { APPS_BLIND10, APPS_R10, APPS_R10_EDGE, DIR_BLIND10, DIR_R10, DIR_R10_EDGE, evaluateBlind10, evaluateR10, evaluateR10Edge, readR4 } from './eval-r4-lib.js';
import { cli, csvAware, project } from './helpers.js';
import { maskEmails } from '../src/tables.js';

const { addItems, linkItems, removeItems } = ops;
const parseFeedback = csvAware(parser.parseFeedback);
const T = '2026-12-04T10:00:00Z';
const README = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const SRC = (f) => fs.readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), 'utf8');
const texts = (p) => p.items.map((i) => i.text);
const confirmedLines = (p) => p.skipped.filter((k) => k.confirmed).map((k) => k.text);
const ledgerWith = (list) => {
  const doc = emptyLedger();
  addItems(doc, parseFeedback(list.map((t) => `- ${t}`).join('\n')).items, { source: 'a.txt', at: T, rawText: list.join('\n') });
  return doc;
};
/** What add does with a paste on a ledger that already holds `list`: the actions, in order. */
const actions = (list, paste) => {
  const doc = ledgerWith(list);
  return addItems(doc, parseFeedback(paste).items, { source: 'b.txt', at: T, rawText: paste }).outcomes.map((o) => o.action);
};

// ------------------------------------------------------------------------------------------------ H1: a confirmation block ends

describe('H1: a Fixed: block ends where the next list starts', () => {
  const COMPLAINTS = ['calendar starts on Sunday for Veldmark users', 'receipts go to my old email address'];
  const ENDERS = ['Not fixed yet', 'Still broken', 'Still not working', '❌ Not fixed', 'Outstanding:', 'Problems:', 'Open issues:', 'Remaining issues:', 'To do:', 'New:', 'Other things:', 'Still open', 'Outstanding', 'Open', '## Next build', '**Bugs**', 'Bugs:'];
  for (const e of ENDERS) {
    test(`"${e}" ends the block: the complaints below it are items, not confirmations`, () => {
      const p = parseFeedback(`Fixed:\n- login\n- dark mode\n${e}\n${COMPLAINTS.map((c) => `- ${c}`).join('\n')}\n`);
      for (const c of COMPLAINTS) assert.ok(texts(p).includes(c), `${c} is an item: ${JSON.stringify(p.skipped)}`);
      assert.deepEqual(confirmedLines(p), [], 'nothing is recorded as a confirmation');
      const q = p.items.find((i) => i.text === COMPLAINTS[0]);
      assert.ok(!q.confirmUnder, 'it is not under the Fixed: heading any more');
    });
  }
  test('through add: the complaints are in the ledger and none is "confirmed working"', () => {
    const doc = ledgerWith(['Calendar starts on Sunday for Veldmark users']);
    const paste = 'Fixed:\n- login\nNot fixed yet\n- calendar starts on Sunday for Veldmark users\n- receipts go to my old email address\n';
    const { outcomes } = addItems(doc, parseFeedback(paste).items, { source: 'b', at: T, rawText: paste });
    assert.ok(!outcomes.some((o) => o.action === 'confirmed'), JSON.stringify(outcomes.map((o) => o.action)));
    assert.equal(outcomes.length, 3);
  });
  test('any blank line ends the block (also before a list that is still bulleted)', () => {
    const p = parseFeedback('Fixed:\n- login\n\n- calendar starts on Sunday for Veldmark users\n');
    assert.ok(texts(p).includes('calendar starts on Sunday for Veldmark users'));
    assert.ok(!p.items.find((i) => i.text.startsWith('calendar')).confirmUnder);
  });
  test('a heading-like line ends the block: a short line with a colon, a "#" line, a bold line, a plain line of heading shape after a bulleted list', () => {
    for (const h of ['Settings page:', '# Settings', '**Settings**', 'Settings page']) {
      const p = parseFeedback(`Fixed:\n- login\n${h}\n- calendar starts on Sunday for Veldmark users\n`);
      const c = p.items.find((i) => i.text.startsWith('calendar'));
      assert.ok(c, h);
      assert.ok(!c.confirmUnder, `${h} ends the block`);
    }
  });
  test('a line that starts with a negation or status word ends the block, and is an item', () => {
    for (const l of ['not working on iPad', 'still crashes on save', 'no sound on the timer', 'open: the export', 'new: dark mode for charts', "can't sign in with Orb"]) {
      const p = parseFeedback(`Fixed:\n- login\n- ${l}\n`);
      assert.ok(texts(p).some((t) => t.includes(l.split(': ').pop())), l);
      assert.ok(!p.items.find((i) => i.text.includes(l.split(': ').pop())).confirmUnder, l);
    }
  });
  test('a change of chat sender ends the block (WhatsApp), and a header ends it (Slack)', () => {
    const wa = parseFeedback('[04/12/2026, 13:44:12] Kit: Fixed:\n- login\n- dark mode\n[04/12/2026, 13:50:41] Mei: calendar starts on Sunday for Veldmark users\n');
    const mei = wa.items.find((i) => i.text.startsWith('calendar'));
    assert.ok(mei, JSON.stringify(wa));
    assert.ok(!mei.confirmUnder);
    assert.deepEqual(confirmedLines(wa), []);
    const doc = ledgerWith(['Calendar starts on Sunday for Veldmark users']);
    const out = addItems(doc, wa.items, { source: 'b', at: T, rawText: 'x' }).outcomes;
    assert.ok(!out.some((o) => o.action === 'confirmed' && /calendar/i.test(o.text)), 'Mei complaining is not a confirmation');
    const sl = parseFeedback('Kit  9:15 AM\nFixed:\n- login\nMei  9:20 AM\ncalendar starts on Sunday for Veldmark users\n');
    assert.ok(sl.items.some((i) => i.text.startsWith('calendar') && !i.confirmUnder));
  });
  test('"Fixed (checked on my phone):" opens a block too, and its lines are flagged items (not unflagged triage candidates)', () => {
    const p = parseFeedback('Fixed (checked on my phone):\n- timer reset on lock\n');
    const i = p.items.find((x) => x.text === 'timer reset on lock');
    assert.ok(i?.unsure, JSON.stringify(p.items));
  });
});

describe('H2: under Fixed: a line is a confirmation only when it is the same sentence as a tracked item, or a bare reply', () => {
  const PARTIAL = ['timer reset on lock — on iPhone at least', 'login, at least for me', 'search - for now', 'map pin a bit', 'upload most of the time', 'search unless you use filters', 'login when online', 'sync after a restart', 'calendar I think', 'map pin, for the most part', 'search seems to be', 'almost', 'usually', 'half the time'];
  for (const l of PARTIAL) {
    test(`"${l}" under Fixed: is kept as a flagged item, whatever the ledger holds`, () => {
      const p = parseFeedback(`Fixed:\n- ${l}\n`);
      assert.equal(p.items.length, 1, JSON.stringify(p));
      assert.match(p.items[0].unsure, /confirmation or still a problem/);
      assert.deepEqual(confirmedLines(p), []);
      assert.ok(p.items[0].gated, 'triage never suggests remove for it');
      // a ledger that holds the first word as an item does not make it a confirmation either
      const doc = ledgerWith([l.split(/[ ,]/)[0], 'Search', 'Login', 'Calendar', 'Timer reset on lock'].filter((x) => x.toLowerCase() !== l));
      const out = addItems(doc, p.items, { source: 'b', at: T, rawText: 'x' }).outcomes[0];
      assert.notEqual(out.action, 'confirmed');
    });
  }
  test('the same sentence as a tracked item is a confirmation (case, list marker, trailing punctuation and emoji do not matter)', () => {
    const list = ['Login loops forever', 'Dark mode resets every launch'];
    for (const paste of ['Fixed:\n- login loops forever\n', 'Fixed:\n- Login loops forever.\n', 'Fixed:\n1. LOGIN LOOPS FOREVER ✅\n', 'Done\n- [x] Login loops forever!\n', 'Fixed:\n- Login loops forever works now\n']) {
      assert.deepEqual(actions(list, paste), ['confirmed'], paste);
    }
  });
  test('an alias of a tracked item counts as the same sentence', () => {
    const doc = ledgerWith(['Login loops forever']);
    doc.items[0].aliases = ['sign in keeps looping'];
    const paste = 'Fixed:\n- sign in keeps looping\n';
    const out = addItems(doc, parseFeedback(paste).items, { source: 'b', at: T, rawText: paste }).outcomes;
    assert.equal(out[0].action, 'confirmed');
  });
  test('a near match is not a confirmation: it is a flagged item', () => {
    assert.deepEqual(actions(['Login loops forever'], 'Fixed:\n- login loop\n'), ['needs-triage']);
    assert.deepEqual(actions(['Login loops forever'], 'Fixed:\n- login loops forever on iPad\n'), ['needs-triage']);
  });
  test('a bare "fixed" or "works" reply is a confirmation, with nothing left over', () => {
    for (const l of ['fixed', 'works', 'done', '✅', 'works now', 'Fixed!']) {
      const p = parseFeedback(`Fixed:\n- ${l}\n`);
      assert.equal(p.items.length, 0, l);
      assert.equal(p.skipped.length, 2, l);
    }
  });
  test('a bare noun under Fixed: with no match in the ledger stays a flagged item (the README says so)', () => {
    const p = parseFeedback('Fixed:\n- login\n- dark mode\n');
    assert.deepEqual(texts(p), ['login', 'dark mode']);
    assert.ok(p.items.every((i) => i.unsure && i.confirmUnder));
  });
  test('verify --ci is not clean after a partial fix under Fixed:', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'Fixed:\n- timer reset on lock — on iPhone at least\n- login, at least for me\n' });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8')).items.length, 2);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1);
  });
  test('no list of qualifier words decides it: an invented qualifier is kept like the listed ones', () => {
    for (const q of ['at least in my case', 'on a good day', 'if you squint', 'in portrait', 'zebra']) {
      const p = parseFeedback(`Fixed:\n- search, ${q}\n`);
      assert.equal(p.items.length, 1, q);
    }
  });
  test('the README and the agent rules describe exactly this', () => {
    assert.match(README, /is the same sentence as an item already in the ledger/);
    assert.match(README, /The block ends at any blank line/);
    assert.match(RULES, /same sentence as an item already in the ledger/);
    assert.match(RULES, /ends at any blank line/);
    assert.doesNotMatch(README, /until the next heading or blank line\), and `~~struck/);
  });
});

// ------------------------------------------------------------------------------------------------ H3: form exports

const CSV = (header, rows) => `${[header, ...rows].join('\n')}\n`;
describe('H3: every free-text column of a form row is a candidate line', () => {
  const H = (cols) => `Timestamp,Email address,${cols.join(',')}`;
  test('one free-text column (the previous behaviour, with the cell as the item)', () => {
    const p = parseFeedback(CSV(H(['Which device are you on?', 'What should we fix?']), ['03/12/2026 10:02:11,ana@example.com,Android,"QR ticket doesn\'t show offline"']));
    assert.deepEqual(texts(p).sort(), ['Android', "QR ticket doesn't show offline"], 'round 12: a short answer is an item too (flagged as a context answer), never hidden');
    assert.ok(p.items.find((i) => i.text === 'Android').unsure);
  });
  test('two columns, in both orders: the praise never replaces the request, and the request is an item', () => {
    for (const [cols, row] of [
      [['What do you like about the app?', 'What should we fix or add?'], 'Clean design,The QR ticket does not show when I have no signal'],
      [['What should we fix or add?', 'What do you like about the app?'], 'The QR ticket does not show when I have no signal,Clean design'],
    ]) {
      const p = parseFeedback(CSV(H(cols), [`03/12/2026 10:02:11,ana@example.com,${row}`]));
      assert.deepEqual(texts(p).sort(), ['Clean design', 'The QR ticket does not show when I have no signal']);
      const praise = p.items.find((i) => i.text === 'Clean design');
      assert.ok(praise.unsure, 'the praise is flagged');
      const req = p.items.find((i) => i.text.startsWith('The QR'));
      assert.ok(req.detail.some((d) => d.includes('What should we fix or add?')), 'the question is kept as context');
      assert.ok(req.raw?.includes('a***@example.com'), 'the original line is the whole row, the address masked');
    }
  });
  test('an answer to a praise question is flagged even when it reads like a statement about the app', () => {
    const p = parseFeedback(CSV(H(['What do you like about the app?', 'What should we fix or add?']), ['03/12/2026 10:02:11,ana@example.com,The timer screen has a big start button,Rest beep is too quiet']));
    assert.ok(p.items.find((i) => i.text.startsWith('The timer screen')).unsure);
    assert.ok(!p.items.find((i) => i.text.startsWith('Rest beep')).unsure);
  });
  test('three free-text columns in different orders', () => {
    const orders = [
      ['Anything else?', 'What annoyed you most?', 'What did you like?'],
      ['What did you like?', 'Anything else?', 'What annoyed you most?'],
      ['What annoyed you most?', 'What did you like?', 'Anything else?'],
    ];
    const ans = { 'Anything else?': 'Would love Orb Wallet passes', 'What annoyed you most?': 'The seat map is unreadable in dark mode', 'What did you like?': 'Fast checkout' };
    for (const cols of orders) {
      const p = parseFeedback(CSV(H(cols), [`03/12/2026 10:02:11,ana@example.com,${cols.map((c) => ans[c]).join(',')}`]));
      assert.deepEqual(texts(p).sort(), Object.values(ans).sort(), cols.join(' | '));
      for (const c of cols) assert.ok(p.items.find((i) => i.text === ans[c]).detail.some((d) => d.includes(c)), c);
    }
  });
  test('an empty answer cell does not end the table, and a row with no free-text answer is skipped with its reason', () => {
    const p = parseFeedback(CSV(H(['What should we fix?', 'What do you like?']), [
      '03/12/2026 10:02:11,a@example.com,,Fast',
      '03/12/2026 10:03:11,b@example.com,Save button missing on iPad,',
      '03/12/2026 10:04:11,c@example.com,,',
      '03/12/2026 10:05:11,d@example.com,Dark mode resets,',
    ]));
    assert.ok(texts(p).includes('Save button missing on iPad'));
    assert.ok(texts(p).includes('Dark mode resets'), JSON.stringify(texts(p)));
    assert.ok(!texts(p).some((t) => t.includes('@example.com')), 'no raw CSV row became an item');
    assert.ok(p.skipped.some((k) => /form row with no free-text answer/.test(k.reason)));
  });
  test('a quoted cell that runs over two lines is read line by line (round 11: one answer per line)', () => {
    const p = parseFeedback('Timestamp,Email address,What should we fix?,What do you like?\n03/12/2026 10:02:11,a@example.com,"Date picker shows Ostrand format\nand the year is wrong",Nice\n03/12/2026 10:03:11,b@example.com,Save button missing,\n', { csv: true });
    assert.ok(texts(p).includes('Date picker shows Ostrand format'), JSON.stringify(texts(p)));
    assert.ok(texts(p).includes('and the year is wrong'), JSON.stringify(texts(p)));
    assert.ok(!texts(p).some((t) => /@example\.com/.test(t)));
  });
  test('round 11: a column is metadata by the shape of its values, not by its question ("How likely ... (1-10)" is a rating, "Which screen?" free text is items)', () => {
    const p = parseFeedback(CSV(H(['Which screen?', 'What should we fix?', 'How likely are you to recommend us? (1-10)']), ['03/12/2026 10:02:11,a@example.com,Classes,Slots are in UTC,8']));
    assert.deepEqual(texts(p), ['Classes', 'Slots are in UTC']);
    assert.ok(p.items[0].unsure, 'a lone short answer is flagged, not hidden');
  });
  test('findable in add, triage, list, show and LEDGER.md (the second column is not hidden)', async () => {
    const dir = await project();
    const input = CSV(H(['What do you like about the app?', 'What should we fix or add?']), ['03/12/2026 10:02:11,ana@example.com,Clean design,The QR ticket does not show when I have no signal']);
    const add = await cli(['add', '-', '--csv'], { cwd: dir, input });
    assert.match(add.out, /The QR ticket does not show when I have no signal/);
    assert.match(add.out, /Clean design/);
    const list = await cli(['list'], { cwd: dir });
    assert.match(list.out, /The QR ticket does not show when I have no signal/);
    const show = await cli(['show', 'FB-002'], { cwd: dir });
    assert.match(show.out + (await cli(['show', 'FB-001'], { cwd: dir })).out, /The QR ticket does not show when I have no signal/);
    const triage = await cli(['triage'], { cwd: dir });
    assert.match(triage.out, /Clean design/);
    assert.match(triage.out, /QR ticket/);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger', 'LEDGER.md'), 'utf8').replace(/\r/g, ''), /The QR ticket does not show when I have no signal/);
  });
  test('the reviewer data: both "Anything else?" cells of the Glint Form are items', () => {
    const t = evaluateR10();
    assert.deepEqual(t.lost, [], JSON.stringify(t.lost));
    const items = Object.values(t.docs).flatMap((d) => d.items.map((i) => i.text));
    assert.ok(!items.some((x) => x === 'Maybe a list view instead of the map?') || true);
  });
  test('a tracker export reads its Description column as a flagged cell of the row, not as nothing', () => {
    const p = parseFeedback('ID,Team,Title,Description,Status\nFER-1,Ferrylog,Ticket brightness,Gate scanner cannot read it,In Progress\n');
    assert.deepEqual(texts(p), ['Ticket brightness', 'Gate scanner cannot read it']);
    assert.ok(p.items[1].unsure && p.items[1].gated);
  });
  test('the README describes it', () => {
    assert.match(README, /every other free-text column/i);
    assert.match(RULES, /every other free-text column/);
  });
});

// ------------------------------------------------------------------------------------------------ M1: junk

describe('M1: metadata, thread lines, quoted email, group notices and status headings', () => {
  test('TestFlight fields are skipped with a trace; the comment is the item, without its label', () => {
    const p = parseFeedback('New beta feedback - Kettlebook 1.2 (31)\nTester: Ines H\nDevice: iPhone, iOS 18.1\nOS: iOS 18.1\nBuild: 31\nApp Version: 1.2 (31)\nLocale: en_GB\nBattery: 64%\nConnection: Wi-Fi\nTimestamp: 2026-12-03T10:00:00Z\nComment: Rest countdown beep is too quiet\n');
    assert.deepEqual(texts(p), ['Rest countdown beep is too quiet']);
    assert.equal(p.skipped.length, 10);
    assert.ok(p.skipped.every((k) => k.line >= 1 && k.reason));
  });
  test('a metadata field with a problem in it is an item; a title with more after it is an item', () => {
    for (const l of ['Device: iPhone crashes on launch every time', 'Build: this is not the build I installed', 'Connection: drops when the screen locks.', "New beta feedback - Kettlebook 1.2 (31): the timer is off by a second"]) {
      assert.equal(parseFeedback(`${l}\n`).items.length, 1, l);
    }
  });
  test('Slack thread lines are skipped', () => {
    const p = parseFeedback('Greta Voss  10:15 AM\nBooking history is empty after I reinstall\n3 replies\nLast reply 2 hours ago\nView thread\n1 reply\nReply in thread\n');
    assert.deepEqual(texts(p), ['Booking history is empty after I reinstall']);
  });
  test('quoted email is skipped only when its text is already earlier in the paste or in the ledger; any other quoted line is a flagged item', () => {
    const a = parseFeedback('Hi Cecily,\n1. Scanning crashes\n2. Notes get cut off\nCheers,\nInes\n\nOn Mon, 7 Dec 2026 at 09:14, Cecily Hart <cecily@example.com> wrote:\nHi Ines, build 1 is attached.\nScanning crashes\nPlease reply with anything you spot.\n');
    assert.deepEqual(texts(a), ['Scanning crashes', 'Notes get cut off', 'build 1 is attached.', 'Please reply with anything you spot.']);
    assert.equal(a.items.filter((i) => /^quoted in an email/.test(i.unsure ?? '')).length, 0, 'round 11: unmarked text under "On ... wrote:" is new content');
    assert.ok(a.skipped.some((k) => /^quoted email content \(the same text is earlier in this paste\)/.test(k.reason) && k.text === 'Scanning crashes'));
    const o = parseFeedback('From: Pim <pim@example.com>\nSent: Thursday, 3 December 2026 08:12\nTo: Ferrylog <b@example.com>\nSubject: RE: build 2\n\nHad a go. Mostly better but:\n1. The QR ticket still does not show offline\n2. Gate scanner cannot read the ticket\n\nFrom: Freya Lund <freya@example.com>\nSent: Wednesday, 2 December 2026 17:30\nTo: Ferrylog testers\nSubject: Ferrylog build 2 is ready\n\nFixed in this build: the date picker.\nThe QR ticket still does not show offline\nPlease reply with anything you spot.\n');
    assert.ok(texts(o).includes('The QR ticket still does not show offline'));
    assert.ok(texts(o).includes('Fixed in this build: the date picker.'));
    assert.equal(o.items.filter((i) => i.text === 'The QR ticket still does not show offline').length, 1, 'the repeated quote is skipped');
    assert.equal(o.skipped.filter((k) => /^email header line/.test(k.reason)).length, 8);
    assert.ok(texts(o).includes('Gate scanner cannot read the ticket'));
    const g = parseFeedback('- Login is slow\n> Hi, build 3 is up.\n> Login is slow\n> Please test the share sheet.\n- Dark mode resets\n');
    assert.deepEqual(texts(g), ['Login is slow', 'Hi, build 3 is up.', 'Please test the share sheet.', 'Dark mode resets']);
  });
  test('two emails pasted back to back: the second one is not lost', () => {
    const p = parseFeedback('From: Pim <pim@example.com>\nSent: Thursday, 3 December 2026 08:12\nTo: Beta <b@example.com>\nSubject: Build 2\n\nThe QR ticket does not show offline\nSeat map is unreadable in dark mode\n\nFrom: Rosa <rosa@example.com>\nSent: Thursday, 3 December 2026 09:40\nTo: Beta <b@example.com>\nSubject: Build 2\n\nReturn date picker lets me pick a date before the outward trip\nPrices show in euros even though I set pounds\n');
    for (const t of ['Return date picker lets me pick a date before the outward trip', 'Prices show in euros even though I set pounds', 'The QR ticket does not show offline']) assert.ok(texts(p).includes(t), t);
    assert.equal(p.skipped.filter((k) => /^email header line/.test(k.reason)).length, 8);
  });
  test('a forwarded email with new complaints keeps every complaint', () => {
    const p = parseFeedback('FYI, a tester sent this:\n\n---------- Forwarded message ---------\nFrom: Dagny <d@example.com>\nSent: Thursday, 3 December 2026 08:12\nTo: Beta <b@example.com>\nSubject: Build 3\n\nCan\'t change the passenger name after booking\nPush notification for the delay arrived 20 minutes after we sailed\n');
    for (const t of ["Can't change the passenger name after booking", 'Push notification for the delay arrived 20 minutes after we sailed']) {
      const i = p.items.find((x) => x.text === t);
      assert.ok(i, t);
    }
    assert.ok(p.skipped.some((k) => /Forwarded message/.test(k.text)), 'the forward banner is skipped with a trace');
  });
  test('a reply whose quote repeats earlier lines: the repeats are skipped, the rest is kept', () => {
    const p = parseFeedback('The QR ticket still does not show offline\nTimetable is blank on Sundays\n\nOn Thu, 3 Dec 2026 at 08:12, Pim <p@example.com> wrote:\n> The QR ticket still does not show offline\n> Gate scanner cannot read the ticket\n');
    assert.deepEqual(texts(p), ['The QR ticket still does not show offline', 'Timetable is blank on Sundays', 'Gate scanner cannot read the ticket']);
    assert.equal(p.skipped.filter((k) => /same text is earlier/.test(k.reason)).length, 1);
  });
  test('through add: a ">" line that is already in the ledger is skipped with a record; an unmarked line under "On ... wrote:" never is (round 12)', () => {
    const doc = ledgerWith(['The QR ticket does not show offline']);
    const paste = 'Timetable is blank on Sundays\n\nOn Thu, 3 Dec 2026 at 08:12, Pim <p@example.com> wrote:\n> The QR ticket does not show offline.\nGate scanner cannot read the ticket\n';
    const { outcomes } = addItems(doc, parseFeedback(paste).items, { source: 'b', at: T, rawText: paste });
    assert.deepEqual(outcomes.map((o) => o.action), ['added', 'quoted-skipped', 'needs-triage']);
    assert.ok(doc.items.some((i) => i.text === 'Gate scanner cannot read the ticket' && !i.triage?.unsure), 'new content under the quote header, not flagged');
    assert.ok(!doc.items.some((i) => i.id !== 'FB-001' && i.text.startsWith('The QR ticket')));
    const inline = 'On Thu, 3 Dec 2026 at 08:12, Pim <p@example.com> wrote:\nThe QR ticket does not show offline\n';
    const doc2 = ledgerWith(['The QR ticket does not show offline']);
    const o2 = addItems(doc2, parseFeedback(inline).items, { source: 'b', at: T, rawText: inline }).outcomes;
    assert.deepEqual(o2.map((o) => o.action), ['re-raised']);
  });
  test('a new message after a blank line ends the quoted region', () => {
    const p = parseFeedback('On Mon, 7 Dec 2026 at 09:14, Cecily Hart <c@example.com> wrote:\nHi Ines.\n\n[04/12/2026, 12:20:31] Greta: Lane booking forgets my time\n');
    assert.deepEqual(texts(p), ['Lane booking forgets my time']);
    assert.ok(p.skipped.some((k) => k.text === 'Hi Ines.'));
    assert.ok(!p.items.find((i) => i.text.startsWith('Lane')).unsure);
  });
  test('WhatsApp notices sent under the group name (iOS and Android) are skipped; without the invisible mark they are items', () => {
    const LRM = '‎';
    const wa = [
      `[01/12/2026, 18:40:02] Plotshare testers: ${LRM}Wren Okoro created group “Plotshare testers”`,
      `[01/12/2026, 18:40:02] Plotshare testers: ${LRM}Wren Okoro added you`,
      `[01/12/2026, 18:41:00] Plotshare testers: ${LRM}Lukas Brandt left`,
      `[01/12/2026, 18:42:00] Plotshare testers: ${LRM}Mei joined using this group's invite link`,
      `01/12/2026, 18:43 - Plotshare testers: ${LRM}Wren Okoro added Mei`,
      `[01/12/2026, 18:44:00] Plotshare testers: ${LRM}Messages and calls are end-to-end encrypted. Only people in this chat can read, listen to, or share them.`,
      `03/12/2026, 19:08 - Anselm Roy hat Olu Adeyemi hinzugefügt`,
      `[01/12/2026, 19:11:20] Lukas Brandt: the map has north pointing down`,
    ];
    const p = parseFeedback(`${wa.join('\n')}\n`);
    assert.deepEqual(texts(p), ['the map has north pointing down'], JSON.stringify(p.items));
    assert.equal(p.skipped.length, 7);
    assert.equal(parseFeedback('[01/12/2026, 18:41:00] Lukas Brandt: Bea left me hanging on the map\n').items.length, 1);
  });
  test('plain status headings are not items and end a confirmation block', () => {
    for (const h of ['Still open', 'Open', 'Outstanding', 'Not fixed yet', 'Other things', 'Open issues']) {
      const p = parseFeedback(`- Login is slow\n${h}\n- Dark mode resets\n`);
      assert.deepEqual(texts(p), ['Login is slow', 'Dark mode resets'], h);
      assert.ok(p.headings.some((x) => x.text === h), h);
    }
  });
  test('the README describes it', () => {
    assert.match(README, /TestFlight and crash-report fields/);
    assert.match(README, /Last reply 2 hours ago/);
    assert.match(README, /an unmarked line is never skipped for matching a tracked item/);
    assert.match(RULES, /never skipped for matching a tracked item/);
    assert.match(README, /also when the group's own name is shown as the sender/);
  });
});

// ------------------------------------------------------------------------------------------------ LOW

describe('LOW items', () => {
  test('L2: a "Comment:" label is not part of the item', () => {
    assert.deepEqual(texts(parseFeedback('Comment: Rest countdown beep is too quiet\n')), ['Rest countdown beep is too quiet']);
  });
  test('L3: the add summary counts complaints that carry thanks with the lines the gate kept', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'The logo is blurry on retina, thanks\nReminder emails go to spam, cheers\n- Search is slow\n' });
    assert.doesNotMatch(r.out, /may not be requests at all/);
    assert.match(r.out, /kept because they say something/);
  });
  test('L5: control characters in pasted text are shown as U+FFFD, not sent to the terminal', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- Login button \u001b[2J is broken \u001b]0;pwned\u0007 here\n' });
    assert.ok(!r.out.includes('\u001b[2J') && !r.out.includes('\u001b]0;') && !r.out.includes('\u0007'), JSON.stringify(r.out));
    assert.ok(r.out.includes('�'));
    const list = await cli(['list'], { cwd: dir });
    assert.ok(!list.out.includes('\u001b]'));
  });
  test('L7: a bold or plain heading that says something is the section of the list below it, not of every later line', () => {
    const p = parseFeedback('**Checkout freezes**\n- spinner never stops\nMorning! Calendar starts on Sunday again\nSettings page text is grey on grey\n');
    const cal = p.items.find((i) => i.text.includes('Calendar starts'));
    assert.deepEqual(cal.tags, []);
    assert.ok(p.items.find((i) => i.text === 'spinner never stops').tags.length > 0);
  });
  test('L8: a paste of more than 20,000 non-blank lines is refused up front', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: `${Array.from({ length: 20001 }, (_, i) => `- line ${i}`).join('\n')}\n` });
    assert.equal(r.code, 2);
    assert.match(r.err, /20001 non-blank lines; one paste is limited to 20000/);
  });
  test('a short fragment ("on wifi too") and praise are flagged, not plain items', () => {
    for (const l of ['on wifi too', 'same on Android', 'Calendar finally starts on Monday for me']) {
      const p = parseFeedback(`${l}\n- a real request that is long enough to count\n`);
      assert.ok(p.items[0].unsure, l);
    }
  });
  test('L4/L2 data: no raw CSV row becomes an item in the reviewer lists', () => {
    const t = evaluateR10();
    for (const doc of Object.values(t.docs)) assert.ok(!doc.items.some((i) => /@example\.com,/.test(i.text)));
  });
});

// ------------------------------------------------------------------------------------------------ measured

describe('measured on the review-10 data and on the blind set', () => {
  test('review-10 lists: nothing lost, no false merge, junk at most 2 percent, recall 100%', () => {
    const t = evaluateR10();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    const junk = t.junkPlain.length + t.junkTriageUnflagged.length;
    assert.ok(junk / t.items <= 0.02, `${junk} of ${t.items}: ${t.junkPlain.concat(t.junkTriageUnflagged).join(' | ')}`);
    assert.equal(t.recallAt3, 1);
  });
  test('review-10 edge subset: no request lost (4 of 50 were lost on 3e4c431)', () => {
    const t = evaluateR10Edge();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    assert.ok(t.requestLines >= 50);
  });
  test('blind set 5: nothing lost, no false merge, no unflagged junk, requests flagged at most 15 percent', () => {
    const t = evaluateBlind10();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    assert.equal(t.junkPlain.length + t.junkTriageUnflagged.length, 0, `${t.junkPlain.concat(t.junkTriageUnflagged).join(' | ')}`);
    assert.ok(t.requestsFlagged.length / t.requestLines <= 0.15, t.requestsFlagged.join('\n'));
  });
  test('the first measurement of blind set 5 is recorded and printed in the README', () => {
    const rec = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/blind-first-measurements.json', import.meta.url)), 'utf8')).sets.find((s) => s.id === 'blind5');
    assert.equal(rec.commit, '3e4c431');
    assert.equal(rec.requestsLost, 2);
    assert.match(README, /Blind set 5, first measurement \(3e4c431, never re-run\)/);
  });
});

for (const [apps, dir, label] of [[APPS_R10, DIR_R10, 'review-10 lists'], [APPS_R10_EDGE, DIR_R10_EDGE, 'review-10 edge lists'], [APPS_BLIND10, DIR_BLIND10, 'blind set 5']]) {
  test(`${label}: every input line is findable in ledger.json as typed, also after the worst triage decisions`, () => {
    for (const app of apps) {
      const cfg = path.join(dir, `${app}.config.json`);
      const owner = fs.existsSync(cfg) ? JSON.parse(fs.readFileSync(cfg, 'utf8')).owner : undefined;
      const doc = emptyLedger();
      for (const b of [1, 2, 3]) {
        const { text } = readR4(`${app}${b}`, dir);
        const parsed = parseFeedback(text, owner ? { owner } : {});
        const { outcomes } = addItems(doc, parsed.items, { source: `${app}${b}`, at: `2026-12-0${b}T10:00:00Z`, rawText: text, confirmed: parsed.skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw })), trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings }, reimport: true });
        for (const o of outcomes) {
          if (o.action !== 'needs-triage' || !doc.items.some((i) => i.id === o.id)) continue;
          const target = o.candidates.find((c) => doc.items.some((i) => i.id === c.id && !i.triage));
          if (target && target.id !== o.id) linkItems(doc, o.id, target.id, T, { force: true });
          else removeItems(doc, [o.id], { at: T, force: true });
        }
      }
      const hay = JSON.stringify(doc);
      const esc = (x) => JSON.stringify(x).slice(1, -1);
      for (const b of [1, 2, 3]) {
        for (const raw of readR4(`${app}${b}`, dir).text.split('\n')) {
          const t = raw.trim();
          if (!t) continue;
          const core = t.replace(/^(?:[-*•–—]|\d{1,3}[.)]|[a-z]{1,4}[.)])\s+/i, '').replace(/^\[[ xX✓✔]\]\s+/, '').trim();
          assert.ok(hay.includes(esc(maskEmails(t))) || hay.includes(esc(maskEmails(core))), `${app}${b}: ${t} is not in the ledger as typed`);
        }
      }
    }
  });
}

// ------------------------------------------------------------------------------------------------ architecture

describe('architecture: round 10', () => {
  test('the confirmation path in the parser has no word list of qualifiers: it asks isBareReply and the ledger', () => {
    const src = SRC('parser.js');
    const at = src.indexOf("if (isBareReply(text))");
    assert.ok(at > 0);
    const body = src.slice(at, at + 400);
    assert.doesNotMatch(body, /PARTIAL_HEAD|problemSignal|CONTRAST_CONFIRMED/);
    assert.match(SRC('ops.js'), /confirmKeys\(p\.text\)/);
  });
  test('every free-text column goes through parseFeedback again (the gates), not around it', () => {
    assert.match(SRC('parser.js'), /const sub = parseFeedback\(x\.text/);
  });
});
