import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe, after } from 'node:test';
import { checkProblem, describeCheck, expandGlob, globToRegExp, redact, runCheck, stateMatches } from '../src/checks.js';
import { serve, tmpDir, write } from './helpers.js';

const run = (check, root, extra = {}) => runCheck(check, { root, ...extra });

describe('cmd check', () => {
  test('exit 0 passes', async () => {
    const r = await run({ type: 'cmd', cmd: 'true' }, tmpDir());
    assert.equal(r.outcome, 'pass');
  });
  test('non-zero exit fails and reports the last output line', async () => {
    const r = await run({ type: 'cmd', cmd: 'echo first; echo "the reason" >&2; exit 3' }, tmpDir());
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /exit 3: the reason/);
  });
  test('L7: secrets in the failing output line are redacted before they can reach the ledger', async () => {
    const r = await run({ type: 'cmd', cmd: 'echo "login failed: API_TOKEN=sk-live-abc123 for user" >&2; exit 1' }, tmpDir());
    assert.equal(r.outcome, 'fail');
    assert.ok(!r.detail.includes('sk-live-abc123'), r.detail);
    assert.match(r.detail, /API_TOKEN=\[redacted\]/);
    assert.equal(redact('Authorization: Bearer abcdefgh12345678'), 'Authorization: [redacted]');
    assert.equal(redact('sent with Bearer abcdefgh12345678 ok'), 'sent with Bearer [redacted] ok');
    assert.equal(redact('password: hunter2'), 'password: [redacted]');
    assert.equal(redact('DB_PASSWORD=hunter2 secret_key="x"'), 'DB_PASSWORD=[redacted] secret_key=[redacted]');
    assert.equal(redact('expected 3 got 4'), 'expected 3 got 4');
  });
  test('runs in the given root', async () => {
    const dir = tmpDir();
    write(dir, { 'marker.txt': 'x' });
    assert.equal((await run({ type: 'cmd', cmd: 'test -f marker.txt' }, dir)).outcome, 'pass');
    assert.equal((await run({ type: 'cmd', cmd: 'test -f nope.txt' }, dir)).outcome, 'fail');
  });
  test('timeout kills the whole process tree and fails', async () => {
    const dir = tmpDir();
    const t = Date.now();
    const r = await run({ type: 'cmd', cmd: `sh -c 'sleep 30 & echo $! > ${dir}/pid; wait'`, timeout: 0.5 }, dir);
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /timed out after 0\.5s/);
    assert.ok(Date.now() - t < 5000);
    await new Promise((res) => setTimeout(res, 200));
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    let alive = true;
    try {
      process.kill(pid, 0);
      // a killed process that nobody has reaped yet is a zombie: gone for our purposes
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') alive = false;
    } catch {
      alive = false;
    }
    assert.equal(alive, false, 'grandchild should be killed');
  });
  test('context timeout is used when the check has none', async () => {
    const r = await run({ type: 'cmd', cmd: 'sleep 5' }, tmpDir(), { timeoutS: 0.3 });
    assert.match(r.detail, /timed out after 0\.3s/);
  });
  test('exposes FIXLEDGER_ROOT and per-item env', async () => {
    const dir = tmpDir();
    const r = await run({ type: 'cmd', cmd: '[ "$FIXLEDGER_ROOT" = "$PWD" ] && [ "$FIXLEDGER_ITEM" = FB-009 ]' }, dir, { env: { FIXLEDGER_ITEM: 'FB-009' } });
    assert.equal(r.outcome, 'pass', r.detail);
  });
  test('verbose log shows the command', async () => {
    const lines = [];
    await run({ type: 'cmd', cmd: 'true' }, tmpDir(), { log: (l) => lines.push(l) });
    assert.deepEqual(lines, ['$ true']);
  });
  test('command not found fails', async () => {
    const r = await run({ type: 'cmd', cmd: 'definitely-not-a-command-xyz' }, tmpDir());
    assert.equal(r.outcome, 'fail');
  });
});

