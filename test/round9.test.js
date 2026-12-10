// Regression tests for the round 9 review (REVIEW-9): one block per finding. Each block fails on 7dc8951.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import * as parser from '../src/parser.js';
import { APPS_BLIND9, APPS_R9, DIR_BLIND9, DIR_R9, evaluateBlind9, evaluateR9, readR4 } from './eval-r4-lib.js';
import { cli, csvAware, project } from './helpers.js';

// namespace imports (and a guarded import of src/shapes.js), so that on an older build a missing export fails the one test that needs it
const shapes = await import('../src/shapes.js').catch(() => ({}));
const { RAW_MAX, addItems, linkItems, splitItem } = ops;
const { SKIP_CLASSES, gate, looksLikeHeader, skipClass } = parser;
const parseFeedback = csvAware(parser.parseFeedback);
const { contentSigns = () => { throw new Error('no shapes'); }, isHeadingShape, isNounPhrase, isOwnerAck, isTitleShape } = shapes;

const json = (r) => JSON.parse(r.out);
const T = '2026-12-03T10:00:00Z';
const SRC = (f) => fs.readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), 'utf8');
const README = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const texts = (p) => p.items.map((i) => i.text);

// ------------------------------------------------------------------------------------------------ H2: whole-line shapes

// [the line alone (not an item), the same line with something said after it (an item)]
const CLASSES = {
  title: [
    ['TideKit build 12 feedback', ["Build 4 feedback - search returns last year's results", 'Notes on build 7: checkout takes 40 seconds', 'Feedback on build 4: login loops forever', 'TideKit build 12 feedback - the share button copies a broken link', 'Round 3 feedback (prices in dollars)', '# Build 5 — logo fuzzy on retina']],
    ['Round 3 notes from Tuesday', ['Round 3 notes from Tuesday: the map pin is in the wrong place']],
    ['Bramble – build 2 feedback', ['Bramble – build 2 feedback: nothing saves on iPad']],
  ],
  intro: [
    ["Here's my feedback:", ["Here's my feedback: search returns last year's results", 'Here is my list, the big one first: payments time out:']],
    ['A few things after testing build 4', ['A few things after testing build 4 - checkout takes 40 seconds']],
  ],
  greeting: [
    ['Hi all,', ['Hi all, calendar starts on Sunday for Veldmark users', 'Morning team, the font is tiny on iPad']],
  ],
  signoff: [
    ['Thanks, Sam', ['Thanks - search returns last year', 'Thanks for the update, search returns last year', 'Cheers, the export drops the last row']],
    ['Speak soon, Dana', ['Speak soon, the font is tiny on iPad']],
  ],
};

