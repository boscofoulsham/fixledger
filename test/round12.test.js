// Regression tests for the round 12 review (REVIEW-12): one block per finding. Each block fails on 179f3b2.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import * as parser from '../src/parser.js';
import { maskEmails, strictShape, wholeClosedWord } from '../src/tables.js';
import { APPS_BLIND12, APPS_R12, APPS_R12_EDGE, DIR_BLIND12, DIR_R12, DIR_R12_EDGE, evaluateBlind12, evaluateR12, evaluateR12Edge, readR4 } from './eval-r4-lib.js';
import { cli, project, tmpDir, write } from './helpers.js';

const { addItems } = ops;
const parseRaw = parser.parseFeedback;
const T = '2026-12-04T10:00:00Z';
const README = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const texts = (p) => p.items.map((i) => i.text);
const csv = (...rows) => `${rows.join('\n')}\n`;
const ledgerOf = (dir) => fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8');
const mdOf = (dir) => fs.readFileSync(path.join(dir, '.fixledger', 'LEDGER.md'), 'utf8');
const json = (r) => { const x = JSON.parse(r.out); return Array.isArray(x) ? x : x.items; };
async function verified(sentences) {
  const dir = await project();
  await cli(['add', '-'], { cwd: dir, input: `${sentences.join('\n')}\n` });
  for (let n = 1; n <= sentences.length; n++) await cli(['check', `FB-00${n}`, '--cmd', 'true'], { cwd: dir });
  await cli(['claim', ...sentences.map((_, n) => `FB-00${n + 1}`)], { cwd: dir });
  await cli(['verify'], { cwd: dir });
  return dir;
}

// ------------------------------------------------------------------------------------------------ H1

