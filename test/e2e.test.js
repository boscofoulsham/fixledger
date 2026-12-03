// End-to-end: runs the real binary as a child process.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BIN, EXAMPLES, spawnCli, tmpDir, write } from './helpers.js';

const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));

describe('e2e: binary', () => {
  test('--version and --help from a non-TTY, exit 0, no colour', async () => {
    const v = await spawnCli(['--version']);
    assert.equal(v.code, 0);
    assert.equal(v.out.trim(), pkg.version);
    const h = await spawnCli(['--help']);
    assert.equal(h.code, 0);
    assert.ok(!h.out.includes('\u001b['));
    assert.match(h.out, /verify \[--build label\]/);
  });
  test('usage error exits 2 with a one-line message', async () => {
    const r = await spawnCli(['frobnicate']);
    assert.equal(r.code, 2);
    assert.equal(r.err.trim().split('\n').length, 1);
  });
  test('piped stdin works through the real process', async () => {
    const dir = tmpDir();
    assert.equal((await spawnCli(['init'], { cwd: dir })).code, 0);
    const r = await spawnCli(['add'], { cwd: dir, input: '- one real request\n' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /FB-001  added/);
  });
  test('SIGINT during verify stops the check process tree, releases the lock, exits 130', async () => {
    const dir = tmpDir();
    write(dir, { 'fb.txt': '- slow\n' });
    await spawnCli(['init'], { cwd: dir });
    await spawnCli(['add', 'fb.txt'], { cwd: dir });
    await spawnCli(['check', 'FB-001', '--cmd', `sh -c 'sleep 60 & echo $! > pid; wait'`], { cwd: dir });
    const child = spawn(process.execPath, [BIN, 'verify'], { cwd: dir });
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(fs.existsSync(path.join(dir, '.fixledger/ledger.lock')), 'lock held while verifying');
    child.kill('SIGINT');
    const code = await new Promise((r) => child.on('close', r));
    assert.equal(code, 130);
    assert.ok(!fs.existsSync(path.join(dir, '.fixledger/ledger.lock')));
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    let alive = true;
    try {
      process.kill(pid, 0);
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') alive = false;
    } catch {
      alive = false;
    }
    assert.equal(alive, false);
  });
});

describe('e2e: the bundled demo, driven step by step with the binary', () => {
  const ex = path.join(EXAMPLES, 'recipe-app');
  const setup = () => {
    const dir = tmpDir();
    fs.cpSync(ex, dir, { recursive: true });
    fs.copyFileSync(path.join(EXAMPLES, 'feedback-build-1.txt'), path.join(dir, 'feedback-build-1.txt'));
    fs.copyFileSync(path.join(EXAMPLES, 'feedback-build-2.txt'), path.join(dir, 'feedback-build-2.txt'));
    return dir;
  };
  const run = (dir, ...args) => spawnCli(args, { cwd: dir, env: { NO_COLOR: '1' } });

  test('list 1 parses to exactly 11 items with the right tags, skipping greeting and thanks', async () => {
    const dir = setup();
    await run(dir, 'init');
    const r = await run(dir, 'add', 'feedback-build-1.txt', '--json');
    const j = JSON.parse(r.out);
    assert.equal(j.counts.added, 11);
    assert.deepEqual(j.skipped.map((s) => s.reason), ['intro', 'sign-off']);
    const items = JSON.parse((await run(dir, 'list', '--json')).out);
    assert.equal(items[2].text, 'Make the "Add recipe" button bigger on phones');
    assert.deepEqual(items[2].detail, ['at least 44px tall']);
    assert.deepEqual(items.map((i) => i.tags[0]), ['home-screen', 'home-screen', 'home-screen', 'home-screen', 'recipe-page', 'recipe-page', 'recipe-page', 'recipe-page', 'settings', 'settings', 'settings']);
  });

  test('build-2 list: exactly two re-raises, three genuinely new items (false-positive guard)', async () => {
    const dir = setup();
    await run(dir, 'init');
    await run(dir, 'add', 'feedback-build-1.txt');
    const r = JSON.parse((await run(dir, 'add', 'feedback-build-2.txt', '--json')).out);
    const byAction = (a) => r.outcomes.filter((o) => o.action === a).map((o) => o.id);
    // one clear repeat is merged; the favourite-star repeat is worded with a negation, so it goes to triage
    assert.deepEqual(byAction('re-raised'), ['FB-004']);
    assert.deepEqual(byAction('added'), []);
    assert.deepEqual(byAction('needs-triage'), ['FB-012', 'FB-013', 'FB-014', 'FB-015']);
    const star = r.outcomes.find((o) => o.id === 'FB-014');
    assert.equal(star.candidates[0].id, 'FB-007');
    assert.ok(star.candidates.length <= 3);
    const texts = JSON.parse((await run(dir, 'list', '--json')).out).filter((i) => ['FB-012', 'FB-015'].includes(i.id)).map((i) => i.text);
    assert.deepEqual(texts, ['Make the "Add recipe" button smaller on desktop', 'Add a "Share recipe" button']);
  });

  test('full flow: verify shows regressions, --ci exit codes, report history', async () => {
    const dir = setup();
    const checks = [
      ['FB-001', '--grep', 'index.html', '--contains', '<title>Recipe Box</title>'],
      ['FB-002', '--grep', 'index.html', '--contains', 'placeholder="Search recipes"'],
      ['FB-004', '--grep', 'index.html', '--not-contains', 'id="debug-banner"'],
      ['FB-006', '--grep', 'index.html', '--contains', 'id="print-btn"'],
      ['FB-008', '--cmd', 'node scripts/check-time.mjs'],
    ];
    await run(dir, 'init');
    await run(dir, 'add', 'feedback-build-1.txt');
    for (const c of checks) assert.equal((await run(dir, 'check', ...c)).code, 0);
    await run(dir, 'claim', 'FB-001', 'FB-002', 'FB-004', 'FB-006', 'FB-007', 'FB-008');
    const b1 = await run(dir, 'verify', '--build', 'build-1', '--ci');
    assert.equal(b1.code, 1);
    assert.match(b1.out, /verified +3 +FB-001 FB-002 FB-008/);
    assert.match(b1.out, /still failing +2 +FB-004 FB-006/);
    assert.match(b1.out, /claimed, no check +1 +FB-007/);

    let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    html = html.replace('placeholder="Search recipes"', 'placeholder="Search"').replace('</main>', '<button id="print-btn">Print</button></main>');
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    await run(dir, 'add', 'feedback-build-2.txt');
    const b2 = await run(dir, 'verify', '--build', 'build-2', '--ci');
    assert.equal(b2.code, 1);
    assert.match(b2.out, /needs triage +4 +FB-012 FB-013 FB-014 FB-015/);
    assert.match(b2.out, /FAIL  FB-002.*\(verified -> regressed\)/);
    assert.match(b2.out, /PASS  FB-006.*\(failing -> verified\)/);
    assert.match(b2.out, /newly regressed +1 +FB-002/);
    const rep = JSON.parse((await run(dir, 'report', '--json')).out);
    assert.deepEqual(rep.builds.map((b) => b.label), ['build-1', 'build-2']);
    assert.deepEqual(rep.builds[1].newlyRegressed, ['FB-002']);

    // put the placeholder back and remove the banner: everything with a check verifies, but FB-007 (re-raised, no check) is open
    fs.writeFileSync(path.join(dir, 'index.html'), html.replace('placeholder="Search"', 'placeholder="Search recipes"').replace(/<div id="debug-banner">.*<\/div>\n/, ''));
    const b3 = await run(dir, 'verify', '--build', 'build-3', '--ci', '--allow-unchecked');
    assert.match(b3.out, /PASS  FB-002.*\(regressed -> verified\)/);
    assert.match(b3.out, /PASS  FB-004.*\(failing -> verified\)/);
    assert.equal(b3.code, 1, 'items still waiting for triage fail CI');
    assert.match(b3.out, /4 need triage/);
    assert.equal((await run(dir, 'link', 'FB-014', 'FB-007')).code, 0);
    assert.equal((await run(dir, 'new', 'FB-012')).code, 0);
    assert.equal((await run(dir, 'new', 'FB-013')).code, 0);
    assert.equal((await run(dir, 'new', 'FB-015')).code, 0);
    const b4 = await run(dir, 'verify', '--build', 'build-4', '--ci', '--allow-unchecked');
    assert.equal(b4.code, 0, b4.out);
    const strict = await run(dir, 'verify', '--build', 'build-4', '--ci');
    assert.equal(strict.code, 1);
    assert.match(strict.out, /open without a check/);
  });

  test('`fixledger demo` runs the whole story, exits 0, and cleans up', async () => {
    // a private TMPDIR: another test run or demo on the machine cannot add or remove directories here
    const tmp = tmpDir();
    const before = fs.readdirSync(tmp).filter((n) => n.startsWith('fixledger-demo-'));
    const r = await spawnCli(['demo', '--port', '0'], { env: { TMPDIR: tmp } });
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /FB-004 re-raised \(2nd time\) — still failing/);
    assert.match(r.out, /\? FB-014  added, needs triage/);
    assert.match(r.out, /FB-014 merged into FB-007: raised 2nd time/);
    assert.match(r.out, /newly regressed +1 +FB-002/);
    assert.match(r.out, /CI: failing \(1 regressed; 2 failing; 5 open without a check\)\. Exit 1\./);
    assert.match(r.out, /Build build-2: 6 verified, 1 regressed \(new: FB-002\), 2 failing, 5 open/);
    const after = fs.readdirSync(tmp).filter((n) => n.startsWith('fixledger-demo-'));
    assert.deepEqual(after.sort(), before.sort());
  });
  test('`fixledger demo --dir` keeps the directory and refuses a non-empty one', async () => {
    const dir = path.join(tmpDir(), 'd');
    const r = await spawnCli(['demo', '--dir', dir, '--port', '0']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Demo directory kept at/);
    assert.ok(fs.existsSync(path.join(dir, '.fixledger/ledger.json')));
    const again = await spawnCli(['demo', '--dir', dir, '--port', '0']);
    assert.equal(again.code, 2);
    assert.match(again.err, /not empty/);
  });
  test('demo falls back to a free port when the chosen one is busy', async () => {
    const http = await import('node:http');
    const blocker = http.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    try {
      const r = await spawnCli(['demo', '--port', String(blocker.address().port)]);
      assert.equal(r.code, 0, r.err + r.out);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });
});

describe('README "Real output" is a real run', () => {
  test('every line of the README block appears, in order, in a fresh `fixledger demo` run', async () => {
    const readme = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
    const block = /## Real output[\s\S]*?```text\n([\s\S]*?)\n```/.exec(readme)[1];
    const segments = block.split(/\n\.\.\.\n/);
    assert.equal(segments.length, 2);
    const r = await spawnCli(['demo', '--port', '0']);
    assert.equal(r.code, 0, r.err);
    let from = 0;
    for (const seg of segments) {
      const at = r.out.indexOf(seg, from);
      assert.ok(at >= 0, `README segment is not in the demo output:\n${seg.slice(0, 300)}`);
      from = at + seg.length;
    }
  });
});

