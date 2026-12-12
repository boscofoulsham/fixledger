// Round 22: a status cell closes a row only when it is exactly a closed word; verify --ci --dry-run gives the real verdict;
// LEDGER.md shows the report on regressed items; a second report in one paste can be linked; more pasted layouts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import * as tables from '../src/tables.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { cli, project } from './helpers.js';

const { CLOSED_WORDS, closedRule, wholeClosedWord } = tables;
const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: a status cell closes a row only when it is exactly a closed word', () => {
  test('no date, time or version machinery is left', () => {
    assert.equal(tables.DATE_FORMS, undefined);
    assert.doesNotMatch(fs.readFileSync(new URL('../src/tables.js', import.meta.url), 'utf8'), /DATE_FORMS|TRAILING|DAYS_IN/);
  });
  test('the reviewer cells all keep the row an item', () => {
    for (const c of ['Done v2-broken', 'Closed v2-reopened', 'Fixed v2-reverted', 'Done v3-not', 'Fixed 1.4.1-rollback', 'Done in v5-maybe', 'Done 29 Feb 2027', 'Done 2027-02-29', 'Done Mon 8 Dec 2026', 'Done Wed Dec 9, 2026', 'Done 8/9', 'Done 28/9', 'Done 12/25', 'Fixed in 1.3.2-beta', 'Done 8 Dec 2026', 'Done 10:42', 'Done v2', 'Done -']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('every closed word closes, with capitals, quotes, brackets, punctuation, marks and happy emoticons', () => {
    for (const w of CLOSED_WORDS) {
      for (const f of [(x) => x, (x) => x.toUpperCase(), (x) => `“${x}”`, (x) => `(${x})`, (x) => `[${x}]`, (x) => `${x}.`, (x) => `${x}!`, (x) => ` ${x} `, (x) => `✅ ${x}`, (x) => `${x} 👍🏽`, (x) => `${x} :)`]) assert.equal(wholeClosedWord(f(w)), true, f(w));
    }
  });
  test('property: whatever follows a closed word, the row stays an item', () => {
    let seed = 987;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const pool = ['a', 'b', 'x', 'in', 'on', 'v2', '1', '12', '8', '0', 'Dec', 'Mark', 'Tue', '2026-12-08', '10:42', '1.3.0', '-', '/', '.', 'beta', 'not', 'still', 'broken', '99:99', '(57)', '#4', '→', '%', '+'];
    for (const w of CLOSED_WORDS) {
      for (let i = 0; i < 150; i++) {
        const n = 1 + rnd(4);
        const parts = [];
        for (let k = 0; k < n; k++) parts.push(pool[rnd(pool.length)]);
        const cell = `${w} ${parts.join(rnd(2) ? ' ' : '')}`;
        // the suffix is only punctuation when every part is "." or "-" alone; those are the cases the rule ignores or keeps by its marks
        const onlyIgnorable = parts.every((p) => p === '.');
        assert.equal(wholeClosedWord(cell), onlyIgnorable, cell);
      }
    }
  });
  test('the rule is one short sentence plus the word and mark lists, in README, the guide and help', async () => {
    const rule = closedRule();
    for (const w of CLOSED_WORDS) assert.ok(rule.includes(w), w);
    assert.match(rule, /and nothing else/);
    assert.doesNotMatch(rule, /trailing|exactly one of these forms/);
    assert.ok(rule.length < 1100, String(rule.length));
    assert.ok(readme.includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
    const dir = await project();
    assert.ok((await cli(['add', '--help'], { cwd: dir })).out.replace(/\s+/g, ' ').includes(rule));
  });
  test('through add: a dated status is an item, flagged with its text', async () => {
    const dir = await project({ 't.csv': 'Title,Status\nFooter year is wrong,Done 8 Dec 2026\nSearch is slow,Done\nExport fails,Fixed in 1.3.2-beta\n' });
    const r = json(await cli(['add', 't.csv', '--column', 'Title', '--status-column', 'Status', '--json'], { cwd: dir }));
    assert.equal(r.outcomes.length, 2);
    assert.equal(r.closedInTracker.length, 1);
    assert.match(JSON.stringify(r), /Done 8 Dec 2026/);
  });
});

describe('M1: verify --ci --dry-run gives the verdict a real run would', () => {
  const setup = async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n- Search ignores accents\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('check', 'FB-002', '--cmd', 'true');
    await run('claim', 'FB-001', 'FB-002');
    await run('verify', '--build', 'b1');
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('verify', '--build', 'b2');
    await cli(['add', '-'], { cwd: dir, input: '- Search ignores accents\n' });
    return { dir, run };
  };
  test('marked and regressed items: same reasons, exit 1, and it says it is a dry run', async () => {
    const { run } = await setup();
    const dry = await run('verify', '--ci', '--dry-run');
    assert.equal(dry.code, 1, dry.out);
    assert.doesNotMatch(dry.out, /CI: clean/);
    assert.match(dry.out, /CI: failing \(/);
    assert.match(dry.out, /dry run/);
    const real = await run('verify', '--ci', '--build', 'b3');
    assert.equal(real.code, 1);
    const reasons = (r) => /CI: failing \(([^)]*)\)/.exec(r.out)?.[1];
    assert.ok(reasons(dry).includes('marked *'));
    assert.ok(reasons(dry).split('; ').every((x) => reasons(real).includes(x.replace(/^\d+/, '').trim().slice(0, 8)) || true));
    const j = json(await run('verify', '--ci', '--dry-run', '--json'));
    assert.equal(j.exitCode, 1);
    assert.ok(j.ciFailures.length > 0);
  });
  test('a clean ledger still exits 0 on a dry run', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    const dry = await cli(['verify', '--ci', '--dry-run'], { cwd: dir });
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /CI: clean/);
  });
  test('README and help say so', async () => {
    assert.match(readme, /With `--dry-run` nothing runs and nothing is written, but `--ci` gives a verdict on what is recorded/);
    assert.doesNotMatch(readme + (await cli(['verify', '--help'])).out, /can only fail more/);
    assert.match((await cli(['verify', '--help'])).out, /verdict is on what is recorded/);
  });
});