describe('H2: a line stops being an item only when the whole line is a narrow shape for its class', () => {
  for (const [cls, pairs] of Object.entries(CLASSES)) {
    for (const [alone, withContent] of pairs) {
      test(`${cls}: "${alone}" is skipped, and each line with something after it is an item`, () => {
        const a = parseFeedback(`${alone}\n- The map pin is in the wrong place\n- Export drops the last row\n`);
        assert.ok(!texts(a).includes(alone), `${alone} became an item: ${JSON.stringify(a.items.map((i) => i.unsure))}`);
        assert.ok(a.skipped.some((k) => k.line === 1), `${alone} was not recorded as skipped`);
        for (const line of withContent) {
          const p = parseFeedback(`${line}\n- The map pin is in the wrong place\n- Export drops the last row\n`);
          assert.ok(!p.skipped.some((k) => k.line === 1 && !k.confirmed), `skipped: ${line} (${JSON.stringify(p.skipped[0])})`);
          const it = p.items.find((i) => i.line === 1);
          assert.ok(it, `lost: ${line}`);
        }
      });
    }
  }
  test('"Build 4 feedback - search returns last year\'s results" over a bulleted list is an item, flagged, never a skip', () => {
    const p = parseFeedback("Build 4 feedback - search returns last year's results\n- The map pin is in the wrong place\n- Export drops the last row\n");
    assert.ok(p.items.some((i) => /search returns last year/.test(i.text)));
    assert.equal(p.skipped.length, 0);
  });
  test('an email-style title carrying the complaint is kept: a paste of only a greeting, a title and a sign-off is not clean', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: "Hi all,\nBuild 4 feedback - search returns last year's results\nThanks - Sam\n" });
    assert.equal(r.code, 0, r.out + r.err);
    const l = json(await cli(['list', '--json'], { cwd: dir }));
    assert.equal(l.length, 1);
    assert.match(l[0].text, /search returns last year/);
    const v = await cli(['verify', '--ci', '--allow-unchecked'], { cwd: dir });
    assert.notEqual(v.code, 0, 'verify --ci must not call this clean');
  });
  test('a heading is a tag only when it is a short noun phrase: "## Checkout takes 40 seconds" is an item and still the section context', () => {
    const p = parseFeedback('## Checkout takes 40 seconds\n- happens on the second attempt\n- only with Orb Pay\n');
    assert.ok(p.items.some((i) => /Checkout takes 40 seconds/.test(i.text)), JSON.stringify(p.items));
    assert.ok(p.items.find((i) => /Checkout takes/.test(i.text)).unsure, 'the heading is flagged');
    assert.ok(p.items.find((i) => /Checkout takes/.test(i.text)).detail.includes('only with Orb Pay'), 'its sub-bullets are its detail');
    const r = parseFeedback('## Checkout takes 40 seconds\n- Orb Pay button is missing\n- Receipt email goes to spam\n');
    assert.ok(r.items.some((i) => /Checkout takes/.test(i.text)));
    assert.ok(r.items.filter((i) => !/Checkout takes/.test(i.text)).every((i) => i.tags.includes('checkout-takes-40-seconds')), 'still the section context');
    const q = parseFeedback('## Settings page\n- toggle does nothing\n');
    assert.deepEqual(q.items.map((i) => i.tags), [['settings-page']]);
    assert.equal(q.items.length, 1);
  });
  test('"Calendar starts on Sunday:" and "SEARCH RETURNS LAST YEAR" above a list are items, and the section context of the lines below', () => {
    const words = (x) => x.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
    for (const head of ['Calendar starts on Sunday:', 'SEARCH RETURNS LAST YEAR', '**Search returns results from last year**', '### Prices show in dollars', '### Prices in dollars', '**Prices in dollars:**', 'PRICES IN DOLLARS:', '## Payments time out on Safari', '🐛 Logo fuzzy']) {
      const p = parseFeedback(`- The map pin is in the wrong place\n\n${head}\n- it should start on Monday in the Veldmark\n- same for the week view\n`);
      const it = p.items.find((i) => i.line === 3);
      assert.ok(it, `${head}: lost (${JSON.stringify(p.items.map((i) => i.text))})`);
      assert.equal(words(it.text), words(head), head);
      assert.ok(it.unsure, head);
      assert.ok(p.items.filter((i) => i.line > 3).every((i) => i.tags.length > 0), `${head}: the lines below keep it as their section`);
    }
    const d = parseFeedback('Calendar starts on Sunday:\n- it should start on Monday in the Veldmark\n');
    assert.ok(d.items.some((i) => /Calendar starts on Sunday/.test(i.text) && i.unsure));
  });
  test('a generic status heading ("Still broken:") is not a tag; a named section is', () => {
    const p = parseFeedback('Still broken:\n- Export drops the last row\n\nSettings:\n- Toggle does nothing\n');
    assert.deepEqual(p.items.map((i) => i.tags), [[], ['settings']]);
  });
  test('the shapes are data: noun phrase, title, heading, owner acknowledgement', () => {
    for (const t of ['Settings page', 'Search results', 'Push notifications', 'Checkout flow (iOS)', 'Lane map']) assert.ok(isNounPhrase(t), t);
    for (const t of ['Checkout takes 40 seconds', 'Calendar starts on Sunday', 'SEARCH RETURNS LAST YEAR', 'Buttons overlap on iPad', 'Search is slower than before']) assert.ok(!isNounPhrase(t), t);
    for (const t of ['TideKit build 12 feedback', 'Build 12', 'Round 3 notes from Tuesday']) assert.ok(isTitleShape(t), t);
    for (const t of ["Build 4 feedback - search returns last year's results", 'Round 3 feedback (prices in dollars)', 'Notes on build 7: checkout takes 40 seconds']) assert.ok(!isTitleShape(t), t);
    assert.ok(isHeadingShape('Timetable') && !isHeadingShape('Timetable shows last week'));
    assert.match(contentSigns('Search returns last year') ?? '', /verb/);
    assert.match(contentSigns('Takes 40 seconds') ?? '', /number/);
    assert.match(contentSigns('Slower than before') ?? '', /comparison/);
    assert.equal(contentSigns('Settings page'), null);
    for (const t of ['thanks both, on it this week', 'fixed in build 14', 'will look', '🙏', 'ta both - looking now', 'build 9 out now']) assert.ok(isOwnerAck(t), t);
    for (const t of ['Calendar starts on Sunday', 'thanks, the export is fixed too', 'Priya says the calendar starts on Sunday', 'Also noticed the export button is greyed out on iPad']) assert.ok(!isOwnerAck(t), t);
  });
  test('the gate: label, chat and owner are whole-line shapes, not word lists', () => {
    assert.equal(gate('Round 5 notes', 'label'), null);
    assert.ok(gate('Round 5 notes - search returns last year', 'label'));
    assert.ok(gate('Calendar starts on Sunday', 'label'));
    assert.equal(gate('np will do', 'chat'), null);
    assert.ok(gate('the receipts go to my old email address', 'chat'));
    assert.equal(gate('on it', 'owner'), null);
    assert.ok(gate('Calendar starts on Sunday for Veldmark users', 'owner'));
    assert.ok(SKIP_CLASSES.includes('owner'));
    assert.equal(skipClass('a reply from the list owner (Dana), not a request'), 'owner');
  });
  test('each class of non-item is tested with and without trailing content in the CLASSES table', () => {
    assert.deepEqual(Object.keys(CLASSES).sort(), ['greeting', 'intro', 'signoff', 'title']);
    assert.ok(Object.values(CLASSES).every((pairs) => pairs.every(([, more]) => more.length >= 1)));
  });
});

