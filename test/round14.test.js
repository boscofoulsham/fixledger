// Round 14: headings, status cells, malformed tables, the conversion guide for forms, and the re-raise workflow in the guide.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { parseList, parseTable } from '../src/parser.js';
import { wholeClosedWord, startsClosed } from '../src/tables.js';
import { cli, project } from './helpers.js';

const texts = (p) => p.items.map((i) => i.text);
const json = (r) => JSON.parse(r.out);
const read = (dir, f) => fs.readFileSync(path.join(dir, '.fixledger', f), 'utf8');

describe('H1: an e-mail address in a heading is masked, and so is the tag made from it', () => {
  test('parseList: the tag is made from the masked title', () => {
    const p = parseList('## From zara.quill@example.com\n- Export crashes\n');
    assert.deepEqual(p.items[0].tags, ['from-z-example-com']);
    assert.ok(!JSON.stringify(p).includes('zara'));
  });
  test('add: nothing stored or printed carries the address or its local part', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '## From zara.quill@example.com\n- Export crashes\n- Export crashes\n## Mail ZARA.QUILL@example.com\n- Export crashes\n' });
    const all = `${r.out}${r.err}${read(dir, 'ledger.json')}${read(dir, 'LEDGER.md')}${(await cli(['list', '--json'], { cwd: dir })).out}${(await cli(['triage'], { cwd: dir })).out}`;
    assert.doesNotMatch(all, /zara\.quill|ZARA\.QUILL|zara-quill/i);
  });
});

describe('H2: only "## " and deeper are headings', () => {
  test('a line that starts with a single "# " is an item, with its text', async () => {
    const p = parseList('# of sets resets to 3 after a workout\n- Rest timer is too quiet\n# Timer still drifts\n');
    assert.deepEqual(texts(p), ['# of sets resets to 3 after a workout', 'Rest timer is too quiet', '# Timer still drifts']);
    assert.deepEqual(p.items.map((i) => i.tags), [[], [], []]);
    assert.deepEqual(p.headings, []);
    const dir = await project();
    const r = json(await cli(['add', '-', '--json'], { cwd: dir, input: '# of sets resets to 3\n' }));
    assert.equal(r.counts.added, 1);
  });
  test('## to ###### are still headings', () => {
    const p = parseList('## A\n### B\n###### C\n- x1\n');
    assert.deepEqual(p.items[0].tags, ['a', 'b', 'c']);
  });
  test('the guide and the README say so', () => {
    assert.match(RULES, /single `# `/);
    assert.match(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /single `# `/);
  });
});

describe('H3: the status cell rule, and it fails closed', () => {
  const closed = ['Done', 'done.', 'DONE!', 'Won\'t fix', 'Won’t fix', 'Won‘t fix', 'Won´t fix', 'wontfix', 'Wont fix', '“Fixed”', 'Resolved ✅', 'Duplicate', ' fixed '];
  const open = ['Resolved?', 'Done?', 'Fixed??', 'Done - not for me', 'Closed (still broken on iPad)', 'Not fixed', 'Open', '', 'Fixed?!', 'Duplicate of 12', 'Closed (2026-12-01)', 'Completed 1.4.2'];
  for (const c of closed) test(`closed: ${JSON.stringify(c)}`, () => assert.equal(wholeClosedWord(c), true));
  for (const c of open) test(`never closes a row: ${JSON.stringify(c)}`, () => assert.equal(wholeClosedWord(c), false));
  test('an uncertain status is an item flagged "closed, or still a request?"', () => {
    const p = parseTable('Title,Status\nA,Resolved?\nB,Won’t fix\nC,Open\nD,Done - mostly\n', { columns: ['Title'], statusColumn: 'Status' });
    assert.deepEqual(texts(p), ['A', 'C', 'D']);
    assert.ok(p.items[0].unsure && p.items[2].unsure && !p.items[1].unsure);
    assert.equal(p.skipped.filter((s) => s.closed).length, 1);
    assert.equal(startsClosed('Resolved?'), true);
  });
  test('the guide and the README name the rule', () => {
    assert.match(RULES, /quote marks and apostrophes of any kind/);
    assert.match(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /quote marks and apostrophes of any kind/);
  });
});