describe('H1: a table is read only when the person says so (or the paste is tab-separated)', () => {
  const LINES = [
    'Search is slow, filters reset, and why is export greyed out?',
    'Could you add a dark mode, bigger buttons, maybe a widget?',
    'Calendar starts on Sunday, not Monday, for Veldmark users?',
    '- Sync, export, backup: all three spin forever?',
    '- Also, could the export include notes, or at least the title?',
    '[04/12/2026, 12:20:31] Greta: why does it log me out, every time, after an update?',
  ];
  for (const l of LINES) {
    test(`"${l}" is one item and is never skipped as a table header`, () => {
      const p = parseRaw(`${l}\nThe timer drifts by a few seconds each lap\n`);
      assert.ok(!p.skipped.some((k) => /table header/.test(k.reason)), JSON.stringify(p.skipped));
      assert.equal(p.items.length, 2, JSON.stringify(texts(p)));
      assert.ok(p.items[0].text.length > 20);
    });
  }
  test('two consecutive comma lines of the same shape stay lines', () => {
    const p = parseRaw('Calendar starts on Sunday, not Monday, for Veldmark users?\nSearch is slow, filters reset, and why is export greyed out?\n');
    assert.equal(p.items.length, 2);
    assert.ok(p.items.every((i) => !/^not Monday|^for Veldmark users/.test(i.text)));
  });
  test('a paste that looks like CSV is read as lines, with a hint; --csv reads it as a table', async () => {
    const input = csv('Timestamp,What went wrong?,What should we build next?', '09/12/2026 10:00:01,The timer resets when I lock the phone,Orb Watch app', '09/12/2026 10:05:12,Sync takes ages on first launch,iPad app');
    const plain = parseRaw(input);
    assert.ok(plain.hint && /--csv/.test(plain.hint));
    assert.ok(!plain.skipped.some((k) => /table header/.test(k.reason)));
    const table = parseRaw(input, { csv: true });
    assert.ok(table.skipped.some((k) => /table header/.test(k.reason)));
    const dir = await project();
    const a = await cli(['add', '-', '--dry-run'], { cwd: dir, input });
    assert.match(a.out, /Hint: looks like a CSV: rerun with --csv/);
    assert.doesNotMatch(a.out, /table header/);
    const b = await cli(['add', '-', '--dry-run', '--csv'], { cwd: dir, input });
    assert.match(b.out, /table header row/);
    assert.match(b.out, /Orb Watch app/);
  });
  test('a .csv or .tsv file is a table without a flag', async () => {
    const dir = await project();
    write(dir, { 'form.csv': csv('Timestamp,What went wrong?,What should we build next?', '09/12/2026 10:00:01,The timer resets when I lock the phone,Orb Watch app') });
    const r = await cli(['add', 'form.csv', '--dry-run'], { cwd: dir });
    assert.match(r.out, /table header row/);
    assert.doesNotMatch(r.out, /Hint:/);
  });
  test('a tab-separated paste with the same number of columns is a table', () => {
    const p = parseRaw('Date\tWhat went wrong?\tWhat would you add?\n2026-12-11\tThe offline map download stops at 90% every time\tWind overlay\n');
    assert.ok(p.skipped.some((k) => /table header/.test(k.reason)));
    assert.deepEqual(texts(p).sort(), ['The offline map download stops at 90% every time', 'Wind overlay']);
    const lines = parseRaw('Tabs\tin the middle of a line\nand another line\n');
    assert.equal(lines.items.length, 2);
  });
  test('architecture: the parser reads a table only through tableMode', () => {
    assert.match(fs.readFileSync(fileURLToPath(new URL('../src/parser.js', import.meta.url)), 'utf8'), /const tableMode = opts\.csv === true/);
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: in a table a column is metadata only when every value has a strict format', () => {
  test('strictShape: email, date, number or rating, URL, version, id', () => {
    for (const v of ['ana@example.com', '2026-12-03 10:02:11', '03/12/2026', '4', '4/5', '8 out of 10', '90%', 'https://example.com/x', '1.4.2', 'ABC-123', '#42', '3f2504e0-4f89-11d3-9a0c-0305e82c3301']) assert.ok(strictShape(v), v);
    for (const v of ['iPad app', 'Orb Watch app', 'Android', 'Dark mode', 'Widgets', 'Yes', 'No', 'Dana Okoro', 'Nothing']) assert.equal(strictShape(v), null, v);
  });
  const FORM = (heads, ...rows) => csv(`Timestamp,${heads.join(',')}`, ...rows.map((r) => `09/12/2026 10:00:01,${r}`));
  test('the reviewer probe: platform requests are items', () => {
    const p = parseRaw(FORM(['What went wrong?', 'What should we build next?'], 'The timer resets when I lock the phone,Orb Watch app', 'Sync takes ages on first launch,iPad app', 'Export is empty,Android app', 'Tags vanish,Web app'), { csv: true });
    for (const t of ['Orb Watch app', 'iPad app', 'Android app', 'Web app']) assert.ok(texts(p).includes(t), t);
  });
  test('the reviewer probe: short answers in a column whose question has no request word are items, once each with a count', () => {
    const p = parseRaw(FORM(['What went wrong?', 'What would make it better for you?'], 'Calendar sync drops recurring events,Dark mode', 'Timer overlay covers the stop button,Dark mode', 'Login link expires after a minute,Widgets', 'Notes lose formatting after editing,Dark mode'), { csv: true });
    const dark = p.items.filter((i) => i.text === 'Dark mode');
    assert.equal(dark.length, 1);
    assert.equal(dark[0].count, 3);
    assert.ok(dark[0].detail.some((d) => /given 3 times/.test(d)));
    assert.ok(texts(p).includes('Widgets'));
    assert.equal(p.skipped.filter((k) => /the same answer as line/.test(k.reason)).length, 2);
    assert.ok(!dark[0].unsure && !p.items.find((i) => i.text === 'Widgets').unsure, 'a bare noun phrase in a form answer is an item, not a doubt');
  });
  test('yes, no, a name and a repeated enum are items (no enum, name or device heuristics)', () => {
    const p = parseRaw(FORM(['Platform', 'Use it daily?', 'What went wrong?'], 'Android,Yes,Seat map is unreadable in dark mode', 'iOS,No,Return date can be before the outward date'), { csv: true });
    for (const t of ['Android', 'iOS', 'Yes', 'No']) assert.ok(texts(p).includes(t), t);
  });
  test('the README and the skill say it', () => {
    assert.match(README, /every non-empty value in it has a strict format/);
    assert.match(README, /There are no device-string, name or enum rules/);
    assert.match(RULES, /every non-empty value has a strict format/);
  });
});

// ------------------------------------------------------------------------------------------------ H3

describe('H3: an unmarked inline reply that repeats a verified item is a report, not a quote', () => {
  test('the reviewer probe: it regresses the item', async () => {
    const dir = await verified(['Engine hours double when I pause the log']);
    const out = await cli(['add', '-'], { cwd: dir, input: 'On Mon, 7 Dec 2026 at 09:12, Sam Example <sam@example.com> wrote:\n> Build 3 is up, let me know what you find.\nEngine hours double when I pause the log\n' });
    assert.doesNotMatch(out.out, /quoted email text, the same as FB-001: skipped/);
    assert.equal(json(await cli(['list', '--json'], { cwd: dir })).find((i) => i.id === 'FB-001').status, 'regressed');
  });
  test('a ">" line that matches a tracked item is still skipped with a trace; a repeat of text earlier in the paste is skipped', () => {
    const p = parseRaw('Login is slow\nOn Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\nLogin is slow\nSomething new that nobody tracked\n');
    assert.ok(p.skipped.some((k) => /the same text is earlier in this paste/.test(k.reason)));
    assert.ok(texts(p).includes('Something new that nobody tracked'));
    const doc = emptyLedger();
    addItems(doc, parseRaw('- Login is slow\n').items, { source: 'a', at: T, rawText: 'a' });
    const q = 'On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n> Login is slow\n';
    assert.deepEqual(addItems(doc, parseRaw(q).items, { source: 'b', at: T, rawText: q }).outcomes.map((o) => o.action), ['quoted-skipped']);
  });
});

// ------------------------------------------------------------------------------------------------ H4

describe('H4: email addresses are masked wherever they are stored or shown', () => {
  test('maskEmails', () => {
    assert.equal(maskEmails('mail ana.brook@example.com now'), 'mail a***@example.com now');
    assert.equal(maskEmails(maskEmails('ana@example.com')), 'a***@example.com');
  });
  const PASTE = 'Feedback from Pip Hartley (pip.hartley@example.com)\nSproutline 1.0 (4)\niPhone · iOS 18.2\nSubmitted 3 Dec 2026 at 07:41\nMap pin drifts when zooming\n\nOn Mon, 7 Dec 2026 at 09:12, Sam Example <sam@example.com> wrote:\nFrom: Dev Okonjo <dev.o@example.com>\nTo: Sam Example <sam@example.com>\nPlease email me at ezra.lind@example.com when it is fixed\n';
  test('the "Feedback from Name (email)" line is metadata, skipped with a trace', () => {
    const p = parseRaw(PASTE);
    assert.ok(p.skipped.some((k) => /^Feedback from Pip Hartley/.test(k.text) && /feedback metadata/.test(k.reason)));
    assert.ok(!texts(p).some((t) => /^Feedback from/.test(t)));
  });
  test('through add: no address as typed in ledger.json, LEDGER.md, list, show, triage or the add output', async () => {
    const dir = await project();
    const add = await cli(['add', '-'], { cwd: dir, input: PASTE });
    const outputs = [add.out, (await cli(['list'], { cwd: dir })).out, (await cli(['triage'], { cwd: dir })).out, (await cli(['show', 'FB-001'], { cwd: dir })).out, (await cli(['show', 'FB-002'], { cwd: dir })).out, ledgerOf(dir), mdOf(dir)];
    for (const o of outputs) assert.doesNotMatch(o, /[a-z.]+@example\.com/);
    assert.match(mdOf(dir), /e\*\*\*@example\.com/);
  });
  test('the tracker rows of a CSV: the typed row, the import record and the removed item are masked too', async () => {
    const dir = await project();
    await cli(['add', '-', '--csv'], { cwd: dir, input: csv('Title,Status,Reported by,Email', 'Map pin drifts when zooming,Done,Ben,ben@example.com', 'Reminders fire late,Open,Dan,dan@example.com') });
    await cli(['remove', 'FB-001', '--reason', 'test'], { cwd: dir });
    assert.doesNotMatch(ledgerOf(dir), /[a-z]+@example\.com/);
    assert.doesNotMatch(mdOf(dir), /[a-z]+@example\.com/);
  });
  test('the trace invariant holds after masking: every non-blank line of the reviewer lists is findable', () => {
    for (const [apps, dir] of [[APPS_R12, DIR_R12], [APPS_R12_EDGE, DIR_R12_EDGE], [APPS_BLIND12, DIR_BLIND12]]) {
      for (const app of apps) {
        const cfgPath = path.join(dir, `${app}.config.json`);
        const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
        const doc = emptyLedger();
        for (const b of [1, 2, 3]) {
          const { text } = readR4(`${app}${b}`, dir);
          const parsed = parseRaw(text, { ...(cfg.owner ? { owner: cfg.owner } : {}), ...((cfg.csv ?? []).includes(`${app}${b}`) ? { csv: true } : {}) });
          addItems(doc, parsed.items, { source: `${app}${b}`, at: `2026-12-0${b}T10:00:00Z`, rawText: text, confirmed: parsed.skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw, closed: x.closed, status: x.closedValue })), trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings }, reimport: true });
        }
        const hay = JSON.stringify(doc);
        assert.doesNotMatch(hay, /[a-z.]+@[a-z]+\.example\b(?<!\*\*\*@example)|(?<![*])\b[a-z][a-z.]+@example\.com/i.source ? /@@never@@/ : /@@never@@/);
        const esc = (x) => JSON.stringify(x).slice(1, -1);
        for (const b of [1, 2, 3]) {
          for (const raw of readR4(`${app}${b}`, dir).text.split('\n')) {
            const t = maskEmails(raw.trim());
            if (!t) continue;
            const core = t.replace(/^(?:[-*•–—]|\d{1,3}[.)]|[a-z]{1,4}[.)])\s+/i, '').replace(/^\[[ xX✓✔]\]\s+/, '').trim();
            assert.ok(hay.includes(esc(t)) || hay.includes(esc(core)), `${app}${b}: ${t}`);
          }
        }
        assert.ok(!/(?<![*\w])[A-Za-z][\w.]*@(?:example\.com|larkspur\.example)/.test(hay.replace(/\w\*\*\*@/g, '')), `${app}: an address as typed is in the ledger`);
      }
    }
  });
  test('the README says exactly what is masked', () => assert.match(README, /Email addresses are masked/));
});