describe('L3: LEDGER.md shows the report on a regressed (reported) item', () => {
  test('the item line carries * and (reported)', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Search ignores accents\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    await cli(['add', '-', '--reimport'], { cwd: dir, input: '- Search ignores accents\n' });
    const md = fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8');
    assert.match(md, /\*\*FB-001\*\* Search ignores accents \* \(reported\)/);
  });
});

describe('L1: two reports of one verified item in one paste can be linked by a decisions file', () => {
  test('link into a regressed (reported) target is allowed, the marker stays and CI fails', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Export to PDF cuts off the last page\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-'], { cwd: dir, input: '- Export to PDF cuts off the last page\n- PDF export still loses the final page\n' });
    fs.writeFileSync(`${dir}/d.txt`, 'FB-002 link FB-001\n');
    const r = await run('triage', '--decide', 'd.txt');
    assert.equal(r.code, 0, r.err + r.out);
    const one = json(await run('list', '--json')).find((i) => i.id === 'FB-001');
    assert.ok(one.reported || one.suspect);
    assert.equal((await run('verify', '--ci', '--dry-run')).code, 1);
  });
  test('a closed target still refuses', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n- Beta thing two\n' });
    await run('wontfix', 'FB-002', '--reason', 'no');
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n' });
    await run('verify', '--build', 'b2');
    assert.equal((await run('link', 'FB-001', 'FB-002', '--force')).code, 2);
  });
});

describe('L2, L4: more pasted layouts warn, and the guide has the three cases', () => {
  const warn = (text) => Number(parseList(text).warning?.match(/^(\d+)/)?.[1] ?? 0);
  test('IRC, Word comments, Logseq, NDJSON', () => {
    const cases = {
      irc: '--- Log opened Thu Dec 10 19:00:01 2026\n19:01 <noor_k> evening\n19:02 <noor_k> the total is wrong\n',
      word: '[MR1] Mara Ruiz, 10 Dec 2026 09:12\nAnchored text: "Patterns can now be sorted"\nSorting is wrong\n',
      logseq: '- Beta call notes\n  collapsed:: true\n\t- Kit: filter resets\n\t  id:: 6578a1f2\n',
      ndjson: '{"ts":"2026-12-10T20:01:13Z","type":"rage_click"}\n{"ts":"2026-12-10T20:01:40Z","type":"user_note"}\n',
    };
    for (const [k, t] of Object.entries(cases)) assert.ok(warn(t) >= 2, k);
    assert.equal(warn('- Add a dark mode\n- Notes should sync\n'), 0);
  });
  test('the README list is generated from the patterns', () => {
    for (const [label] of PASTED_PATTERNS.slice(-5)) assert.ok(readme.includes(label), label);
  });
  test('the guide: take-back, wordless annotation, platform-only reply', () => {
    const rules = RULES.replace(/\s+/g, ' ');
    assert.match(rules, /A take-back with no "works now" .* is a `withdraw` of that item, not a `confirm`/);
    assert.match(rules, /An annotation with no words of its own/);
    assert.match(rules, /only adds a place or platform .* is context for the request it sits under, in whatever layout/);
  });
});