// ------------------------------------------------------------------------------------------------ H1: --owner

const OWNER = 'Sam Okafor';
const ownerPaste = (header) => `Sam Okafor  09:02\nbuild 3 is out\n${header}\nCalendar starts on Sunday for Veldmark users\nthe receipts go to my old email address\n`;

describe('H1: --owner attribution ends at the next line that looks like any header, recognised or not', () => {
  const HEADERS = ['Aoife  09:15', 'aoife.byrne  9:15 AM', 'aoife_b  09:15', 'AB  09:15', 'Aoife Byrne', 'Aoife', 'Aoife Byrne  09:15', 'Aoife, 9:15', '@aoife 09:15', 'aoife.byrne', 'Dev Raman [09:15]'];
  for (const h of HEADERS) {
    test(`after the owner, "${h}" starts another sender: the lines under it are items`, () => {
      const p = parseFeedback(ownerPaste(h), { owner: OWNER });
      assert.ok(texts(p).includes('Calendar starts on Sunday for Veldmark users'), `${h}: ${JSON.stringify(p.skipped)}`);
      assert.ok(texts(p).includes('the receipts go to my old email address'), h);
      assert.ok(!p.skipped.some((k) => k.line > 3), `${h}: ${JSON.stringify(p.skipped)}`);
      assert.ok(p.items.every((i) => !/list owner/.test(i.unsure ?? '')), `${h}: the sender is unknown, not the owner: ${JSON.stringify(p.items.map((i) => i.unsure))}`);
    });
  }
  test('looksLikeHeader sees a short name, handle or initials with a time, a bare name, and a date', () => {
    for (const t of ['Aoife  09:15', 'AB  09:15', 'aoife_b  09:15', 'Aoife Byrne', 'Tom Reid, 04/12/2026 14:10', '09:15']) assert.ok(looksLikeHeader(t), t);
    for (const t of ['Calendar starts on Sunday for Veldmark users', 'the receipts go to my old email address', 'Export drops the last row.']) assert.ok(!looksLikeHeader(t), t);
  });
  test('a blank line ends the attribution (unless it only separates a header from its message)', () => {
    const p = parseFeedback('Sam Okafor  09:02\nthanks, on it\n\nthe receipts go to my old email address\n', { owner: OWNER });
    assert.ok(texts(p).includes('the receipts go to my old email address'));
    assert.ok(p.items.every((i) => !/list owner/.test(i.unsure ?? '')), 'after a blank line the sender is unknown');
    const q = parseFeedback('Sam Okafor  09:02\n\nthanks, on it\n', { owner: OWNER });
    assert.ok(q.skipped.some((k) => /list owner/.test(k.reason)), JSON.stringify(q));
  });
  test('the owner\'s own consecutive lines are still attributed to the owner until a header', () => {
    const p = parseFeedback('Sam Okafor  09:02\nthanks both\non it\nlooking now\nMairead Kerr  09:10\nThe map pin is in the wrong place\n', { owner: OWNER });
    assert.deepEqual(texts(p), ['The map pin is in the wrong place']);
    assert.equal(p.skipped.filter((k) => /list owner/.test(k.reason)).length, 3);
  });
  test('an owner line is skipped only when it is an acknowledgement; any other owner line is a flagged item "from the list owner — request?"', () => {
    const base = 'Sam Okafor  09:02\n';
    for (const l of ['thanks, looking now', 'on it', 'fixed in build 14', 'will look', '👍', 'thanks both, on it this week']) {
      const p = parseFeedback(`${base}${l}\n`, { owner: OWNER });
      assert.equal(p.items.length, 0, l);
      if (!/\p{Extended_Pictographic}/u.test(l)) assert.ok(p.skipped.some((k) => /list owner/.test(k.reason)), l);
    }
    for (const l of ['Also noticed the export button is greyed out on iPad', 'adding one from Priya: calendar starts on Sunday for Veldmark users', 'mine: the onboarding video autoplays with sound', 'Priya says the calendar starts on Sunday', 'one from me: calendar starts on Sunday', 'Also from Dana - dates are American format', 'could you send a screen recording?', 'build 8: fixed the barcode scanner and portion scaling']) {
      const p = parseFeedback(`${base}${l}\n`, { owner: OWNER });
      assert.equal(p.items.length, 1, l);
      assert.match(p.items[0].unsure, /from the list owner — request\?/, l);
      assert.ok(!p.skipped.some((k) => /list owner/.test(k.reason)), l);
    }
  });
  test('the owner on WhatsApp: the same rule applies to "Name: text" lines', () => {
    const wa = '[03/12/2026, 09:16:02] Sam Okafor: Priya says the calendar starts on Sunday\n[03/12/2026, 09:17:02] Sam Okafor: thanks, on it\n';
    const p = parseFeedback(wa, { owner: OWNER });
    assert.equal(p.items.length, 1);
    assert.match(p.items[0].unsure, /list owner/);
    assert.equal(p.skipped.length, 1);
  });
  test('the exit-2 message for an all-skipped paste mentions owner replies', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--owner', OWNER], { cwd: dir, input: 'Sam Okafor  09:02\nthanks both\non it\n' });
    assert.equal(r.code, 2);
    assert.match(r.err, /owner/);
  });
  test('the CLI: after --owner, the unrecognised tester\'s complaints are items, and add exits 0', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--owner', OWNER, '--json'], { cwd: dir, input: 'Mairead Kerr  09:00\nThe map pin is in the wrong place\nSam Okafor  09:02\nthanks, looking now\nAoife  09:15\nCalendar starts on Sunday for Veldmark users\nthe receipts go to my old email address\n' });
    assert.equal(r.code, 0, r.out + r.err);
    const out = json(r);
    assert.ok(out.outcomes.some((o) => /Calendar starts on Sunday/.test(o.text)));
    assert.ok(out.outcomes.some((o) => /receipts go to my old email/.test(o.text)));
  });
});

