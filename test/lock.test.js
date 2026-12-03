// Lock behaviour: stale takeover without lost writes (M6), wait and retry (L12), signals (L8).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ledgerPaths, lockIsStale, withLock } from '../src/ledger.js';
import { BIN, spawnCli, tmpDir, write } from './helpers.js';

const WORKER = fileURLToPath(new URL('./fixtures/lock-worker.mjs', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A pid that certainly belonged to a process that has exited. */
async function deadPid() {
  const child = spawn(process.execPath, ['-e', '0']);
  const pid = child.pid;
  await new Promise((r) => child.on('close', r));
  return pid;
}

const runWorker = (root) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [WORKER, root]);
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, err }));
  });

describe('lock: stale takeover is race-free (M6)', () => {
  const TRIALS = 200;
  const CONTENDERS = 3;
  test(`${TRIALS} trials x ${CONTENDERS} contenders over a stale lock: no lost writes, no overlap`, { timeout: 280000 }, async () => {
    const root = tmpDir('fl-lock-');
    const { lock, dir } = ledgerPaths(root);
    fs.mkdirSync(dir, { recursive: true });
    const dead = await deadPid();
    let lost = 0;
    const problems = [];
    for (let t = 0; t < TRIALS; t++) {
      fs.writeFileSync(path.join(root, 'counter.txt'), '0');
      fs.writeFileSync(lock, `${JSON.stringify({ pid: dead, host: os.hostname(), at: '2020-01-01T00:00:00Z', token: `stale-${t}` })}\n`);
      const results = await Promise.all(Array.from({ length: CONTENDERS }, () => runWorker(root)));
      const n = Number(fs.readFileSync(path.join(root, 'counter.txt'), 'utf8'));
      if (n !== CONTENDERS) lost += CONTENDERS - n;
      for (const r of results) if (r.code !== 0) problems.push(`trial ${t}: exit ${r.code} ${r.err.trim()}`);
      assert.ok(!fs.existsSync(lock), `trial ${t}: lock file left behind`);
      assert.ok(!fs.existsSync(`${lock}.takeover`), `trial ${t}: takeover file left behind`);
    }
    assert.deepEqual(problems, []);
    assert.equal(lost, 0, `${lost} lost writes`);
  });
});

describe('lock: basics', () => {
  test('lockIsStale: dead pid is stale, live pid is not, other host is never stale', async () => {
    const root = tmpDir('fl-lock-');
    const { lock, dir } = ledgerPaths(root);
    fs.mkdirSync(dir, { recursive: true });
    const put = (o) => fs.writeFileSync(lock, JSON.stringify({ at: '2020-01-01T00:00:00Z', token: 'x', host: os.hostname(), ...o }));
    put({ pid: await deadPid() });
    assert.equal(lockIsStale(lock), true);
    put({ pid: process.pid });
    assert.equal(lockIsStale(lock), false);
    put({ pid: await deadPid(), host: 'some-other-machine' });
    assert.equal(lockIsStale(lock), false);
  });

  test('L12: a second writer waits for the first instead of failing', async () => {
    const root = tmpDir('fl-lock-');
    const order = [];
    const first = withLock(root, async () => {
      order.push('first in');
      await sleep(400);
      order.push('first out');
    });
    await sleep(50);
    await withLock(root, async () => order.push('second in'), () => {}, { waitMs: 5000 });
    await first;
    assert.deepEqual(order, ['first in', 'first out', 'second in']);
  });

  test('L12: gives up with a clear message after the wait', async () => {
    const root = tmpDir('fl-lock-');
    const holder = withLock(root, () => sleep(700));
    await sleep(50);
    const t = Date.now();
    await assert.rejects(withLock(root, async () => {}, () => {}, { waitMs: 200 }), /locked by another fixledger process.*pid \d+/);
    assert.ok(Date.now() - t < 650, 'refused after roughly the wait, not when the holder finished');
    await holder;
  });

  test('release only removes our own lock (token check)', async () => {
    const root = tmpDir('fl-lock-');
    const { lock } = ledgerPaths(root);
    await withLock(root, async () => {
      fs.writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: os.hostname(), at: 'x', token: 'someone-else' })}\n`);
    });
    assert.ok(fs.existsSync(lock), 'a lock that is no longer ours is left alone');
  });

  test('concurrent CLI writers all succeed (agents run commands in parallel)', async () => {
    const dir = tmpDir();
    assert.equal((await spawnCli(['init'], { cwd: dir })).code, 0);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => spawnCli(['add', '-', '--source', `s${n}`], { cwd: dir, input: `- distinct request number ${n} about subsystem${n}\n` })));
    for (const r of results) assert.equal(r.code, 0, r.err);
    const items = JSON.parse((await spawnCli(['list', '--json'], { cwd: dir })).out);
    assert.equal(items.length, 6);
  });
});

describe('lock: signals (L8)', () => {
  for (const [sig, code] of [['SIGHUP', 129], ['SIGTERM', 143], ['SIGINT', 130]]) {
    test(`${sig} during verify releases the lock, kills the check and exits ${code}`, async () => {
      const dir = tmpDir();
      write(dir, { 'fb.txt': '- slow\n' });
      await spawnCli(['init'], { cwd: dir });
      await spawnCli(['add', 'fb.txt'], { cwd: dir });
      await spawnCli(['check', 'FB-001', '--cmd', `sh -c 'sleep 60 & echo $! > pid; wait'`], { cwd: dir });
      const child = spawn(process.execPath, [BIN, 'verify'], { cwd: dir });
      const lock = path.join(dir, '.fixledger/ledger.lock');
      for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'pid')); i++) await sleep(50);
      assert.ok(fs.existsSync(lock));
      child.kill(sig);
      const exit = await new Promise((r) => child.on('close', r));
      assert.equal(exit, code);
      assert.ok(!fs.existsSync(lock));
      const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
      await sleep(200);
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
  }
});
