// Round 16: marker identity, status-cell forms, pasted-chat layouts, in-paste near repeats, file paths with -C, small fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { RULES, SKILL_MD } from '../src/agent.js';
import { checkKeys } from '../src/checks.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { DATE_FORMS, closedRule, wholeClosedWord } from '../src/tables.js';
import { cli, project, tmpDir, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: a check with the same identity never clears the marker', () => {
  const setup = async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other thing here\n' });
    const item = async () => json(await run('list', '--json'))[0];
    const again = async (build) => {
      await run('claim', 'FB-001');
      const v = await run('verify', '--build', build, '--ci', '--allow-unchecked');
      return { v, it: await item() };
    };
    return { dir, run, item, again };
  };
  test('--add of the same command is refused and changes nothing', async () => {
    const { run, again } = await setup();
    const r = await run('check', 'FB-001', '--cmd', 'true', '--add');
    assert.equal(r.code, 2, r.out + r.err);
    assert.match(r.err, /already has this check/);
    const { v, it } = await again('x1');
    assert.equal(v.code, 1, v.out);
    assert.ok(it.suspect);
  });
  test('--timeout 120 --force, a trailing space and a plain --force keep the marker', async () => {
    for (const args of [['--cmd', 'true', '--timeout', '120', '--force'], ['--cmd', 'true ', '--force'], ['--cmd', 'true', '--force'], ['--cmd', '  true', '--force']]) {
      const { run, again } = await setup();
      await run('check', 'FB-001', ...args);
      const { v, it } = await again('x2');
      assert.equal(v.code, 1, `${args.join(' ')}: ${v.out}`);
      assert.ok(it.suspect, args.join(' '));
      assert.equal(it.status, 'open');
    }
  });
  test('an all containing the old check twice, or the old check only, is not different', async () => {
    assert.deepEqual(checkKeys({ type: 'all', checks: [{ type: 'cmd', cmd: 'true' }, { type: 'cmd', cmd: ' true  ', timeout: 5 }] }), checkKeys({ type: 'cmd', cmd: 'true' }));
    const { run, again } = await setup();
    await run('check', 'FB-001', '--cmd', 'true', '--force', '--timeout', '30');
    const { it } = await again('x3');
    assert.ok(it.suspect);
  });
  test('a sub-check that was not there at the report clears it', async () => {
    const { dir, run, again } = await setup();
    write(dir, { 'a.txt': 'ok' });
    const add = await run('check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok', '--add');
    assert.equal(add.code, 0, add.out + add.err);
    const { it } = await again('x4');
    assert.ok(!it.suspect);
    assert.equal(it.status, 'verified');
  });
});