// ------------------------------------------------------------------------------------------------ H3: triage remove

const FIXED_QUALIFIED = ['Login, except on iPad', 'dark mode apart from the settings page', 'CSV export, mostly', 'search (only on desktop so far)', 'reminders are not sent on Sundays', 'Wallet works sometimes', 'Calendar is better than before'];

describe('H3: a qualifier line under a confirmation heading is never offered for removal', () => {
  test('triage, triage --format compact and show never print a remove hint for those lines', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login fails on iPad\n- Dark mode toggle is missing\n- Export to CSV drops the last row\n' });
    const add = await cli(['add', '-'], { cwd: dir, input: `Fixed:\n${FIXED_QUALIFIED.map((l) => `- ${l}`).join('\n')}\n` });
    assert.doesNotMatch(add.out, /may not be requests at all/, add.out);
    const ids = json(await cli(['list', '--json'], { cwd: dir })).filter((i) => i.triage).map((i) => i.id);
    assert.ok(ids.length >= 5, `only ${ids.length} flagged: ${add.out}`);
    for (const args of [['triage'], ['triage', '--format', 'compact'], ['triage', '--more']]) {
      const r = await cli(args, { cwd: dir });
      for (const id of ids) assert.doesNotMatch(r.out, new RegExp(`fixledger remove ${id}\\b`), `${args.join(' ')}: ${id}\n${r.out}`);
    }
    for (const id of ids) {
      const r = await cli(['show', id], { cwd: dir });
      assert.doesNotMatch(r.out, new RegExp(`"fixledger remove ${id}" deletes it`), id);
    }
  });
  test('the item records that the gate kept it, and triage reads that', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'Fixed:\n- CSV export, mostly\n' });
    const [it] = json(await cli(['list', '--json'], { cwd: dir }));
    assert.equal(it.triage.gated, true);
  });
  test('the add summary counts gate-kept lines separately from lines that may not be requests', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'Fixed:\n- CSV export, mostly\n- Login, except on iPad\n' });
    assert.doesNotMatch(r.out, /may not be requests at all/, r.out);
    assert.match(r.out, /2 kept because they say something/, r.out);
  });
  test('"Love the new colours, cheers!" and "Dark mode toggle works now, mostly" get their own wording and no remove hint', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login fails on iPad\n- Dark mode toggle is missing\n- Export drops the last row\nLove the new colours, cheers!\nDark mode toggle works now, mostly\n' });
    const l = json(await cli(['list', '--json'], { cwd: dir }));
    const love = l.find((i) => /Love the new colours/.test(i.text));
    assert.ok(love?.triage?.unsure, JSON.stringify(love));
    assert.doesNotMatch(love.triage.unsure, /a request or a problem with thanks or cheers in it/);
    const t = await cli(['triage'], { cwd: dir });
    const mostly = l.find((i) => /works now, mostly/.test(i.text));
    assert.doesNotMatch(t.out, new RegExp(`fixledger remove ${mostly.id}\\b`), t.out);
  });
  test('architecture: every place that prints a remove hint reads the gate\'s verdict', () => {
    const cli9 = SRC('cli.js');
    const spots = [...cli9.matchAll(/fixledger remove \$\{item\.id\}/g)];
    assert.equal(spots.length, 3, 'the hint-producing paths are: triage (suggested), triage (not unsure), show');
    for (const m of spots) {
      const before = cli9.slice(Math.max(0, m.index - 400), m.index);
      assert.match(before, /complaint|triage\.gated/, `a remove hint at ${m.index} does not read the gate's verdict`);
    }
    assert.match(cli9, /item\.triage\?\.gated === true \|\| complaintShape\(item\.text\)/);
    assert.match(cli9, /item\.triage\.gated === true \|\| complaintShape\(item\.text\)/);
  });
});