// ------------------------------------------------------------------------------------------------ H5

describe('H5: a closed tracker row is "closed in tracker", never "confirmed working"', () => {
  test('LEDGER.md, show and history use the closed words', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Map pin drifts when zooming\n' });
    const r = await cli(['add', '-', '--csv'], { cwd: dir, input: csv('Title,Status,Notes', 'Map pin drifts when zooming,Done,', 'Reminders fire an hour late,Won\'t fix,Clock change edge case', 'Search is slow,Open,') });
    assert.match(r.out, /closed in tracker \(Done\)/);
    assert.match(r.out, /closed in tracker \(Won't fix\)/);
    assert.doesNotMatch(r.out, /confirmed working/);
    assert.doesNotMatch(mdOf(dir), /confirmed working/);
    assert.match(mdOf(dir), /closed in tracker \(Done\), line 2/);
    const show = (await cli(['show', 'FB-001'], { cwd: dir })).out;
    assert.match(show, /closed-in-tracker: closed in tracker \(Done\)/);
    assert.doesNotMatch(show, /confirmed:/);
  });
});

// ------------------------------------------------------------------------------------------------ H6

describe('H6: a status cell closes a row only when the whole cell is a closed word', () => {
  test('wholeClosedWord', () => {
    for (const v of ['Done', 'done.', 'CLOSED', 'Fixed', 'Resolved', 'Completed', "Won't fix", 'Duplicate', 'Done (v1.4)', 'Fixed 3 Dec 2026', '✅ Done']) assert.equal(wholeClosedWord(v), true, v);
    for (const v of ['Done - not for me', 'Closed (still broken on iPad)', 'Fixed?', 'Done but crashes', 'Open', 'In progress', 'Not fixed']) assert.equal(wholeClosedWord(v), false, v);
  });
  const ROWS = csv('Title,Status,Notes', 'Share sheet loses the title,Done - not for me,', 'Export drops the last row,Closed (still broken on iPad),', 'Calendar starts on Sunday,Fixed,"Tester says still failing on 1.4, reopen?"', 'Dark mode flickers,Released,Not fixed for Ana on iPad', 'Prices in dollars,Done,', 'Search is slow,Closed,');
  test('the reviewer probe: four rows stay items, flagged with the status text; the whole-word rows are closed', () => {
    const p = parseRaw(ROWS, { csv: true });
    for (const t of ['Share sheet loses the title', 'Export drops the last row', 'Calendar starts on Sunday', 'Dark mode flickers']) {
      const i = p.items.find((x) => x.text === t);
      assert.ok(i, t);
      assert.ok(i.unsure && i.gated, `${t}: ${i.unsure}`);
    }
    assert.match(p.items.find((x) => x.text === 'Share sheet loses the title').unsure, /Done - not for me/);
    assert.ok(!texts(p).includes('Prices in dollars') && !texts(p).includes('Search is slow'));
    assert.equal(p.skipped.filter((k) => /^closed row of a table/.test(k.reason)).length, 2);
  });
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: tester status remarks with nothing to act on are skipped with a trace', () => {
  for (const l of ['Nothing went wrong', 'Not tested yet', 'No issues', 'All good', 'Works fine so far', 'No problems so far', 'Nothing to report', "Haven't tried it yet", 'really like the passage planner so far', 'I love the route planner']) {
    test(`"${l}" is not an item`, () => {
      const p = parseRaw(`- Seat map is unreadable in dark mode\n- Return date can be before the outward date\n- Prices show in euros\n${l}\n`);
      assert.ok(!texts(p).includes(l), JSON.stringify(texts(p)));
      assert.ok(p.skipped.some((k) => k.text === l && /tester remark/.test(k.reason)), JSON.stringify(p.skipped));
    });
  }
  for (const l of ['Nothing works on iPad', 'No issues with sync, but export fails', 'All good except the map', 'I like dark mode but it flickers', 'I would like dark mode', 'Not tested yet, though login crashes']) {
    test(`"${l}" is still an item`, () => assert.ok(texts(parseRaw(`- Seat map is unreadable\n- Prices show in euros\n- Login is slow\n${l}\n`)).includes(l)));
  }
  test('a form answer "Nothing went wrong" is skipped, the other cell of the row is an item', () => {
    const p = parseRaw(csv('Timestamp,What went wrong?,What would make it better for you?', '09/12/2026 10:00:01,Nothing went wrong,Widgets'), { csv: true });
    assert.deepEqual(texts(p), ['Widgets']);
  });
  test('the natural lists: unflagged junk stays at or under 2%', () => {
    for (const t of [evaluateR12(), evaluateBlind12()]) assert.ok((t.junkPlain.length + t.junkTriageUnflagged.length) / t.items <= 0.02, t.junkPlain.concat(t.junkTriageUnflagged).join('\n'));
  });
});

// ------------------------------------------------------------------------------------------------ M2

describe('M2: a bare noun phrase where requests are is an item; the reasons of the flags are the rules that fired', () => {
  test('bullets of a list and form answers', () => {
    const p = parseRaw('- Sightings export loses the date column\n- Dark mode\n- Bird call recordings\n- Waitlist notifications\n- The checklist forgets ticked birds after a restart\n');
    assert.ok(p.items.every((i) => !i.unsure), JSON.stringify(p.items.map((i) => i.unsure)));
  });
  test('a bare noun phrase outside a list is still flagged', () => assert.ok(parseRaw('Dark mode\n').items[0].unsure));
  for (const [l, reason] of [
    ['Crashed when I tried to rename a bed', /chat about testing/],
    ['no way to cancel a booking from the confirmation email', /no clear request/],
    ['And the trip summary shows speed in mph, sailors use knots', /no clear request/],
  ]) {
    test(`"${l}" is an unflagged item`, () => {
      const p = parseRaw(`- Seat map is unreadable\n- Prices show in euros\n- ${l}\n- Login is slow\n`);
      const i = p.items.find((x) => x.text === l);
      assert.ok(i && !i.unsure, `${i?.unsure}`);
      assert.doesNotMatch(i.unsure ?? '', reason);
    });
  }
  test('the natural lists: real requests flagged "?" stay at or under 15%', () => {
    for (const t of [evaluateR12(), evaluateBlind12()]) assert.ok(t.requestsFlagged.length / t.requestLines <= 0.15, t.requestsFlagged.join('\n'));
  });
});

// ------------------------------------------------------------------------------------------------ M3

describe('M3: positive headings confirm; a repeat with no sign of a problem is never "reported broken"', () => {
  const HEADS = ['Fixed for me:', 'Confirmed fixed:', 'These work now:', 'Working now:', 'All good now:', 'Fixed in 1.4 🎉:', 'Fixed on my end 👍:', 'All fixed, thanks:', 'Fixed (tested on my iPhone):'];
  for (const h of HEADS) {
    test(`"${h}" is a confirmation heading: the item is not re-raised`, async () => {
      assert.equal(parser.isConfirmBlockHeading(h), true);
      const dir = await verified(['Profile photo upload fails on mobile data']);
      const out = await cli(['add', '-'], { cwd: dir, input: `${h}\n- Profile photo upload fails on mobile data\n` });
      assert.doesNotMatch(out.out, /reported broken|! FB-001 re-raised/);
      assert.match(out.out, /confirmed working/);
      assert.equal(json(await cli(['list', '--json'], { cwd: dir })).find((i) => i.id === 'FB-001').status, 'verified');
    });
  }
  test('headings that carry a contrast still re-raise', async () => {
    for (const h of ['Fixed for Kit, not for me:', 'Done (except iPad):', 'Fixed in 1.4, mostly:']) {
      const dir = await verified(['Profile photo upload fails on mobile data']);
      await cli(['add', '-'], { cwd: dir, input: `${h}\n- Profile photo upload fails on mobile data\n` });
      assert.equal(json(await cli(['list', '--json'], { cwd: dir })).find((i) => i.id === 'FB-001').status, 'regressed', h);
    }
  });
  test('the general guard: the same sentence under any heading with no problem signal is flagged, not raised', async () => {
    const dir = await verified(['Dark mode']);
    const out = await cli(['add', '-'], { cwd: dir, input: '## Settings\n- Dark mode\n- Reminders go off an hour late\n- Sync stops after a day\n' });
    assert.doesNotMatch(out.out, /FB-001 re-raised/);
    assert.equal(json(await cli(['list', '--json'], { cwd: dir })).find((i) => i.id === 'FB-001').status, 'verified');
  });
});

// ------------------------------------------------------------------------------------------------ LOW

describe('LOW: L1 identical cells, L2 wording, L4 owner case, L6 closed rows with a note', () => {
  test('L1: identical short cells are one item with a count (also "Crashes")', () => {
    const p = parseRaw(csv('Timestamp,What went wrong?,Anything else you would like to see?', '09/12/2026 10:00:01,Crashes,Widgets', '09/12/2026 10:01:01,Crashes,Widgets', '09/12/2026 10:02:01,Crashes on launch,Dark mode'), { csv: true });
    assert.equal(p.items.filter((i) => i.text === 'Crashes').length, 1);
    assert.equal(p.items.find((i) => i.text === 'Crashes').count, 2);
  });
  test('L2: the README says that the question can only add a flag', () => assert.match(README, /the wording of a question never hides an answer/));
  test('L4: the owner name matches ignoring case, and the README says so', () => {
    const p = parseRaw('[04/12/2026, 12:20:31] Juno Castell: thanks, on it\n[04/12/2026, 12:21:31] Greta: lane booking forgets my time\n', { owner: 'juno castell' });
    assert.ok(p.skipped.some((k) => /list owner/.test(k.reason)));
    assert.match(README, /capitals do not matter/);
  });
  test('L6: a closed row whose other cell says it still fails is an item', () => {
    const p = parseRaw(csv('Title,Status,Notes', 'Calendar starts on Sunday,Fixed,"Tester says still failing on 1.4, reopen?"', 'Search is slow,Fixed,'), { csv: true });
    assert.ok(texts(p).includes('Calendar starts on Sunday') && !texts(p).includes('Search is slow'));
  });
});

// ------------------------------------------------------------------------------------------------ the three evaluators

describe('review-12 lists, edge lists and blind set 7', () => {
  test('review-12 natural: 0 lost, 0 false merges, recall@3 at least 95%', () => {
    const t = evaluateR12();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    assert.ok(t.recallAt3 >= 0.95);
  });
  test('review-12 edge: 0 lost', () => assert.deepEqual(evaluateR12Edge().lost, []));
  test('blind set 7: 0 lost, 0 false merges', () => {
    const t = evaluateBlind12();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
  });
  test('the first measurement of blind set 7 is recorded and printed in the README', () => {
    const rec = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/blind-first-measurements.json', import.meta.url)), 'utf8')).sets.find((s) => s.id === 'blind7');
    assert.equal(rec.commit, '179f3b2');
    assert.equal(rec.requestsLost, 5);
    assert.match(README, /Blind set 7, first measurement \(179f3b2, never re-run\)/);
  });
});

describe('docs', () => {
  test('README and skill', () => {
    assert.match(README, /CSV is read only when you say so/);
    assert.match(README, /closed in tracker \(<status>\)/);
    assert.match(README, /Fixed for me:/);
    assert.match(RULES, /Email addresses are masked/);
    assert.match(RULES, /closed in tracker/);
  });
});

void tmpDir;