describe('glob', () => {
  const dir = tmpDir();
  write(dir, {
    'a.js': '', 'src/b.js': '', 'src/deep/c.js': '', 'src/deep/d.ts': '', 'node_modules/x/e.js': '', '.git/f.js': '',
    '.hidden/g.js': '', 'README.md': '', 'src/img.bin': 'x\0y',
  });
  const cases = [
    ['*.js', ['a.js']],
    ['src/*.js', ['src/b.js']],
    ['src/**/*.js', ['src/b.js', 'src/deep/c.js']],
    ['**/*.js', ['a.js', 'src/b.js', 'src/deep/c.js']],
    ['src/deep/*.{js,ts}', ['src/deep/c.js', 'src/deep/d.ts']],
    ['src/deep/?.ts', ['src/deep/d.ts']],
    ['src/deep/[cd].*', ['src/deep/c.js', 'src/deep/d.ts']],
    ['README.md', ['README.md']],
    ['./README.md', ['README.md']],
    ['.hidden/*.js', ['.hidden/g.js']],
    ['node_modules/**/*.js', ['node_modules/x/e.js']],
    ['missing/**/*.js', []],
  ];
  for (const [glob, want] of cases) test(`${glob}`, () => assert.deepEqual(expandGlob(dir, glob), want));
  test('does not follow symlinks', () => {
    const d = tmpDir();
    const outside = tmpDir();
    write(outside, { 'secret.txt': 'x' });
    fs.symlinkSync(outside, path.join(d, 'link'));
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(d, 'file-link.txt'));
    assert.deepEqual(expandGlob(d, '**/*.txt'), []);
  });
  test('unbalanced brace throws', () => assert.throws(() => globToRegExp('a/{b,c')));
  test('regex specials in names are literal', () => {
    assert.ok(globToRegExp('a+b(1).txt').test('a+b(1).txt'));
    assert.ok(!globToRegExp('a.txt').test('abtxt'));
  });
});