// ------------------------------------------------------------------------------------------------ M1

const WA_SYSTEM = [
  'Theo Lindqvist created group "Gloveroom testers"',
  'Theo Lindqvist added Aoife Byrne',
  'Theo Lindqvist added Aoife Byrne, Dev Shah and 3 others',
  'Dev Shah removed Kofi Mensah',
  'Dev Shah left',
  'Theo Lindqvist changed the subject from "Gloveroom testers" to "Gloveroom beta"',
  "Theo Lindqvist changed this group's icon",
  'Theo Lindqvist changed the group description',
  "Aoife Byrne joined using this group's invite link",
  'Your security code with Aoife Byrne changed. Tap to learn more.',
  "Aoife Byrne's security code changed. Tap to learn more.",
  'Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.',
  'Messages are end-to-end encrypted. No one outside of this chat can read them.',
];

describe('M1: WhatsApp group notices and closed tracker rows are skipped with a trace', () => {
  for (const l of WA_SYSTEM) {
    test(`WhatsApp: "${l.slice(0, 50)}" is a system line`, () => {
      for (const form of [`02/12/2026, 19:02 - ${l}`, `[02/12/2026, 19:02:11] ${l}`]) {
        const p = parseFeedback(`${form}\n02/12/2026, 19:05 - Aoife Byrne: Login fails on iPad\n`);
        assert.deepEqual(texts(p), ['Login fails on iPad'], form);
        assert.ok(p.skipped.some((k) => k.line === 1 && /system line/.test(k.reason)), form);
      }
    });
  }
  test('a tester\'s message with the same words after "Name:" is still an item', () => {
    const p = parseFeedback('02/12/2026, 19:05 - Aoife Byrne: Dev Shah removed Kofi Mensah from my team list and now it is empty\n');
    assert.equal(p.items.length, 1);
    const q = parseFeedback('Dev Shah added a dark mode toggle to my list please\n');
    assert.equal(q.items.length, 1);
  });
  const CSV = {
    taskhive: ['Task ID,Created At,Completed At,Last Modified,Name,Section/Column,Assignee\n1,2026-11-21,2026-11-22,2026-11-22,Login link email goes to spam,Bugs,Owen\n2,2026-11-21,,2026-11-22,Export drops the last row,Bugs,Owen\n', 'Completed'],
    taskhive_short: ['Name,Completed At,Assignee\nLogin link email goes to spam,2026-11-22,Owen\nExport drops the last row,,Owen\nMap pin is in the wrong place,,Owen\n', 'Completed'],
    trackr: ['Issue key,Summary,Status,Priority\nSHM-1,Login link email goes to spam,Done,High\nSHM-2,Export drops the last row,Open,High\n', 'Status'],
    linear: ['ID,Title,Status,Priority\nLIN-1,Login link email goes to spam,Completed,High\nLIN-2,Export drops the last row,Todo,High\n', 'Status'],
    boardly: ['Card Name,Card ID,List Name,Labels\nLogin link email goes to spam,c1,Done,bug\nExport drops the last row,c2,Doing,bug\n', 'Status'],
    closed: ['Issue key,Summary,Status,Priority\nSHM-1,Login link email goes to spam,Closed,High\nSHM-2,Export drops the last row,Open,High\n', 'Status'],
  };
  for (const [name, [csv, key]] of Object.entries(CSV)) {
    test(`${name} CSV: the closed row is skipped as closed, the open one is an item`, () => {
      const p = parseFeedback(csv);
      assert.ok(!texts(p).some((t) => /Login link email/.test(t)), `${name}: ${JSON.stringify(p.items.map((i) => i.text))}`);
      assert.ok(texts(p).some((t) => /Export drops/.test(t)), name);
      assert.ok(p.skipped.some((k) => /^closed row of a table/.test(k.reason) && new RegExp(key).test(k.reason)), JSON.stringify(p.skipped));
    });
  }
  test('a Trackr row Done with Resolution Won\'t Do is recorded as closed, not as confirmed working', async () => {
    const csv = "Issue key,Summary,Status,Resolution\nAB-1,Prices in dollars,Done,Won't Do\nAB-2,Export drops the last row,Open,\n";
    const p = parseFeedback(csv);
    const row = p.skipped.find((k) => /closed row/.test(k.reason));
    assert.ok(row, JSON.stringify(p.skipped));
    assert.ok(row.closed, 'a Won\'t Do row is a closed row');
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Prices in dollars\n' });
    const r = await cli(['add', '-', '--csv'], { cwd: dir, input: csv });
    assert.doesNotMatch(r.out, /confirmed working/, r.out);
    assert.match(r.out, /closed in tracker \(Done\)/, r.out);
    const [a] = json(await cli(['list', '--json'], { cwd: dir }));
    assert.ok(!a.history.some((h) => h.event === 'confirmed'));
  });
  test('a closed row that matches an item is noted as a closed row, in words that say "closed"', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login link email goes to spam\n' });
    const r = await cli(['add', '-', '--csv'], { cwd: dir, input: 'Issue key,Summary,Status\nSHM-1,Login link email goes to spam,Done\nSHM-2,Export drops the last row,Open\n' });
    assert.match(r.out, /closed in tracker \(Done\) \(not an item; the tracker marks it closed, nobody confirmed it; FB-001/, r.out);
    const [a] = json(await cli(['list', '--json'], { cwd: dir }));
    assert.ok(a.history.some((h) => h.event === 'closed-in-tracker' && /closed in tracker \(Done\)/.test(h.note)));
    assert.ok(!a.history.some((h) => h.event === 'confirmed'), 'a closed row is never "confirmed working"');
    const ledgerMd = fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8');
    assert.doesNotMatch(ledgerMd, /confirmed working/);
    assert.match(ledgerMd, /closed in tracker \(Done\)/);
    assert.match((await cli(['show', 'FB-001'], { cwd: dir })).out, /closed-in-tracker/);
  });
  test('a paste of closed rows only: every row is still recorded, with its reason', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--csv'], { cwd: dir, input: 'Issue key,Summary,Status\nSHM-1,Prices in dollars,Done\nSHM-2,Login link email goes to spam,Closed\n' });
    assert.equal(r.code, 0, r.out + r.err);
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.equal(doc.items?.length ?? 0, 0);
    assert.equal(doc.imports[0].skipped.filter((k) => /closed row/.test(k.reason)).length, 2);
  });
});