describe('H2: the status-cell rule, every form', () => {
  const closed = [
    '«Done»', '»Done«', '‹Done›', '„Done“', '‚Done‘', '‚Done’', '「Done」', '『Done』', '＂Done＂', '（Done）', '【Done】', '“Done”', '"Done"', "'Done'",
    'Done Dec 8, 2026', 'Done, Dec 8 2026', 'Done (8 Dec)', 'Done 8/12', 'Done 08.12.', 'Done 8th Dec', 'Done 8-Dec-2026', 'Done 2026-12-08', 'Closed 12/8/26', 'Fixed in v2', 'Fixed 1.3.0',
    'Resolved 2.0.1-beta', 'Done 10:42 AM', 'Done ✅ Dec 8', 'Done 🇬🇧', 'Done 👍🏽', 'Won’t fix', 'Won‘t do', 'wontfix.', 'Duplicate!', 'COMPLETED:', '[Done]', '(Closed)', 'Done, Dec 8, 2026 (v2)',
  ];
  test('each form closes the row', () => {
    for (const c of closed) assert.equal(wholeClosedWord(c), true, c);
  });
  test('a question, another word or a bare number does not', () => {
    for (const c of ['Done?', 'Done 12', 'Not done', 'Not done 8/12', 'Done - partly', 'In progress 2.0', 'Open', 'v2', 'Dec 8, 2026', '']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('every listed example form closes the row, and the rule is the one text in README, SKILL.md and help', async () => {
    for (const f of DATE_FORMS) assert.equal(wholeClosedWord(`Done ${f}`), true, f);
    const rule = closedRule();
    for (const f of DATE_FORMS) assert.ok(rule.includes(f), f);
    assert.ok(readme.includes(rule));
    assert.ok(SKILL_MD.replace(/\s+/g, ' ').includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
    assert.ok((await cli(['add', '--help'])).out.replace(/\s+/g, ' ').includes(rule));
  });
});

describe('H3: pasted layouts warn, and the README lists exactly what is checked', () => {
  const warns = (text) => parseList(text).warning;
  const samples = {
    teams: 'Hollis Varga 10:42 AM\nThe export button is missing\n',
    teamsTwo: 'Hollis Varga, 9:05 PM\nThe export button is missing\n',
    messagesToday: 'Today 18:03\nThe export button is missing\n',
    messagesYesterday: 'Yesterday 6:03 PM\nThe export button is missing\n',
    messagesDay: 'Tue 6:03 PM\nThe export button is missing\n',
    delivered: 'The export button is missing\nDelivered\n',
    read: 'The export button is missing\nRead 18:31\n',
    ticket: 'Ticket #4411\nThe export button is missing\n',
    status: 'Status: Open\nThe export button is missing\n',
    priority: 'Priority: High\nThe export button is missing\n',
    requester: 'Requester: Noor Halvey\nThe export button is missing\n',
    helpdesk: 'Noor Halvey - Dec 9, 2026 08:14\nThe export button is missing\n',
    helpdeskDash: 'Noor Halvey — Dec 9, 2026 08:14\nThe export button is missing\n',
    githubOpened: 'hollis opened this issue on Dec 3\nThe export button is missing\n',
    githubCommented: 'hollis commented on Dec 3\nThe export button is missing\n',
    githubLabels: 'Labels\nThe export button is missing\n',
    mailFrom: 'From: Noor <noor@example.com>\nThe export button is missing\n',
    mailSubject: 'Subject: build 4\nThe export button is missing\n',
    mailSent: 'Sent: 9 December 2026 08:14\nThe export button is missing\n',
    wrote: 'On Tue, 9 Dec 2026 at 08:14, Noor wrote:\nThe export button is missing\n',
  };
  for (const [name, text] of Object.entries(samples)) {
    test(`${name} warns`, () => assert.ok(warns(text), name));
  }
  test('plain requests do not warn', () => {
    for (const t of ['Fix the login button\nTimer is slow at 10:30\nStatus bar overlaps the title\nRead the manual aloud\nToday view is empty\n']) assert.ok(!warns(t), t);
  });
  test('the README lists every pattern, in order, and the CLI prints the warning', async () => {
    let at = readme.indexOf('<!-- generated:pasted -->');
    assert.ok(at > 0);
    for (const [d] of PASTED_PATTERNS) {
      const next = readme.indexOf(`- ${d}`, at);
      assert.ok(next >= at, d);
      at = next;
    }
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: samples.teams });
    assert.match(r.out + r.err, /pasted chat|conversion/i);
  });
});

describe('H4: a near repeat inside one list is offered when a word is shared that nothing else uses', () => {
  test('"Would love a widget" and "Please add a widget for the home screen"', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Tide times are an hour off\nWould love a widget\nPlease add a widget for the home screen\n' });
    const j = json(r);
    const third = j.outcomes.find((x) => /widget for the home/.test(x.text));
    assert.equal(third.action, 'needs-triage', r.out);
    assert.equal(third.candidates[0].id, 'FB-002');
    assert.match(third.candidates[0].why, /earlier in this list/);
  });
  test('lines that follow one template, or name different quoted things, do not flag each other', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Make the logo bigger on the home page\nMake the title bigger on the about page\nMake the footer bigger on the contact page\nAdd a "Print recipe" button\nMake the "Add recipe" button bigger\n' });
    assert.equal(json(r).counts.added, 5, r.out);
  });
});