describe('M1: forms with compound answers are converted, not read as a table', () => {
  test('the guide sends compound form exports to a plain list and tables only to one-request cells', () => {
    assert.match(RULES, /ONLY when each cell of the request column\(s\) is already one request/);
    assert.match(RULES, /form export with compound answers/);
    assert.match(RULES, /second tester's \+1/);
  });
  test('a compound form CSV read as a table keeps each cell as one item (so it must be converted first)', () => {
    const p = parseTable('Name,Problem\nA,"PDF export cuts the last line. Also the cover page has the wrong date"\n', { columns: ['Problem'] });
    assert.equal(p.items.length, 1);
    const list = parseList('PDF export cuts the last line\nThe cover page has the wrong date\n');
    assert.equal(list.items.length, 2);
  });
});

describe('malformed or foreign tables: a warning, never a rejection', () => {
  test('L2: a CR-only CSV is read', () => {
    const p = parseTable('Title,Status\rSearch is slow,Open\rExport crashes,Done\r', { columns: ['Title'], statusColumn: 'Status' });
    assert.deepEqual(texts(p), ['Search is slow']);
    assert.equal(p.skipped.filter((s) => s.closed).length, 1);
  });
  test('L3: an unclosed quote and a row with extra cells give one warning', () => {
    const a = parseTable('Title,Status\n"Quote broken,Open\nSecond,Open\n', { columns: ['Title'] });
    assert.match(a.warning, /never closed/);
    const b = parseTable('Title,Status\nFix the date, then the time,Open\n', { columns: ['Title'] });
    assert.match(b.warning, /more cells than the header/);
    assert.equal(parseTable('Title,Status\nok,Open\n', { columns: ['Title'] }).warning, undefined);
  });
  test('L4: a semicolon-separated CSV is read, with a warning', async () => {
    const dir = await project({ 'f.csv': 'Title;Status\nSearch is slow;Open\nExport crashes;Done\n' });
    const r = await cli(['add', 'f.csv', '--column', 'Title', '--status-column', 'Status'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Warning: Check the table: the first row is separated by semicolons/);
    assert.match(r.out, /FB-001  added +Search is slow/);
  });
  test('L2 through the CLI: a CR-only .csv adds its rows', async () => {
    const dir = await project({ 'm.csv': 'Title,Status\rSearch is slow,Open\rOther thing,Open\r' });
    const r = json(await cli(['add', 'm.csv', '--column', 'Title', '--json'], { cwd: dir }));
    assert.equal(r.counts.added, 2);
  });
});

describe('L5, L6: pasted-copy warning for TestFlight copies, and an empty marker', () => {
  test('a TestFlight-style copy gives the warning', () => {
    const p = parseList('Feedback\nHana Roe\nQuillnest 1.0 (5)\niOS 18.2\nDec 9, 2026 at 7:41 PM\nBattery 64%\nConnection Type WiFi\nComment\nTyping lags badly\n');
    assert.ok(p.warning, 'warned');
    assert.equal(p.items.length, 9);
  });
  test('a request that merely contains the word comment does not warn', () => {
    assert.equal(parseList('Comment box is too small\nBattery drain is high\n').warning, undefined);
  });
  test('"1. " and a bare "-" are skipped, not items', () => {
    const p = parseList('1. \n-\n2)\n- real request\n');
    assert.deepEqual(texts(p), ['real request']);
    assert.equal(p.skipped.length, 3);
  });
});

describe('H4: the guide workflow (verify, add, implement, claim, verify) cannot clear a reported regression', () => {
  const setup = async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    return { dir, run };
  };
  const item = async (dir) => json(await cli(['list', '--json'], { cwd: dir }))[0];
  test('exact sequence: verify BEFORE add, add, claim, verify with the same check stays open and fails --ci', async () => {
    const { dir, run } = await setup();
    await run('verify', '--build', 'b2pre');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Another thing\n' });
    assert.equal((await item(dir)).status, 'regressed');
    await run('claim', 'FB-001', '--note', 'fixed');
    const v = await run('verify', '--build', 'b2', '--ci', '--allow-unchecked');
    assert.equal(v.code, 1, v.out);
    assert.match(v.out, /re-raised after verification/);
    const it = await item(dir);
    assert.equal(it.status, 'open');
    assert.ok(it.suspect);
    assert.ok(!it.reported, 'reported is cleared once verify has run');
    assert.doesNotMatch((await run('list')).out, /verified \(reported\)/);
  });
  test('neither the same check nor a different one clears it; only a person does', async () => {
    const { dir, run } = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other\n' });
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b2');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b3');
    assert.equal((await item(dir)).status, 'open');
    await run('check', 'FB-001', '--cmd', 'test 1 = 1', '--force');
    await run('claim', 'FB-001');
    const v = await run('verify', '--build', 'b4', '--ci', '--allow-unchecked');
    assert.equal(v.code, 1, v.out);
    assert.match(v.out, /re-raised/);
    const it = await item(dir);
    assert.equal(it.status, 'open');
    assert.ok(it.suspect);
    assert.equal((await run('check', 'FB-001', '--confirm')).code, 0);
    assert.ok(!(await item(dir)).suspect);
  });
  test('a failing check confirms the report and the marker stays', async () => {
    const { dir, run } = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other\n' });
    await run('check', 'FB-001', '--cmd', 'false', '--force');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b2');
    const it = await item(dir);
    assert.equal(it.status, 'failing');
    assert.ok(it.suspect && !it.reported);
  });
  test('the guide says what to do', () => {
    assert.match(RULES, /does not clear the report/);
    assert.match(RULES, /Only a person clears the marker/);
  });
});