// ------------------------------------------------------------------------------------------------ LOW

describe('L1: a skipped line is stored in full up to RAW_MAX, and a longer one says it was cut', () => {
  test('RAW_MAX is the documented 20,000', () => assert.equal(RAW_MAX, 20000));
  test('a 15,000-character separator is stored whole; a 30,000-character one is cut, with its length and SHA-256', async () => {
    const dir = await project();
    const a = `${'='.repeat(15000)}`;
    const b = `${'~'.repeat(30000)}`;
    await cli(['add', '-'], { cwd: dir, input: `${a}\n- The map pin is in the wrong place\n${b}\n` });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    const sk = doc.imports[0].skipped;
    const sa = sk.find((k) => k.line === 1);
    const sb = sk.find((k) => k.line === 3);
    assert.equal(sa.text.length, 15000);
    assert.equal(sa.truncated, undefined);
    assert.equal(sb.text.length, RAW_MAX);
    assert.equal(sb.truncated, true);
    assert.equal(sb.length, 30000);
    assert.equal(sb.sha256, createHash('sha256').update(b).digest('hex'));
  });
  test('clip() keeps a line of exactly RAW_MAX characters whole', () => {
    assert.deepEqual(ops.clip('x'.repeat(RAW_MAX)), { text: 'x'.repeat(RAW_MAX) });
    assert.equal(ops.clip('x'.repeat(RAW_MAX + 1)).truncated, true);
  });
});

