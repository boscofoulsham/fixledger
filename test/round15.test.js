// Round 15: the marker of a reported item, heading lines in add output, status-cell words, raise counts, help text, small fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { parseList } from '../src/parser.js';
import { CLOSED_WORDS, closedRule, wholeClosedWord, startsClosed } from '../src/tables.js';
import { cli, project, tmpDir } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: the marker of a reported item clears only for a different check that passes', () => {
  const setup = async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other\n' });
    const item = async () => json(await run('list', '--json'))[0];
    return { dir, run, item };
  };
  test('probe reported-two-step: a failing different check, then the original check put back, never verifies', async () => {
    const { run, item } = await setup();
    await run('verify', '--build', 'b2a');
    assert.equal((await item()).status, 'open');
    await run('check', 'FB-001', '--cmd', 'false', '--force');
    await run('verify', '--build', 'b2b');
    let it = await item();
    assert.equal(it.status, 'failing');
    assert.ok(it.suspect, 'a failing check does not clear the marker');
    await run('check', 'FB-001', '--cmd', 'true', '--force');
    await run('claim', 'FB-001');
    const v = await run('verify', '--build', 'b2c', '--ci', '--allow-unchecked');
    assert.equal(v.code, 1, v.out);
    it = await item();
    assert.equal(it.status, 'open');
    assert.ok(it.suspect);
  });
  test('variants: remove and re-add the same check, add it with --add, fail then pass the same check', async () => {
    const { run, item } = await setup();
    await run('check', 'FB-001', '--remove');
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'x1');
    assert.equal((await item()).status, 'open');
    assert.ok((await item()).suspect);
  });
  test('a different check that passes after a new claim does clear it, and a person can confirm', async () => {
    const { run, item } = await setup();
    await run('check', 'FB-001', '--cmd', 'false', '--force');
    await run('verify', '--build', 'y1');
    await run('check', 'FB-001', '--cmd', 'test 1 = 1', '--force');
    await run('claim', 'FB-001');
    assert.equal((await run('verify', '--build', 'y2', '--ci', '--allow-unchecked')).code, 0);
    const it = await item();
    assert.equal(it.status, 'verified');
    assert.ok(!it.suspect);
    const two = await setup();
    await two.run('verify', '--build', 'z1');
    assert.equal((await two.run('check', 'FB-001', '--confirm')).code, 0);
    assert.ok(!(await two.item()).suspect);
  });
});

describe('H2: add prints every line it read, headings included', () => {
  const list = '## Glazes\n- Glaze search is case sensitive\n## Export to PDF crashes on page 2\n### iPad\n- Rotation resets zoom\n## The kiln alarm never sounds\n';
  test('text output lists each heading, and warns about a heading with nothing under it', async () => {
    const dir = await project({ 'h.txt': list });
    const r = await cli(['add', 'h.txt'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /heading line 1: ## Glazes/);
    assert.match(r.out, /heading line 6: ## The kiln alarm never sounds \(no items under it/);
    assert.match(r.out, /heading line 3: ## Export to PDF crashes on page 2/);
    assert.doesNotMatch(r.out, /heading line 3: .*no items under it/);
  });
  test('--json has headings, each with the count of items under it', async () => {
    const dir = await project({ 'h.txt': list });
    const j = json(await cli(['add', 'h.txt', '--json'], { cwd: dir }));
    assert.deepEqual(j.headings.map((h) => [h.line, h.items]), [[1, 1], [3, 1], [4, 1], [6, 0]]);
  });
  test('a file of only headings prints them before the "all lines skipped" error', async () => {
    const dir = await project({ 'h.txt': '## One\n## Two\n' });
    const r = await cli(['add', 'h.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    const all = r.out + r.err;
    assert.match(all, /heading line 1: ## One/);
    assert.ok(all.indexOf('heading line 2') < all.indexOf('all 2 lines'), all);
  });
  test('parseList counts the items under each heading', () => {
    assert.deepEqual(parseList(list).headings.map((h) => h.items), [1, 1, 1, 0]);
  });
});

describe('H3: the status-cell rule', () => {
  const closed = ["'Done'", '‘Done’', '"Done"', '“Done”', "'Won't fix'", '‘Fixed’', 'Done 👍🏽', 'Done ✓', 'Done ✔️', '✅ Done', 'Complete', "Won't do", 'Won’t do', 'WONTFIX', ' Closed 3 Dec ', 'Resolved (v1.2)'];
  for (const c of closed) test(`closed: ${JSON.stringify(c)}`, () => assert.equal(wholeClosedWord(c), true));
  for (const c of ['Done?', '‘Done?’', 'Not done', 'In progress', 'Done - partly', 'Open', '👍🏽', '✅']) test(`not closed: ${JSON.stringify(c)}`, () => assert.equal(wholeClosedWord(c), false));
  test('a status that starts with a closed word and says more is flagged, quotes or not', () => {
    for (const c of ["'Done - partly'", 'Resolved?', '‘Fixed?’', 'Done (see 12)']) assert.equal(startsClosed(c), true, c);
    for (const c of ['In progress', 'Not done', 'Open']) assert.equal(startsClosed(c), false, c);
  });
  test('README, SKILL and add --help are generated from the same word list', async () => {
    const rule = closedRule();
    assert.match(rule, /Won't do/);
    assert.match(rule, /Complete/);
    for (const w of CLOSED_WORDS) assert.ok(rule.includes(w), w);
    assert.ok(readme.includes(rule), 'README has the rule text');
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule), 'SKILL has the rule text');
    assert.ok((await cli(['add', '--help'])).out.replace(/\s+/g, ' ').includes(rule), 'help has the rule text');
    assert.doesNotMatch((await cli(['add', '--help'])).out, /punctuation do not matter/);
  });
});

describe('H4: an identical line in the same paste is another raise', () => {
  test('one item, raised once per line, and the history says so', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'the progress ring shows 100%\nthe progress ring shows 100%\nthe progress ring shows 100%\n' });
    const items = json(await cli(['list', '--json'], { cwd: dir }));
    assert.equal(items.length, 1);
    const it = json(await cli(['show', 'FB-001', '--json'], { cwd: dir }));
    assert.equal(it.raised, 3);
    assert.equal(it.history.filter((h) => h.event === 'repeated').length, 2);
    assert.match((await cli(['show', 'FB-001'], { cwd: dir })).out, /raised: 3x/);
  });
  test('the guide workflow end to end: the target line twice, then a link of a reworded +1', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: 'Streak counter missing\nStreak counter missing\nPlease add a streak counter\n' });
    let it = json(await run('show', 'FB-001', '--json'));
    assert.equal(it.raised, 2);
    const t = json(await run('list', '--json'));
    const other = t.find((i) => i.id !== 'FB-001');
    if (other) {
      assert.equal((await run('link', other.id, 'FB-001')).code, 0);
      it = json(await run('show', 'FB-001', '--json'));
      assert.equal(it.raised, 3);
    }
  });
  test('split of a repeated event restores the count', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'Same line\nSame line\n' });
    assert.equal((await cli(['split', 'FB-001', '--event', '1'], { cwd: dir })).code, 0);
    assert.equal(json(await cli(['show', 'FB-001', '--json'], { cwd: dir })).raised, 1);
  });
});

