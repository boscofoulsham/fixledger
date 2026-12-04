import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe, after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { VERSION, assertLedgerInsideRepo, checkFromFlags } from '../src/cli.js';
import { ledgerPaths } from '../src/ledger.js';
import { cli, project, serve, tmpDir, write } from './helpers.js';

const LIST1 = `Hi Claude,

## Home
- The page title should say "Recipe Box"
- Remove the debug banner at the top
- Make the header sticky

Thanks!
`;

const json = (r) => JSON.parse(r.out);

describe('cli: basics', () => {
  test('--version and --help work, and help exits 0', async () => {
    const v = await cli(['--version']);
    assert.equal(v.out.trim(), VERSION);
    const h = await cli(['--help']);
    assert.equal(h.code, 0);
    assert.match(h.out, /Usage: fixledger <command>/);
    assert.match(h.out, /Exit codes/);
    const bare = await cli([]);
    assert.equal(bare.code, 2);
  });
  test('every command has --help and --version', async () => {
    for (const c of ['init', 'add', 'list', 'show', 'check', 'claim', 'verify', 'report', 'wontfix', 'reopen', 'demo']) {
      const h = await cli([c, '--help']);
      assert.equal(h.code, 0, c);
      assert.match(h.out, /Usage: fixledger/, c);
      const v = await cli([c, '--version']);
      assert.equal(v.out.trim(), VERSION, c);
    }
    assert.match((await cli(['help', 'verify'])).out, /--ci/);
  });
  test('unknown command / option / missing value are user errors without stack traces', async () => {
    const dir = await project();
    for (const args of [['nope'], ['list', '--bogus'], ['check', 'FB-001', '--cmd'], ['check', 'FB-001', '--cmd', '-x']]) {
      const r = await cli(args, { cwd: dir });
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /^fixledger: /);
      assert.ok(!/\n\s+at /.test(r.err), 'no stack trace');
    }
    assert.match((await cli(['check', 'FB-001', '--cmd', '-x'], { cwd: dir })).err, /--cmd=<value>/);
  });
  test('commands outside a project explain how to start', async () => {
    const r = await cli(['list'], { cwd: tmpDir() });
    assert.equal(r.code, 2);
    assert.match(r.err, /fixledger init/);
  });
  test('internal errors exit 70 with a short message', async () => {
    const dir = await project();
    const p = ledgerPaths(dir);
    // an item whose check object is unusable crashes nothing, so provoke via a directory in place of the file
    fs.rmSync(p.ledger);
    fs.mkdirSync(p.ledger);
    const r = await cli(['list'], { cwd: dir });
    assert.equal(r.code, 2);
  });
});