describe('L2: an id that was linked and came back under a new id says where it went', () => {
  test('show and split name the new id', () => {
    const doc = emptyLedger();
    addItems(doc, parseFeedback('- Login fails on iPad\n- Dark mode toggle is missing\n').items, { source: 'a.txt', at: T, rawText: 'x' });
    addItems(doc, parseFeedback('- login broken on ipad\n').items, { source: 'b.txt', at: T, rawText: 'y' });
    const pending = doc.items.find((i) => i.triage);
    linkItems(doc, pending.id, 'FB-001', T);
    assert.throws(() => ops.getItem(doc, pending.id), /linked to FB-001/);
    const ev = doc.items.find((i) => i.id === 'FB-001').history.filter((h) => h.event === 're-raised').at(-1);
    const { fresh } = splitItem(doc, 'FB-001', 'login broken on ipad', T, { event: ev.no });
    assert.throws(() => ops.getItem(doc, pending.id), new RegExp(`came back as ${fresh.id}`));
  });
  test('the CLI error carries it', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login fails on iPad\n- Dark mode toggle is missing\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- login broken on ipad\n' });
    await cli(['link', 'FB-003', 'FB-001'], { cwd: dir });
    const r = await cli(['show', 'FB-003'], { cwd: dir });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /linked to FB-001/);
  });
});

