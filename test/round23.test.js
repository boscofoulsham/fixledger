// Round 23: the dry-run verdict is honest about what it cannot know; the closed rule and the code agree at the edges; a Duplicate row
// matches an item added by an earlier row of the same table; wording and warnings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { closedRule, wholeClosedWord } from '../src/tables.js';
import { cli, project } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: the dry-run verdict says what it does not know, and the two can differ in both directions', () => {
  const setup = async (ok) => {
    const dir = await project(ok ? { 'ok.txt': 'x' } : {});
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Footer year is wrong\n' });
    await run('check', 'FB-001', '--cmd', 'test -f ok.txt');
    await run('claim', 'FB-001');
    return { dir, run };
  };
  test('dry run fails on a failing item whose check now passes; the real run passes', async () => {
    const { dir, run } = await setup(false);
    await run('verify', '--build', 'b1');
    fs.writeFileSync(`${dir}/ok.txt`, 'x');
    const dry = await run('verify', '--ci', '--dry-run');
    assert.equal(dry.code, 1);
    assert.match(dry.out, /may pass when its check runs/);
    assert.doesNotMatch(dry.out, /can only add to it|can only fail more/);
    const real = await run('verify', '--ci', '--build', 'b2');
    assert.equal(real.code, 0, real.out);
  });
  test('dry run is clean on a verified item whose check now fails; the real run fails', async () => {
    const { dir, run } = await setup(true);
    assert.equal((await run('verify', '--build', 'b1')).code, 0);
    fs.rmSync(`${dir}/ok.txt`);
    const dry = await run('verify', '--ci', '--dry-run');
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /dry run: no check ran; a real run can still fail/);
    assert.equal((await run('verify', '--ci', '--build', 'b2')).code, 1);
  });
  test('README, help and the output no longer promise "can only fail more"', async () => {
    const dir = await project();
    const help = (await cli(['verify', '--help'], { cwd: dir })).out;
    for (const t of [readme, help]) {
      assert.doesNotMatch(t, /can only fail more|can only add to it/);
      assert.match(t, /may pass when its check runs/);
    }
    assert.match(readme, /a marked ledger always exits 1/);
  });
});

describe('H1b: a marked ledger exits 1 on every dry-run form', () => {
  test('text, --json and --only', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--reimport'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('verify', '--build', 'b2');
    for (const a of [['--ci', '--dry-run'], ['--ci', '--dry-run', '--json'], ['--ci', '--dry-run', '--allow-skips', '--allow-unchecked'], ['--ci', '--dry-run', '-v']]) {
      const r = await run('verify', ...a);
      assert.equal(r.code, 1, a.join(' '));
      assert.equal((await run('verify', ...a.filter((x) => x !== '--dry-run'), '--build', `r${a.length}`)).code, 1, a.join(' '));
    }
    assert.equal(json(await run('verify', '--ci', '--dry-run', '--json')).exitCode, 1);
  });
});

describe('L1: the closed rule and the code agree at the edges', () => {
  test('hyphen and underscore variants, lone skin tones and joiners keep the row an item', () => {
    for (const c of ["Won't-fix", 'Wont_fix', "won't-do", 'Done 🏽', 'Done 👍‍👍', 'Done :(:(', 'Done :(', 'Done ( )', 'Done []', 'Done :/']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('the listed forms still close', () => {
    for (const c of ["Won't fix", 'Wont fix', 'Wontfix', 'Done 👍🏽', 'Done ✔︎', 'Done :)', ':) Done', 'Done (:', 'Resolved ✅']) assert.equal(wholeClosedWord(c), true, c);
  });
  test('a happy emoticon is stripped only as a whole word', () => {
    assert.equal(wholeClosedWord('Done :):('), false);
    assert.equal(wholeClosedWord('Done;)x'), false);
  });
  test('the rule says so, in README, the guide and help', async () => {
    const rule = closedRule();
    assert.match(rule, /A hyphen or underscore inside a word, a lone skin tone or joiner, an emoticon that is not listed \(glued to a word, doubled, or another face\), and an empty box keep the row an item/);
    assert.match(rule, /as a separate word/);
    assert.ok(readme.includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
  });
});

describe('L2: a Duplicate row matches an item added by an earlier row of the same table', () => {
  test('it is noted on that item, not "matches no item"', async () => {
    const dir = await project({ 't.csv': 'Title,Status\nAdd a dark theme,Open\nAdd a dark theme,Duplicate\n' });
    const r = await cli(['add', 't.csv', '--column', 'Title', '--status-column', 'Status'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out + fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8'), /matches no item/);
    assert.match(r.out, /FB-001, open, status unchanged/);
    assert.match(fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8'), /closed in tracker \(Duplicate\)/);
  });
  test('a closed row of nothing still says it matches no item', async () => {
    const dir = await project({ 't.csv': 'Title,Status\nAdd a dark theme,Open\nPrint the invoices in colour,Done\n' });
    const r = await cli(['add', 't.csv', '--column', 'Title', '--status-column', 'Status'], { cwd: dir });
    assert.match(r.out, /matches no item/);
  });
});

describe('L3: the link refusal gives a true reason', () => {
  test('"a person must decide this link"', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n- Beta thing two\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await run('wontfix', 'FB-002', '--reason', 'no');
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n' });
    await run('verify', '--build', 'b2');
    const r = await run('link', 'FB-001', 'FB-002', '--force');
    assert.equal(r.code, 2);
    assert.match(r.err, /a person must decide this link/);
    assert.doesNotMatch(r.err, /lost from view/);
  });
});

describe('L4: four more pasted layouts warn', () => {
  const warn = (text) => Number(parseList(text).warning?.match(/^(\d+)/)?.[1] ?? 0);
  test('SMS XML, HTML e-mail, Org-mode, Confluence table', () => {
    const cases = {
      sms: '<sms protocol="0" address="+15550100" body="the app crashes" />\n<sms protocol="0" address="+15550100" body="again" />\n',
      html: 'The export is broken<br>and slow<br/>\n<blockquote>earlier note</blockquote>\n',
      org: '** TODO Fix the sort order\n:PROPERTIES:\n:ID: 1\n',
      wiki: '||Step||Result||\n||open map||blank||\n',
    };
    for (const [k, t] of Object.entries(cases)) assert.ok(warn(t) >= 2, k);
    assert.equal(warn('- Add a dark mode\n- Notes should sync across the todo list\n'), 0);
  });
  test('the README list is generated from the patterns', () => {
    for (const [label] of PASTED_PATTERNS.slice(-5)) assert.ok(readme.includes(label), label);
  });
});

describe('L5, L6, Limits', () => {
  test('guide: entities, test-script tables, which wording a restatement takes', () => {
    const rules = RULES.replace(/\s+/g, ' ');
    assert.match(rules, /Decode XML and HTML entities/);
    assert.match(rules, /A test-script table \(Step \/ Expected \/ Actual \/ Result\)/);
    assert.match(rules, /worded as the SECOND tester's restatement/);
  });
  test('the in-paste rule says folded synonyms count', () => {
    assert.match(readme, /after spellings, plurals and the synonyms of the built-in table are folded/);
  });
  test('Limits says a git checkout removes the marker', () => {
    assert.match(readme, /`git checkout -- \.fixledger` .* removes the re-report marker/);
  });
});