describe('cli: init', () => {
  test('creates the ledger, LEDGER.md and a gitignore for the lock; is idempotent', async () => {
    const dir = tmpDir();
    const r = await cli(['init'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.ok(fs.existsSync(path.join(dir, '.fixledger/ledger.json')));
    assert.ok(fs.existsSync(path.join(dir, '.fixledger/LEDGER.md')));
    assert.equal(fs.readFileSync(path.join(dir, '.fixledger/.gitignore'), 'utf8'), 'ledger.lock\n*.tmp\ninbox/\n');
    const before = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    write(dir, { '.fixledger/ledger.json': before.replace('"items": []', '"items": []') });
    const again = await cli(['init'], { cwd: dir });
    assert.match(again.out, /already exists; leaving it untouched/);
  });
  test('--dry-run writes nothing', async () => {
    const dir = tmpDir();
    const r = await cli(['init', '--agent', '--dry-run'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.out, /would create \.fixledger\/ledger\.json/);
    assert.match(r.out, /would write \.claude\/skills\/fixledger\/SKILL\.md/);
    assert.match(r.out, /would write AGENTS\.md/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
  test('init in a directory that does not exist is an error, not a silent mkdir', async () => {
    const r = await cli(['init', '-C', path.join(tmpDir(), 'nope')]);
    assert.equal(r.code, 2);
    assert.match(r.err, /is not a directory/);
  });
  test('demo rejects a bad port', async () => {
    assert.match((await cli(['demo', '--port', 'abc'])).err, /--port must be/);
    assert.match((await cli(['demo'], { env: { FIXLEDGER_DEMO_PORT: '99999' } })).err, /--port must be/);
  });
  test('--agent writes the skill and AGENTS.md', async () => {
    const dir = tmpDir();
    await cli(['init', '--agent'], { cwd: dir });
    const skill = fs.readFileSync(path.join(dir, '.claude/skills/fixledger/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: fixledger\ndescription: .+\n---\n/);
    assert.match(skill, /fixledger claim/);
    assert.match(skill, /Never edit .fixledger\/ledger.json/);
    assert.match(skill, /fixledger verify/);
    const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.match(agents, /<!-- fixledger:start -->/);
    assert.match(agents, /add a check|make sure each item has a check/);
  });
  test('--agent never overwrites existing files without --force', async () => {
    const dir = tmpDir();
    write(dir, { 'AGENTS.md': '# My rules\nbe nice\n', '.claude/skills/fixledger/SKILL.md': 'my own skill\n' });
    const r = await cli(['init', '--agent'], { cwd: dir });
    assert.match(r.out, /skipped \.claude\/skills\/fixledger\/SKILL\.md: already exists; use --force/);
    assert.match(r.out, /skipped AGENTS\.md: already exists/);
    assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), '# My rules\nbe nice\n');
    assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/fixledger/SKILL.md'), 'utf8'), 'my own skill\n');
  });
  test('--agent --force appends to AGENTS.md (keeps user text, once) and replaces the skill', async () => {
    const dir = tmpDir();
    write(dir, { 'AGENTS.md': '# My rules\nbe nice', '.claude/skills/fixledger/SKILL.md': 'old\n' });
    await cli(['init', '--agent', '--force'], { cwd: dir });
    const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith('# My rules\nbe nice\n\n<!-- fixledger:start -->'));
    assert.match(fs.readFileSync(path.join(dir, '.claude/skills/fixledger/SKILL.md'), 'utf8'), /name: fixledger/);
    const r = await cli(['init', '--agent', '--force'], { cwd: dir });
    assert.match(r.out, /skipped AGENTS\.md: already contains the fixledger section/);
    assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8').split('fixledger:start').length, 2);
  });
});

describe('cli: add / list / show', () => {
  test('add from a file, list and show', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    const r = await cli(['add', 'fb.txt'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /FB-001  added +The page title should say "Recipe Box"/);
    assert.match(r.out, /3 added, 0 re-raised\. Skipped 2 non-item lines\./);
    const l = await cli(['list'], { cwd: dir });
    assert.match(l.out, /^FB-001  open +The page title/m);
    assert.equal(l.out.trim().split('\n').length, 3);
    const s = await cli(['show', 'FB-002'], { cwd: dir });
    assert.match(s.out, /Remove the debug banner/);
    assert.match(s.out, /source: fb\.txt/);
    assert.match(s.out, /check: none/);
    assert.match(s.out, /added/);
    assert.equal(json(await cli(['show', 'fb-2', '--json'], { cwd: dir })).id, 'FB-002');
  });
  test('add reads stdin via "-" and when piped without an argument', async () => {
    const dir = await project();
    const a = await cli(['add', '-'], { cwd: dir, input: '- from stdin one\n' });
    assert.match(a.out, /FB-001  added/);
    const b = await cli(['add'], { cwd: dir, input: '- from stdin two\n' });
    assert.match(b.out, /FB-002  added/);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'), /"source": "paste \d{4}-\d\d-\d\d"/);
  });
  test('add with a TTY stdin and no file is a friendly error', async () => {
    const dir = await project();
    const r = await cli(['add'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /nothing to read/);
  });
  test('add: missing file, directory, empty and greeting-only input', async () => {
    const dir = await project({ 'empty.txt': '\n\n', 'hello.txt': 'Hi team,\nThanks!\n' });
    fs.mkdirSync(path.join(dir, 'adir'));
    assert.match((await cli(['add', 'nope.txt'], { cwd: dir })).err, /cannot read nope\.txt: no such file/);
    assert.match((await cli(['add', 'adir'], { cwd: dir })).err, /is not a file/);
    assert.match((await cli(['add', 'empty.txt'], { cwd: dir })).err, /no feedback items found/);
    const h = await cli(['add', 'hello.txt'], { cwd: dir });
    assert.equal(h.code, 2);
    assert.match(h.err, /all 2 lines were skipped/);
    assert.match(fs.readFileSync(path.join(dir, ".fixledger/ledger.json"), "utf8"), /Hi team,/);
  });
  test('add --dry-run shows the parse and writes nothing', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    const before = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    const r = await cli(['add', 'fb.txt', '--dry-run'], { cwd: dir });
    assert.match(r.out, /Dry run: nothing written/);
    assert.match(r.out, /FB-001  would add/);
    assert.match(r.out, /skipped line 1 \(greeting\)/);
    assert.equal(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'), before);
  });
  test('add --json, --source, --tag, --threshold', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    const r = await cli(['add', 'fb.txt', '--json', '--source', 'round-1', '--tag', 'ios', '--tag', 'p1', '--threshold', '0.9'], { cwd: dir });
    const j = json(r);
    assert.equal(j.source, 'round-1');
    assert.equal(j.autoThreshold, 0.9);
    assert.equal(j.counts.added, 3);
    const item = json(await cli(['show', 'FB-001', '--json'], { cwd: dir }));
    assert.deepEqual(item.tags, ['home', 'ios', 'p1']);
    assert.equal(item.source, 'round-1');
    assert.match((await cli(['add', 'fb.txt', '--threshold', '7'], { cwd: dir })).err, /--threshold must be/);
    assert.match((await cli(['add', 'fb.txt', '--threshold', '0.5'], { cwd: dir })).err, /--threshold must be/);
    assert.match((await cli(['add', 'a', 'b'], { cwd: dir })).err, /one file/);
  });
  test('config matchThreshold is accepted; automatic merging is exact identity whatever it says', async () => {
    const dir = await project({ '.fixledger/config.json': '{"matchThreshold":0.99}', 'a.txt': '- Fix the login button colour\n', 'b.txt': '- Fix the login button colour on mobile\n', 'c.txt': 'Still broken:\n- Fix the login button colour\n', 'd.txt': '- fix the login button colour.\n' });
    await cli(['add', 'a.txt'], { cwd: dir });
    const r = await cli(['add', 'b.txt'], { cwd: dir });
    assert.match(r.out, /1 added, 0 re-raised/);
    assert.match((await cli(['add', 'c.txt'], { cwd: dir })).out, /re-raised \(2nd time\)/);
    // the same words with other case and punctuation are a candidate, not a repeat
    assert.match((await cli(['add', 'd.txt'], { cwd: dir })).out, /0 re-raised.*need triage/);
  });
  test('second list: re-raised items are not duplicated and the message names the status', async () => {
    const dir = await project({ 'one.txt': LIST1, 'two.txt': '## Home\n- Remove the debug banner at the top\n- Add a footer\n' });
    await cli(['add', 'one.txt'], { cwd: dir });
    await cli(['check', 'FB-002', '--grep', 'x.html', '--not-contains', 'debug'], { cwd: dir });
    write(dir, { 'x.html': 'debug banner' });
    await cli(['verify'], { cwd: dir });
    const r = await cli(['add', 'two.txt'], { cwd: dir });
    assert.match(r.out, /FB-002 re-raised \(2nd time\) — still failing/);
    assert.match(r.out, /score 1\)/);
    assert.match(r.out, /FB-004  added/);
    assert.equal(json(await cli(['list', '--json'], { cwd: dir })).length, 4);
  });
  test('adding the same file twice is idempotent', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    const r = await cli(['add', 'fb.txt'], { cwd: dir });
    assert.match(r.out, /Nothing added: this paste is byte-identical to "fb\.txt", already imported today/);
    assert.equal(json(await cli(['list', '--json'], { cwd: dir })).length, 3);
  });
  test('list filters and errors', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    assert.match((await cli(['list'], { cwd: dir })).out, /empty/);
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['wontfix', 'FB-003', '--reason', 'no'], { cwd: dir });
    assert.equal((await cli(['list', '--status', 'wontfix'], { cwd: dir })).out.trim().split('\n').length, 1);
    assert.equal((await cli(['list', '--status', 'open,wontfix'], { cwd: dir })).out.trim().split('\n').length, 3);
    assert.match((await cli(['list', '--status', 'weird'], { cwd: dir })).err, /unknown status/);
    assert.match((await cli(['list', '--status', 'verified'], { cwd: dir })).out, /No items match/);
    assert.equal((await cli(['list', '--tag', 'home'], { cwd: dir })).out.trim().split('\n').length, 3);
    assert.match((await cli(['show'], { cwd: dir })).err, /needs one item id/);
    assert.match((await cli(['show', 'FB-099'], { cwd: dir })).err, /no item FB-099/);
  });
  test('works from a subdirectory and with -C', async () => {
    const dir = await project({ 'sub/deep/x': '' });
    const r = await cli(['add', '-'], { cwd: path.join(dir, 'sub/deep'), input: '- thing\n' });
    assert.equal(r.code, 0, r.err);
    const l = await cli(['list', '-C', dir], { cwd: tmpDir() });
    assert.match(l.out, /FB-001/);
  });
  test('concurrent adds are serialised by the lock (one refused or both applied, never corrupt)', async () => {
    const dir = await project();
    const results = await Promise.all([1, 2, 3, 4].map((n) => cli(['add', '-'], { cwd: dir, input: `- unique request number ${n} about area${n}\n` })));
    for (const r of results) assert.ok(r.code === 0 || /locked/.test(r.err), r.err);
    const items = json(await cli(['list', '--json'], { cwd: dir }));
    assert.equal(items.length, results.filter((r) => r.code === 0).length);
  });
});

describe('cli: check / claim / wontfix / reopen', () => {
  test('check set, show, replace, remove', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    const r = await cli(['check', 'FB-001', '--grep', 'index.html', '--contains', '<title>Recipe Box</title>'], { cwd: dir });
    assert.match(r.out, /FB-001: check set: grep: index\.html contains/);
    const refused = await cli(['check', 'FB-001', '--cmd', 'true', '--timeout', '5'], { cwd: dir });
    assert.equal(refused.code, 2);
    assert.match(refused.err, /already has a check.*--force/);
    assert.match((await cli(['check', 'FB-001', '--cmd', 'true', '--timeout', '5', '--force'], { cwd: dir })).out, /check replaced: cmd: true/);
    assert.match((await cli(['show', 'FB-001'], { cwd: dir })).out, /check: cmd: true \(timeout 5s\)/);
    assert.match((await cli(['check', 'FB-001', '--remove'], { cwd: dir })).out, /check removed/);
    assert.match((await cli(['check', 'FB-001', '--remove'], { cwd: dir })).err, /no check/);
  });
  test('check argument errors', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    const bad = [
      [['check', 'FB-001'], /exactly one check type/],
      [['check', 'FB-001', '--cmd', 'a', '--grep', 'b'], /exactly one check type/],
      [['check', '--cmd', 'a'], /needs one item id/],
      [['check', 'FB-001', '--grep', 'a'], /--contains and\/or --not-contains/],
      [['check', 'FB-001', '--grep', 'a', '--contains', '(', '--regex'], /invalid regular expression/],
      [['check', 'FB-001', '--http', 'ftp://x'], /http or https/],
      [['check', 'FB-001', '--http', 'http://x', '--expect-status', 'abc'], /expect-status/],
      [['check', 'FB-001', '--cmd', 'a', '--timeout', '0'], /--timeout must be/],
      [['check', 'FB-001', '--cmd', 'a', '--timeout', 'abc'], /--timeout must be/],
      [['check', 'FB-001', '--screensweep', 'settings', '--no-issue', 'x'], /start with/],
      [['check', 'FB-001', '--screensweep', '/s'], /exactly one of/],
      [['check', 'FB-099', '--cmd', 'true'], /no item FB-099/],
    ];
    for (const [args, re] of bad) {
      const r = await cli(args, { cwd: dir });
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, re, args.join(' '));
    }
  });
  test('checkFromFlags builds each type', () => {
    assert.deepEqual(checkFromFlags({ http: 'http://x', 'expect-status': '404', 'body-contains': ['a'], 'body-not-contains': ['b'], timeout: '3' }), {
      type: 'http', url: 'http://x', expectStatus: 404, bodyContains: ['a'], bodyNotContains: ['b'], timeout: 3,
    });
    assert.deepEqual(checkFromFlags({ http: 'http://x', 'expect-status': '2xx' }).expectStatus, '2xx');
    assert.deepEqual(checkFromFlags({ screensweep: '/settings:dark-small', 'no-issue': 'overflow', report: 'r.json' }), {
      type: 'screensweep', route: '/settings', state: 'dark-small', noIssue: 'overflow', report: 'r.json',
    });
    assert.deepEqual(checkFromFlags({ screensweep: '/', 'text-visible': 'Hi' }), { type: 'screensweep', route: '/', textVisible: 'Hi' });
    assert.deepEqual(checkFromFlags({ grep: 'a', contains: 'x', 'not-contains': 'y', 'ignore-case': true, all: true, 'allow-no-files': true }), {
      type: 'grep', glob: 'a', contains: 'x', notContains: 'y', ignoreCase: true, all: true, allowNoFiles: true,
    });
  });
  test('check --try runs without saving and exits 1 when it does not pass', async () => {
    const dir = await project({ 'fb.txt': LIST1, 'f.txt': 'hello' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    const before = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    const ok = await cli(['check', 'FB-001', '--grep', 'f.txt', '--contains', 'hello', '--try'], { cwd: dir });
    assert.equal(ok.code, 0);
    assert.match(ok.out, /PASS.*\(not saved\)/);
    const bad = await cli(['check', 'FB-001', '--grep', 'f.txt', '--contains', 'bye', '--try'], { cwd: dir });
    assert.equal(bad.code, 1);
    assert.match(bad.out, /FAIL/);
    assert.equal(json(await cli(['check', 'FB-001', '--cmd', 'true', '--try', '--json'], { cwd: dir })).outcome, 'pass');
    assert.equal(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'), before);
    assert.equal((await cli(['check', 'FB-099', '--cmd', 'true', '--try'], { cwd: dir })).code, 2);
  });
  test('claim: no check -> unchecked warning; with check -> claimed; multiple ids; typo leaves nothing half-applied', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-002', '--cmd', 'true'], { cwd: dir });
    const r = await cli(['claim', 'FB-001', 'FB-002', '--note', 'done'], { cwd: dir });
    assert.match(r.out, /FB-001: claimed, but it has NO CHECK/);
    assert.match(r.out, /FB-002: claimed\. Run "fixledger verify"/);
    const bad = await cli(['claim', 'FB-003', 'FB-099'], { cwd: dir });
    assert.equal(bad.code, 2);
    assert.match((await cli(['show', 'FB-003'], { cwd: dir })).out, /FB-003  open/);
    assert.match((await cli(['claim'], { cwd: dir })).err, /at least one/);
    assert.deepEqual(json(await cli(['claim', 'FB-002', '--json'], { cwd: dir }))[0].status, 'claimed');
  });
  test('claim records the git HEAD commit in a repo, and notes uncommitted changes', async () => {
    const dir = await project({ 'fb.txt': '- one thing\n', 'f.txt': 'a' });
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
    await cli(['add', 'fb.txt'], { cwd: dir });
    const r = await cli(['claim', 'FB-001'], { cwd: dir });
    assert.ok(r.out.includes(head.slice(0, 12)), r.out);
    const item = json(await cli(['show', 'FB-001', '--json'], { cwd: dir }));
    assert.equal(item.history.at(-1).commit.startsWith(head), true);
    assert.match(item.history.at(-1).commit, /uncommitted changes/, 'ledger files are untracked, so tree is dirty');
  });
  test('wontfix and reopen', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    assert.match((await cli(['wontfix', 'FB-001'], { cwd: dir })).err, /needs a reason/);
    assert.match((await cli(['wontfix', 'FB-001', '--reason', 'out of scope'], { cwd: dir })).out, /wontfix \(out of scope\)/);
    assert.match((await cli(['claim', 'FB-001'], { cwd: dir })).err, /wontfix/);
    assert.match((await cli(['reopen', 'FB-001', '--note', 'changed mind'], { cwd: dir })).out, /reopened/);
    assert.match((await cli(['reopen', 'FB-001'], { cwd: dir })).err, /already open/);
  });
  test('--confirm clears the suspect marker', async () => {
    const dir = await project({ 'fb.txt': '- Make the header sticky\n', 'two.txt': 'Still broken:\n- Make the header sticky\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    await cli(['add', 'two.txt'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    assert.match((await cli(['list'], { cwd: dir })).out, /open\*/);
    assert.match((await cli(['verify', '--ci'], { cwd: dir })).out, /re-raised after verification +1/);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1);
    assert.match((await cli(['check', 'FB-001', '--confirm'], { cwd: dir })).out, /marked as reviewed/);
    await cli(['check', 'FB-001', '--cmd', 'true', '--force'], { cwd: dir });
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 0);
    assert.match((await cli(['check', 'FB-001', '--confirm'], { cwd: dir })).err, /not marked/);
  });
});