describe('grep check', () => {
  const dir = tmpDir();
  write(dir, {
    'index.html': '<title>Recipe Box</title>\n<div id="debug-banner">x</div>\n',
    'src/a.js': 'const label = "Save";\n',
    'src/b.js': 'const other = 1;\n',
    'bin.dat': 'Save\0binary',
  });
  const g = (o) => run({ type: 'grep', ...o }, dir);
  test('contains passes when found, fails when not', async () => {
    assert.equal((await g({ glob: 'index.html', contains: '<title>Recipe Box</title>' })).outcome, 'pass');
    const r = await g({ glob: 'index.html', contains: 'Cookbook' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /not found in 1 file/);
  });
  test('contains with several files: any file is enough, --all needs every file', async () => {
    assert.equal((await g({ glob: 'src/*.js', contains: 'Save' })).outcome, 'pass');
    const r = await g({ glob: 'src/*.js', contains: 'Save', all: true });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /src\/b\.js/);
  });
  test('not-contains passes when absent, fails with file:line when present', async () => {
    assert.equal((await g({ glob: 'src/*.js', notContains: 'Cancel' })).outcome, 'pass');
    const r = await g({ glob: 'index.html', notContains: 'debug-banner' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /index\.html:2/);
  });
  test('contains and not-contains together', async () => {
    assert.equal((await g({ glob: 'index.html', contains: 'Recipe', notContains: 'zzz' })).outcome, 'pass');
    assert.equal((await g({ glob: 'index.html', contains: 'Recipe', notContains: 'debug' })).outcome, 'fail');
  });
  test('regex features (with regex: true): anchors per line, classes, ignore-case', async () => {
    assert.equal((await g({ glob: 'index.html', regex: true, contains: '^<div id="debug-banner">' })).outcome, 'pass');
    assert.equal((await g({ glob: 'index.html', regex: true, contains: 'recipe box' })).outcome, 'fail');
    assert.equal((await g({ glob: 'index.html', regex: true, contains: 'recipe box', ignoreCase: true })).outcome, 'pass');
    assert.equal((await g({ glob: 'src/a.js', regex: true, contains: 'label\\s*=\\s*"S\\w+"' })).outcome, 'pass');
  });
  test('M3: contains and not-contains are literal text by default', async () => {
    const d = tmpDir();
    write(d, { 'ui.html': '<p>Price: $0.00</p>\n<button>Save (draft)</button>\n<i>a+b [x] c|d *</i>\n' });
    const gg = (o) => run({ type: 'grep', glob: 'ui.html', ...o }, d);
    for (const text of ['Price: $0.00', 'Save (draft)', 'a+b [x] c|d *', '$', '(draft)']) {
      assert.equal((await gg({ contains: text })).outcome, 'pass', text);
    }
    // metacharacters must not act as a pattern
    assert.equal((await gg({ contains: 'Price: .0.00' })).outcome, 'fail');
    assert.equal((await gg({ contains: 'Sav.*draft' })).outcome, 'fail');
    assert.equal((await gg({ notContains: 'Price: $0.00' })).outcome, 'fail');
    assert.equal((await gg({ notContains: 'Cancel (draft)' })).outcome, 'pass');
    // an unbalanced "(" is fine as text and only an error with regex: true
    assert.equal((await gg({ contains: '(draft' })).outcome, 'pass');
    assert.equal((await gg({ contains: '(draft', regex: true })).outcome, 'fail');
    assert.match((await gg({ contains: '(draft', regex: true })).detail, /invalid check/);
    // ignore-case works for literals
    assert.equal((await gg({ contains: 'save (DRAFT)', ignoreCase: true })).outcome, 'pass');
    assert.equal((await gg({ contains: 'save (DRAFT)' })).outcome, 'fail');
    // and the regex flag still works
    assert.equal((await gg({ contains: 'Sav.*draft', regex: true })).outcome, 'pass');
  });
  test('a glob that matches nothing FAILS by default (typo safety), even for not-contains', async () => {
    const r = await g({ glob: 'nope/**/*.js', notContains: 'x' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /no files match/);
  });
  test('allowNoFiles lets not-contains pass vacuously, but never contains', async () => {
    assert.equal((await g({ glob: 'gone.js', notContains: 'x', allowNoFiles: true })).outcome, 'pass');
    assert.equal((await g({ glob: 'gone.js', contains: 'x', allowNoFiles: true })).outcome, 'fail');
  });
  test('binary files are skipped, and a glob of only binary files fails', async () => {
    const r = await g({ glob: 'bin.dat', contains: 'Save' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /none could be searched/);
  });
  test('large files are skipped', async () => {
    const d = tmpDir();
    fs.writeFileSync(path.join(d, 'big.txt'), 'needle\n'.padEnd(6 * 1024 * 1024, 'x'));
    const r = await run({ type: 'grep', glob: 'big.txt', contains: 'needle' }, d);
    assert.equal(r.outcome, 'fail');
  });
});

describe('http check', async () => {
  const srv = await serve((req, res) => {
    if (req.url === '/ok') return res.end('hello world {"status":"ok"}');
    if (req.url === '/created') {
      res.writeHead(201);
      return res.end('made');
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/ok' });
      return res.end();
    }
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 3000);
    if (req.url === '/big') return res.end('x'.repeat(3 * 1024 * 1024) + 'tail-marker');
    res.writeHead(404);
    return res.end('nope');
  });
  after(() => srv.close());
  const h = (o) => run({ type: 'http', ...o }, tmpDir());
  test('default expects 200', async () => {
    assert.equal((await h({ url: `${srv.url}/ok` })).outcome, 'pass');
    const r = await h({ url: `${srv.url}/missing` });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /status 404, expected 200/);
  });
  test('body-contains and body-not-contains', async () => {
    assert.equal((await h({ url: `${srv.url}/ok`, bodyContains: ['hello', '"status":"ok"'] })).outcome, 'pass');
    assert.match((await h({ url: `${srv.url}/ok`, bodyContains: ['goodbye'] })).detail, /does not contain "goodbye"/);
    assert.equal((await h({ url: `${srv.url}/ok`, bodyNotContains: ['error'] })).outcome, 'pass');
    assert.equal((await h({ url: `${srv.url}/ok`, bodyNotContains: ['hello'] })).outcome, 'fail');
  });
  test('a matching body on the wrong status is still a failure', async () => {
    assert.equal((await h({ url: `${srv.url}/missing`, bodyContains: ['nope'] })).outcome, 'fail');
  });
  test('status 404 can be expected, and 2xx classes work', async () => {
    assert.equal((await h({ url: `${srv.url}/missing`, expectStatus: 404 })).outcome, 'pass');
    assert.equal((await h({ url: `${srv.url}/created`, expectStatus: '2xx' })).outcome, 'pass');
    assert.equal((await h({ url: `${srv.url}/missing`, expectStatus: '2xx' })).outcome, 'fail');
  });
  test('follows redirects', async () => {
    assert.equal((await h({ url: `${srv.url}/redirect`, bodyContains: ['hello'] })).outcome, 'pass');
  });
  test('timeout fails', async () => {
    const r = await h({ url: `${srv.url}/slow`, timeout: 0.3 });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /no response within 0\.3s/);
  });
  test('connection refused fails with a reason', async () => {
    const r = await h({ url: 'http://127.0.0.1:1/' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /request failed/);
  });
  test('body is read only up to a cap', async () => {
    assert.equal((await h({ url: `${srv.url}/big`, bodyContains: ['tail-marker'] })).outcome, 'fail');
  });
});

describe('screensweep check', () => {
  const report = {
    generatedAt: '2026-12-03T10:00:00Z',
    screens: [
      { route: '/settings', state: 'dark-small-default', texts: ['Settings', 'Save changes'] },
      { route: '/settings', state: 'light-small-default', texts: ['Settings'] },
      { route: '/', state: 'light-small-default', texts: ['Home'] },
    ],
    issues: [
      { check: 'overflow', route: '/settings', state: 'dark-small-default', severity: 'high', message: 'Title is clipped' },
      { check: 'contrast', route: '/', state: 'light-small-default', message: 'low contrast' },
    ],
  };
  const dir = tmpDir();
  write(dir, { '.screensweep/report.json': JSON.stringify(report), 'other/r.json': JSON.stringify({ issues: [{ id: 'overflow', route: '/a' }] }), 'bad.json': '{nope' });
  const s = (o) => run({ type: 'screensweep', ...o }, dir);
  test('issue present on route+state fails', async () => {
    const r = await s({ route: '/settings', state: 'dark', noIssue: 'overflow' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /1 "overflow" issue.*Title is clipped/);
  });
  test('same issue id on another state or route does not count (no false positive)', async () => {
    assert.equal((await s({ route: '/settings', state: 'light', noIssue: 'overflow' })).outcome, 'pass');
    assert.equal((await s({ route: '/', noIssue: 'overflow' })).outcome, 'pass');
    assert.equal((await s({ route: '/settings', state: 'dark', noIssue: 'contrast' })).outcome, 'pass');
  });
  test('route without state covers every state', async () => {
    assert.equal((await s({ route: '/settings', noIssue: 'overflow' })).outcome, 'fail');
  });
  test('trailing slash and state token matching', async () => {
    assert.equal((await s({ route: '/settings/', noIssue: 'overflow' })).outcome, 'fail');
    assert.equal(stateMatches('dark-small', 'dark-small-default'), true);
    assert.equal(stateMatches('small-dark', 'dark-small-default'), true);
    assert.equal(stateMatches('large', 'dark-small-default'), false);
    assert.equal(stateMatches('', undefined), true);
    assert.equal(stateMatches('dark', undefined), false);
  });
  test('route not swept is skipped, never a silent pass', async () => {
    const r = await s({ route: '/profile', noIssue: 'overflow' });
    assert.equal(r.outcome, 'skip');
    assert.match(r.detail, /does not cover \/profile/);
  });
  test('text-visible pass/fail', async () => {
    assert.equal((await s({ route: '/settings', state: 'dark', textVisible: 'Save changes' })).outcome, 'pass');
    assert.equal((await s({ route: '/settings', state: 'light', textVisible: 'Save changes' })).outcome, 'fail');
  });
  test('real screensweep report shape: path/screen/state with slashes, no texts', async () => {
    const d = tmpDir();
    write(d, {
      '.screensweep/report.json': JSON.stringify({
        tool: 'screensweep',
        reportVersion: 1,
        screens: [
          { screen: 'Settings', path: '/settings', state: 'dark/small/default-text', screenshot: 'a.png' },
          { screen: 'Settings', path: '/settings', state: 'light/large/large-text', screenshot: 'b.png' },
        ],
        issues: [{ id: 1, check: 'overflow', screen: 'Settings', path: '/settings', state: 'dark/small/default-text', severity: 'high', message: 'clipped', isNew: false }],
      }),
    });
    const r = (o) => run({ type: 'screensweep', ...o }, d);
    assert.equal((await r({ route: '/settings', state: 'dark', noIssue: 'overflow' })).outcome, 'fail');
    assert.equal((await r({ route: '/settings', state: 'light', noIssue: 'overflow' })).outcome, 'pass');
    assert.equal((await r({ route: '/settings', state: 'dark/small', noIssue: 'overflow' })).outcome, 'fail');
    assert.equal((await r({ route: '/settings', noIssue: 'tap-target' })).outcome, 'pass');
    const t = await r({ route: '/settings', textVisible: 'Save' });
    assert.equal(t.outcome, 'skip');
    assert.match(t.detail, /records no page text/);
  });
  test('missing report degrades to skip', async () => {
    const r = await run({ type: 'screensweep', route: '/', noIssue: 'overflow' }, tmpDir());
    assert.equal(r.outcome, 'skip');
    assert.match(r.detail, /no screensweep report/);
  });
  test('invalid JSON degrades to skip', async () => {
    assert.equal((await s({ route: '/', noIssue: 'overflow', report: 'bad.json' })).outcome, 'skip');
  });
  test('report path outside the repo is refused', async () => {
    const r = await s({ route: '/', noIssue: 'x', report: '../../etc/passwd' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /inside the repo/);
  });
  test('M4: a report with no screens never passes --no-issue; a present issue still fails', async () => {
    const r = await s({ route: '/b', noIssue: 'overflow', report: 'other/r.json' });
    assert.equal(r.outcome, 'skip');
    assert.match(r.detail, /lists no screens/);
    assert.equal((await s({ route: '/a', noIssue: 'overflow', report: 'other/r.json' })).outcome, 'fail');
    assert.equal((await s({ route: '/a', textVisible: 'x', report: 'other/r.json' })).outcome, 'skip');
  });
  test('M4: an empty or unrelated JSON report is a skip, not a pass', async () => {
    const d = tmpDir();
    write(d, { '.screensweep/report.json': '{}', 'arr.json': '[]', 'empty.json': '{"screens":[],"issues":[]}' });
    for (const report of ['.screensweep/report.json', 'arr.json', 'empty.json']) {
      const r = await run({ type: 'screensweep', route: '/', noIssue: 'overflow', report }, d);
      assert.equal(r.outcome, 'skip', report);
    }
  });
  test('L7: a misspelt check id fails and lists the valid ids; --allow-unknown-id passes with a warning', async () => {
    const r = await s({ route: '/settings', state: 'light', noIssue: 'overflw' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /unknown screensweep check id "overflw"\. Valid ids: .*overflow/);
    const ok = await s({ route: '/settings', state: 'light', noIssue: 'overflw', allowUnknownId: true });
    assert.equal(ok.outcome, 'pass');
    assert.match(ok.detail, /WARNING: unknown screensweep check id "overflw"/);
    assert.equal((await s({ route: '/settings', state: 'light', noIssue: 'overflow' })).outcome, 'pass');
  });
  test('M4: a state the report did not sweep is a skip', async () => {
    assert.equal((await s({ route: '/settings', state: 'tablet', noIssue: 'overflow' })).outcome, 'skip');
  });
});

describe('check validation and description', () => {
  const bad = [
    [{ type: 'cmd', cmd: '  ' }, /non-empty command/],
    [{ type: 'cmd', cmd: 'x', timeout: -1 }, /timeout/],
    [{ type: 'grep', glob: '/etc/*', contains: 'x' }, /relative/],
    [{ type: 'grep', glob: '../x', contains: 'x' }, /\.\./],
    [{ type: 'grep', glob: 'a' }, /--contains/],
    [{ type: 'grep', glob: 'a', contains: '(', regex: true }, /invalid regular expression/],
    [{ type: 'http', url: 'ftp://x' }, /http or https/],
    [{ type: 'http', url: 'nope' }, /valid URL/],
    [{ type: 'http', url: 'http://x', expectStatus: 'abc' }, /expect-status/],
    [{ type: 'screensweep', route: 'settings', noIssue: 'x' }, /start with/],
    [{ type: 'screensweep', route: '/', noIssue: 'x', textVisible: 'y' }, /exactly one/],
    [{ type: 'wat' }, /unknown check type/],
    [null, /object/],
  ];
  for (const [c, re] of bad) test(`rejects ${JSON.stringify(c)}`, () => assert.match(checkProblem(c) ?? '', re));
  test('runCheck reports an invalid stored check as a failure, not a crash', async () => {
    const r = await run({ type: 'grep', glob: 'a', contains: '(', regex: true }, tmpDir());
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /invalid check/);
  });
  test('describeCheck covers every type', () => {
    assert.equal(describeCheck(undefined), 'none');
    assert.match(describeCheck({ type: 'cmd', cmd: 'npm test' }), /^cmd: npm test/);
    assert.match(describeCheck({ type: 'grep', glob: 'a', regex: true, contains: 'x', notContains: 'y', ignoreCase: true, all: true }), /contains \/x\/i in every file and not-contains \/y\/i/);
    assert.match(describeCheck({ type: 'grep', glob: 'a', contains: 'x y', notContains: 'z' }), /contains "x y" and not-contains "z"/);
    assert.match(describeCheck({ type: 'http', url: 'http://x/', expectStatus: 200, bodyContains: ['a'], bodyNotContains: ['b'] }), /GET http:\/\/x\/ -> status 200, body contains "a", body lacks "b"/);
    assert.match(describeCheck({ type: 'screensweep', route: '/a', state: 'dark', noIssue: 'overflow' }), /\/a:dark -> no "overflow" issue/);
    assert.match(describeCheck({ type: 'screensweep', route: '/a', textVisible: 'Hi' }), /text visible "Hi"/);
    assert.match(describeCheck({ type: 'zzz' }), /unknown check type/);
  });
});