describe('M1: file names are read from the current directory, not from -C', () => {
  test("in notes/, 'fixledger -C ../app add feedback.txt' reads notes/feedback.txt and writes ../app/.fixledger", async () => {
    const root = tmpDir();
    const app = path.join(root, 'app');
    const notes = path.join(root, 'notes');
    fs.mkdirSync(app);
    fs.mkdirSync(notes);
    write(app, { 'feedback.txt': '- the wrong file from app\n' });
    write(notes, { 'feedback.txt': '- The export button is missing\n' });
    assert.equal((await cli(['init'], { cwd: app })).code, 0);
    const r = await cli(['-C', '../app', 'add', 'feedback.txt'], { cwd: notes });
    assert.equal(r.code, 0, r.err);
    const list = json(await cli(['list', '--json'], { cwd: app }));
    assert.deepEqual(list.map((i) => i.text), ['The export button is missing']);
    assert.ok(!fs.existsSync(path.join(notes, '.fixledger')));
    const r2 = await cli(['--dir', '../app', 'add', 'missing.txt'], { cwd: notes });
    assert.equal(r2.code, 2);
    assert.ok(r2.err.includes(path.join(notes, 'missing.txt')), r2.err);
  });
  test('-C with no value is an error, and help and README say only the ledger follows it', async () => {
    const dir = await project();
    for (const args of [['-C'], ['--dir'], ['list', '-C']]) {
      const r = await cli(args, { cwd: dir });
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /needs a directory|argument missing/);
    }
    assert.match((await cli(['--help'])).out, /Only the ledger follows -C/);
    assert.match(readme, /Only the ledger follows `-C`/);
  });
});

describe('LOW fixes', () => {
  test('L1: remove refuses an item with a check or a claim unless --force', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n- Footer year is old\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    const r = await cli(['remove', 'FB-001'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /--force/);
    assert.equal((await cli(['remove', 'FB-002'], { cwd: dir })).code, 0);
    assert.equal((await cli(['remove', 'FB-001', '--force'], { cwd: dir })).code, 0);
  });
  test('L2: check --confirm on a reported item says what to do', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other thing here\n' });
    const r = await run('check', 'FB-001', '--confirm');
    assert.equal(r.code, 2);
    assert.match(r.err, /run "fixledger verify" first/);
  });
  test('L3: escape sequences and control characters in a paste never reach the ledger', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- \u001b[31mred\u001b[0m button\n- \u001b]0;title\u0007next\u0008 thing\n' });
    const list = json(await cli(['list', '--json'], { cwd: dir }));
    assert.deepEqual(list.map((i) => i.text), ['red button', 'next thing']);
    assert.ok(!fs.readFileSync(path.join(dir, '.fixledger', 'LEDGER.md'), 'utf8').includes('\u001b'));
  });
  test('L4: a UTF-32 file is refused with a message', async () => {
    const dir = await project();
    const buf = Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0, 0x0a, 0, 0, 0]);
    write(dir, { 'u32.txt': '' });
    fs.writeFileSync(path.join(dir, 'u32.txt'), buf);
    const r = await cli(['add', 'u32.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /UTF-32/);
  });
  test('L5: an unreadable lock file is reported as unreadable', async () => {
    const dir = await project();
    const lock = path.join(dir, '.fixledger', 'lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    for (const name of ['lock', 'ledger.lock', '.lock']) fs.writeFileSync(path.join(dir, '.fixledger', name), 'not json');
    const r = await cli(['add', '-'], { cwd: dir, input: '- A thing\n' });
    assert.ok(!/pid undefined/.test(r.out + r.err), r.out + r.err);
  });
  test('L6: the link note names the new total, as the message does', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Search is slow\n- Login button does nothing\n- Logo looks blurry on retina\n' });
    const run = (...a) => cli(a, { cwd: dir });
    await run('add', '-', '--reimport', '--source', 'b2').catch(() => {});
    const r = await run('link', 'FB-002', 'FB-001');
    assert.equal(r.code, 0, r.err);
    const h = json(await run('show', 'FB-001', '--json')).history.find((e) => e.event === 're-raised');
    assert.match(h.note, /raised 2nd time/);
    assert.match(r.out, /2nd time/);
  });
  test('L7: "too" as also, and a repeated word, do not make labels', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Photo picker crashed\n' });
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Photo picker crashed on me too when I tapped\n' });
    assert.ok(!/over-correction|too when/.test(JSON.stringify(json(r).outcomes.map((o) => o.candidates ?? []))), r.out);
  });
  test('L8 and L9: the guide covers reactions, steps and tables, and the docs no longer say detail lines', async () => {
    for (const w of [/Same here, <their own words>/, /👍 2/, /steps to reproduce/, /Markdown table/, /tapbacks/]) assert.match(RULES, w);
    for (const text of [readme, RULES, (await cli(['remove', '--help'])).out, (await cli(['triage', '--help'])).out]) assert.doesNotMatch(text, /detail lines \(|with detail lines|has detail lines|sub-bullets/);
    assert.match((await cli(['add', '--help'])).out, /leading marker \(- \* \+ /);
  });
});