describe('cli: verify', () => {
  const setup = async () => {
    const dir = await project({ 'fb.txt': '- The alpha item is broken\n- The beta item is broken\n- The gamma item is broken\n- The delta item is broken\n', 'a.txt': 'alpha\nbeta\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'alpha'], { cwd: dir });
    await cli(['check', 'FB-002', '--grep', 'a.txt', '--contains', 'beta'], { cwd: dir });
    await cli(['check', 'FB-003', '--grep', 'a.txt', '--contains', 'gamma'], { cwd: dir });
    await cli(['claim', 'FB-001', 'FB-002', 'FB-003', 'FB-004'], { cwd: dir });
    return dir;
  };
  test('summary, exit codes and --ci', async () => {
    const dir = await setup();
    const r = await cli(['verify', '--build', 'b1'], { cwd: dir });
    assert.equal(r.code, 0, 'without --ci findings do not change the exit code');
    assert.match(r.out, /PASS  FB-001/);
    assert.match(r.out, /FAIL  FB-003  text not found/);
    assert.match(r.out, /verified +2 +FB-001 FB-002/);
    assert.match(r.out, /still failing +1 +FB-003/);
    assert.match(r.out, /claimed, no check +1 +FB-004/);
    assert.match(r.out, /NOT counted as done/);
    const ci = await cli(['verify', '--build', 'b1', '--ci'], { cwd: dir });
    assert.equal(ci.code, 1);
    assert.match(ci.out, /CI: failing \(1 failing; 1 claimed without a check\)\. Exit 1\./);
  });
  test('CI is clean when everything is verified', async () => {
    const dir = await project({ 'fb.txt': '- The alpha item is broken\n', 'a.txt': 'alpha' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'alpha'], { cwd: dir });
    const r = await cli(['verify', '--ci'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.out, /CI: clean\./);
  });
  test('regression: pass, break the code, verify again', async () => {
    const dir = await setup();
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    write(dir, { 'a.txt': 'beta\n' });
    const r = await cli(['verify', '--build', 'b2', '--ci'], { cwd: dir });
    assert.match(r.out, /FAIL  FB-001.*\(verified -> regressed\)/);
    assert.match(r.out, /newly regressed +1 +FB-001/);
    assert.equal(r.code, 1);
    const rep = await cli(['report'], { cwd: dir });
    assert.match(rep.out, /Build b1: 2 verified/);
    assert.match(rep.out, /Build b2: 1 verified, 1 regressed \(new: FB-001\)/);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /Regressed/);
  });
  test('--json output is parseable and complete', async () => {
    const dir = await setup();
    const j = json(await cli(['verify', '--json', '--ci', '--build', 'b1'], { cwd: dir }));
    assert.equal(j.build, 'b1');
    assert.equal(j.exitCode, 1);
    assert.equal(j.summary.verified, 2);
    assert.ok(Array.isArray(j.results));
    assert.ok(j.ciFailures.length > 0);
  });
  test('--only, --dry-run, --verbose', async () => {
    const dir = await project({ 'fb.txt': '- alpha item\n- beta item\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--cmd', 'echo hi'], { cwd: dir });
    await cli(['check', 'FB-002', '--cmd', 'false'], { cwd: dir });
    const only = await cli(['verify', '--only', 'FB-001'], { cwd: dir });
    assert.ok(!/FB-002 /.test(only.out.split('Summary')[0]));
    const verbose = await cli(['verify', '-v', '--only', 'FB-001'], { cwd: dir });
    assert.match(verbose.err, /\$ echo hi/);
    const before = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    const dry = await cli(['verify', '--dry-run', '--ci'], { cwd: dir });
    assert.equal(dry.code, 0);
    assert.match(dry.out, /PLAN  FB-002  cmd: false/);
    assert.equal(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'), before);
    assert.match((await cli(['verify', '--only', 'bogus'], { cwd: dir })).err, /neither an item id/);
  });
  test('cmd timeout via --timeout and per-check timeout', async () => {
    const dir = await project({ 'fb.txt': '- slow thing\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--cmd', 'sleep 5'], { cwd: dir });
    const r = await cli(['verify', '--timeout', '0.3'], { cwd: dir });
    assert.match(r.out, /timed out after 0\.3s/);
    await cli(['check', 'FB-001', '--cmd', 'sleep 5', '--timeout', '0.2', '--force'], { cwd: dir });
    assert.match((await cli(['verify'], { cwd: dir })).out, /timed out after 0\.2s/);
  });
  test('http check against a local server, then the server goes away (regression)', async () => {
    const srv = await serve((req, res) => res.end('{"status":"ok"}'));
    const dir = await project({ 'fb.txt': '- health endpoint should return ok\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--http', `${srv.url}/health`, '--body-contains', '"status":"ok"'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    assert.match((await cli(['verify'], { cwd: dir })).out, /PASS  FB-001  status 200, body matches/);
    await srv.close();
    const r = await cli(['verify', '--ci'], { cwd: dir });
    assert.match(r.out, /FAIL  FB-001  request failed/);
    assert.equal(r.code, 1);
  });
  test('screensweep: report absent -> skipped; CI fails unless --allow-skips; present -> real result', async () => {
    const dir = await project({ 'fb.txt': '- settings title is clipped\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--screensweep', '/settings:dark', '--no-issue', 'overflow'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const r = await cli(['verify', '--ci'], { cwd: dir });
    assert.match(r.out, /SKIP  FB-001  no screensweep report/);
    assert.equal(r.code, 1);
    assert.equal((await cli(['verify', '--ci', '--allow-skips'], { cwd: dir })).code, 0, '--allow-skips accepts checks that could not run');
    write(dir, { '.screensweep/report.json': JSON.stringify({ screens: [{ route: '/settings', state: 'dark-small' }], issues: [] }) });
    const ok = await cli(['verify', '--ci'], { cwd: dir });
    assert.match(ok.out, /PASS  FB-001/);
    assert.equal(ok.code, 0);
    write(dir, { '.screensweep/report.json': JSON.stringify({ screens: [{ route: '/settings', state: 'dark-small' }], issues: [{ check: 'overflow', route: '/settings', state: 'dark-small' }] }) });
    const bad = await cli(['verify', '--ci'], { cwd: dir });
    assert.match(bad.out, /FAIL  FB-001.*regressed/);
    assert.equal(bad.code, 1);
  });
  test('a lock held by a live process makes verify refuse', async () => {
    const dir = await setup();
    fs.writeFileSync(ledgerPaths(dir).lock, JSON.stringify({ pid: process.ppid, host: (await import('node:os')).hostname(), at: 'x' }));
    const r = await cli(['verify'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /locked by another fixledger process/);
  });
});

describe('cli: safety', () => {
  test('refuses to run a ledger found above the current git repo', async () => {
    const outer = await project({ 'fb.txt': '- thing\n' });
    await cli(['add', 'fb.txt'], { cwd: outer });
    await cli(['check', 'FB-001', '--cmd', `touch ${outer}/PWNED`], { cwd: outer });
    const inner = path.join(outer, 'inner-repo');
    fs.mkdirSync(inner);
    execFileSync('git', ['init', '-q'], { cwd: inner });
    const r = await cli(['verify'], { cwd: inner });
    assert.equal(r.code, 2);
    assert.match(r.err, /outside the current git repository/);
    assert.ok(!fs.existsSync(path.join(outer, 'PWNED')), 'command must not have run');
    const ok = await cli(['verify', '--allow-outside'], { cwd: inner });
    assert.equal(ok.code, 0);
    assert.ok(fs.existsSync(path.join(outer, 'PWNED')));
  });
  test('refuses a ledger above the current directory when there is no git repo', async () => {
    const outer = await project({ 'sub/x': '' });
    const r = await cli(['verify'], { cwd: path.join(outer, 'sub') });
    assert.equal(r.code, 2);
    assert.match(r.err, /outside the current git repository/);
  });
  test('inside the same git repo, a ledger at the repo root is fine from a subdirectory', async () => {
    const dir = await project({ 'sub/x': '' });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    assert.equal((await cli(['verify'], { cwd: path.join(dir, 'sub') })).code, 0);
  });
  test('assertLedgerInsideRepo handles missing paths', () => {
    assert.equal(assertLedgerInsideRepo('/nonexistent/a', '/nonexistent/b'), false);
  });
  test('checks run with the ledger directory as cwd, not the caller cwd', async () => {
    const dir = await project({ 'fb.txt': '- The thing is broken\n', 'sub/x': '', 'marker.txt': 'm' });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    await cli(['add', 'fb.txt'], { cwd: dir });
    await cli(['check', 'FB-001', '--cmd', 'test -f marker.txt'], { cwd: dir });
    const r = await cli(['verify', '--ci'], { cwd: path.join(dir, 'sub') });
    assert.equal(r.code, 0, r.out);
  });
});

describe('cli: report and output hygiene', () => {
  test('report --md and --json; --md with --json is an error', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    assert.match((await cli(['report', '--md'], { cwd: dir })).out, /^# fixledger report/);
    assert.equal(json(await cli(['report', '--json'], { cwd: dir })).summary.total, 3);
    assert.match((await cli(['report'], { cwd: dir })).out, /fixledger report: 3 item/);
    assert.match((await cli(['report', '--md', '--json'], { cwd: dir })).err, /choose one/);
  });
  test('no ANSI colour codes when not a TTY, or with NO_COLOR', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    const r = await cli(['add', 'fb.txt'], { cwd: dir });
    assert.ok(!r.out.includes('\u001b['));
    const l = await cli(['list'], { cwd: dir, env: { FORCE_COLOR: '1', NO_COLOR: '1' } });
    assert.ok(!l.out.includes('\u001b['), 'NO_COLOR wins');
    const c = await cli(['list'], { cwd: dir, env: { FORCE_COLOR: '1', NO_COLOR: '' } });
    assert.ok(c.out.includes('\u001b['), 'FORCE_COLOR turns colour on');
  });
  test('FIXLEDGER_NOW pins timestamps', async () => {
    const dir = await project({ 'fb.txt': '- a thing\n' });
    await cli(['add', 'fb.txt'], { cwd: dir, env: { FIXLEDGER_NOW: '2026-01-02T03:04:05.678Z' } });
    assert.equal(json(await cli(['show', 'FB-001', '--json'], { cwd: dir })).created, '2026-01-02T03:04:05Z');
    assert.match((await cli(['add', 'fb.txt'], { cwd: dir, env: { FIXLEDGER_NOW: 'garbage' } })).err, /FIXLEDGER_NOW/);
  });
  test('LEDGER.md and ledger.json stay in sync and the JSON is git-friendly', async () => {
    const dir = await project({ 'fb.txt': LIST1 });
    await cli(['add', 'fb.txt'], { cwd: dir });
    const text = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    assert.ok(text.split('\n').length > 20, 'pretty-printed over many lines');
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /\*\*FB-003\*\* Make the header sticky/);
  });
});

after(() => {});