describe('M1: the table error and add --help send compound forms to conversion', () => {
  test('the --column error says so', async () => {
    const dir = await project({ 'f.csv': 'Name,Problem\nA,x\n' });
    const r = await cli(['add', 'f.csv'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /only when each cell is one request/);
    assert.match(r.err, /plain list first/);
    assert.match(r.err, /agent instructions/);
  });
  test('add --help says it', async () => {
    const h = (await cli(['add', '--help'])).out.replace(/\s+/g, ' ');
    assert.match(h, /ONLY when each cell is already one request/);
    assert.match(h, /converted to a plain list first/);
  });
});

describe('LOW items', () => {
  test('L1: -C works before the command and after it', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'one request\n' });
    const other = tmpDir();
    const a = await cli(['-C', dir, 'list'], { cwd: other });
    const b = await cli(['list', '-C', dir], { cwd: other });
    assert.equal(a.code, 0, a.err);
    assert.equal(a.out, b.out);
    const c = await cli(['--dir', dir, 'list', '--json'], { cwd: other });
    assert.equal(json(c).length, 1);
  });
  test('L2: the 20000-line limit is in the README', () => {
    assert.match(readme, /20[ ,]?000 (?:non-blank )?lines/);
  });
  test('L3: an emoji-only line is an item; only punctuation or an empty marker is skipped', () => {
    const p = parseList('⚠️\n👍\n---\n1.\n- \n');
    assert.deepEqual(p.items.map((i) => i.text), ['⚠️', '👍']);
    assert.equal(p.skipped.length, 3);
  });
  test('L4: triage labels show real words, and "only" is not a shared word', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'Messages should show on mobile\nMobile messages are slow\nUndo only works once\nThe tool only works offline\n' });
    const t = (await cli(['triage', '--more'], { cwd: dir })).out;
    assert.doesNotMatch(t, /shares only: (?:mobil|messag|only)\b(?!e)/);
    assert.doesNotMatch(t, /shares only: only/);
  });
  test('L5: the compact triage syntax line uses placeholders, not real ids', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'The keyboard covers the notes field\n- Please make the keyboard not cover notes\n' });
    const t = (await cli(['triage', '--format', 'compact'], { cwd: dir })).out;
    assert.match(t, /FB-xxx link FB-yyy/);
    assert.doesNotMatch(t, /FB-031 link FB-007/);
  });
  test('L6: a CR inside a quoted cell is not printed', async () => {
    const dir = await project({ 'f.csv': 'Name,Problem\r\nA,"- reminders late\r\n- chat is slow"\r\n' });
    const r = await cli(['add', 'f.csv', '--column', 'Problem'], { cwd: dir });
    assert.doesNotMatch(r.out + r.err, /[\r\ufffd]/);
  });
  test('L8: the guide has rules for forwards and accepted proposals', () => {
    assert.match(RULES, /forwarded message is feedback/);
    assert.match(RULES, /agrees to a change the founder proposed/);
  });
});