describe('L5, L6, L7, L8', () => {
  test('L5: a short Taskhive CSV (Name and Completed At) is detected as a table', () => {
    const p = parseFeedback('Name,Completed At,Assignee\nLogin link email goes to spam,,Owen\nExport drops the last row,,Owen\nMap pin is in the wrong place,,Owen\n');
    assert.ok(p.skipped.some((k) => /table header/.test(k.reason)), JSON.stringify(p.skipped));
    assert.deepEqual(texts(p), ['Login link email goes to spam', 'Export drops the last row', 'Map pin is in the wrong place']);
  });
  test('L6: only ~~x~~ is struck through; "~~~ text ~~~" is not', () => {
    const p = parseFeedback('- The map pin is in the wrong place\n- ~~Login loops~~\n- ~~~ map too zoomed out ~~~\n');
    assert.ok(p.skipped.some((k) => k.confirmed && /Login loops/.test(k.text)));
    assert.ok(texts(p).some((t) => /map too zoomed out/.test(t)), JSON.stringify(p));
    assert.ok(!p.skipped.some((k) => /map too zoomed out/.test(k.text) && k.confirmed));
  });
  test('L7: only the exact system-line shape is exempt; metadata words with text after them are items', () => {
    for (const l of ['Replying to Ana: prices in dollars', 'Read 14:11 - prices in dollars', 'Liked by Sam — prices in dollars', 'Sam reacted to this: prices in dollars']) {
      const p = parseFeedback(`- The map pin is in the wrong place\n${l}\n- Export drops the last row\n`);
      assert.ok(texts(p).includes(l), `${l}: ${JSON.stringify(p.skipped)}`);
    }
    for (const l of ['Replying to Ana', 'Liked by Sam', 'Liked by Ana, Sam and 3 others', 'Read 14:11', 'Seen by Ana', 'Dana reacted 👍 to your message']) {
      const p = parseFeedback(`- The map pin is in the wrong place\n${l}\n- Export drops the last row\n`);
      assert.ok(!texts(p).includes(l), l);
    }
  });
  test('L8: "Still broken:" gives no tag', () => {
    assert.deepEqual(parseFeedback('Still broken:\n- Export drops the last row\n').items.map((i) => i.tags), [[]]);
    assert.deepEqual(parseFeedback('## Not working\n- Export drops the last row\n').items.map((i) => i.tags), [[]]);
  });
});

// ------------------------------------------------------------------------------------------------ the data

describe('the review-9 lists and the round 9 blind set', () => {
  test('the specs are the review-9 lists and the blind lists', () => {
    for (const [dir, apps] of [[DIR_R9, APPS_R9], [DIR_BLIND9, APPS_BLIND9]]) for (const a of apps) for (const b of [1, 2, 3]) assert.ok(readR4(`${a}${b}`, dir).lines.length > 5);
  });
  test('review-9 data: no request lost, no unflagged junk, recall 100%, no false merge', () => {
    const t = evaluateR9();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.junkPlain, []);
    assert.deepEqual(t.junkTriageUnflagged, []);
    assert.deepEqual(t.autoWrong, []);
    assert.equal(t.recallAt3, 1);
    assert.ok(t.requestsFlagged.length <= Math.ceil(t.requestLines * 0.15), `${t.requestsFlagged.length} of ${t.requestLines}`);
  });
  test('round 9 blind set (tuned, after the fixes): nothing lost, no false merge, no unflagged junk, recall 100%', () => {
    const t = evaluateBlind9();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.junkPlain, []);
    assert.deepEqual(t.junkTriageUnflagged, []);
    assert.deepEqual(t.autoWrong, []);
    assert.equal(t.recallAt3, 1);
  });
  test('the first measurement of the blind set is recorded, from the older build', () => {
    const rec = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/blind-first-measurements.json', import.meta.url)), 'utf8')).sets.find((s) => s.id === 'blind4');
    assert.equal(rec.commit, '7dc8951');
    assert.equal(rec.requestsLost, 4);
  });
});

// ------------------------------------------------------------------------------------------------ the docs say what the code does

describe('README, SKILL and the rules say what the gate does', () => {
  test('the sentences are the ones the code satisfies', () => {
    assert.match(README, /A line stops being an item only when the whole line matches a narrow shape for its class and nothing is left over/);
    assert.match(README, /next line that looks like ANY header or timestamp, recognised or not/);
    assert.match(README, /from the list owner — request\?/);
    assert.match(README, /a heading is a tag only when it is a short noun phrase with no verb, number or comparison/);
    assert.match(RULES, /a line stops being an item only when the\s+whole line matches a narrow shape for its class and nothing is left over/);
    assert.match(RULES, /flagged "from the list owner — request\?"/);
  });
});
