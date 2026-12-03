// Contender for the lock concurrency test: takes the ledger lock, does a read-modify-write on a
// counter file inside it, and fails loudly if another contender is inside at the same time.
import fs from 'node:fs';
import path from 'node:path';
import { withLock } from '../../src/ledger.js';

const [root] = process.argv.slice(2);
const counter = path.join(root, 'counter.txt');
const inside = path.join(root, 'inside');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await withLock(
    root,
    async () => {
      try {
        fs.writeFileSync(inside, String(process.pid), { flag: 'wx' });
      } catch {
        console.error('OVERLAP: two processes inside the lock');
        process.exitCode = 3;
        return;
      }
      const n = Number(fs.readFileSync(counter, 'utf8'));
      await sleep(3);
      fs.writeFileSync(counter, String(n + 1));
      fs.rmSync(inside);
    },
    () => {},
    { waitMs: 30000 },
  );
} catch (e) {
  console.error(`FAILED: ${e.message}`);
  process.exitCode = 4;
}
