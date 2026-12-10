// `confirm`, and masking of email addresses in every stored and printed field (REVIEW-13 H6).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { cli, project } from './helpers.js';

const ADDR = 'ana.lee@example.com';
const read = (dir, f) => fs.readFileSync(path.join(dir, '.fixledger', f), 'utf8');
const json = (r) => JSON.parse(r.out);

describe('confirm: a tester said it works', () => {
  test('writes the note to the history and changes no status', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'The pause button does nothing\n' });
    const before = json(await cli(['show', 'FB-001', '--json'], { cwd: dir }));
    const r = await cli(['confirm', 'FB-001', '--note', 'Pip: it works now'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /FB-001: confirmed by the user/);
    const after = json(await cli(['show', 'FB-001', '--json'], { cwd: dir }));
    assert.equal(after.status, before.status);
    assert.equal(after.status, 'open');
    const ev = after.history.at(-1);
    assert.equal(ev.event, 'confirmed');
    assert.equal(ev.note, 'Pip: it works now');
    assert.match((await cli(['show', 'FB-001'], { cwd: dir })).out, /confirmed: Pip: it works now/);
    assert.match(read(dir, 'LEDGER.md'), /confirmed working by the user, status unchanged: Pip: it works now/);
  });
  test('it does not verify a claimed item or touch a verified one', async () => {
    const dir = await project({ 'a.txt': 'ok\n' });
    await cli(['add', '-'], { cwd: dir, input: 'The page says ok\nSecond one\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    await cli(['claim', 'FB-001', 'FB-002'], { cwd: dir });
    await cli(['confirm', 'FB-001', 'FB-002'], { cwd: dir });
    const list = json(await cli(['list', '--json'], { cwd: dir }));
    assert.deepEqual(list.map((i) => i.status), ['claimed', 'unchecked']);
  });
  test('an unknown id is an error and nothing is written', async () => {
    const dir = await project();
    const before = read(dir, 'ledger.json');
    const r = await cli(['confirm', 'FB-009'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.equal(read(dir, 'ledger.json'), before);
    assert.equal((await cli(['confirm'], { cwd: dir })).code, 2);
  });
});

describe('email addresses are masked in every stored field and every printed line', () => {
  test('flags of add, confirm, claim, wontfix, withdraw, verify and the list itself', async () => {
    const dir = await project({ 'a.txt': 'ok\n' });
    const outputs = [];
    const run = async (args, input) => {
      const r = await cli(args, { cwd: dir, input });
      outputs.push(r.out, r.err);
      return r;
    };
    await run(['add', '-', '--source', `from ${ADDR}`, '--tag', ADDR], `- ask ${ADDR} about the invoice\n- second request\n- third request\n- fourth request\n`);
    await run(['confirm', 'FB-001', '--note', `${ADDR} says fine`]);
    await run(['check', 'FB-002', '--grep', 'a.txt', '--contains', 'ok']);
    await run(['claim', 'FB-002', '--note', `by ${ADDR}`]);
    await run(['wontfix', 'FB-003', '--reason', `${ADDR} dropped it`]);
    await run(['withdraw', 'FB-004', '--quote', `${ADDR}: never mind`]);
    await run(['verify', '--build', `build-${ADDR}`]);
    await run(['list']);
    await run(['show', 'FB-001']);
    await run(['report']);
    const all = [read(dir, 'ledger.json'), read(dir, 'LEDGER.md'), ...outputs].join('\n');
    assert.ok(!all.includes(ADDR), 'the address appears somewhere');
    assert.ok(!all.includes('ana.lee@'), 'the local part appears somewhere');
    assert.match(all, /a\*\*\*@example\.com/);
  });
  test('the flags of check define code and are stored as written (documented)', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'a request\n' });
    await cli(['check', 'FB-001', '--cmd', `echo ${ADDR}`], { cwd: dir });
    assert.match(read(dir, 'ledger.json'), /echo ana\.lee@example\.com/);
  });
  test('a table cell is masked too', async () => {
    const dir = await project({ 'f.csv': `Problem\nCannot email ${ADDR}\n` });
    await cli(['add', 'f.csv', '--column', 'Problem'], { cwd: dir });
    assert.ok(!read(dir, 'ledger.json').includes(ADDR));
    assert.ok(!read(dir, 'LEDGER.md').includes(ADDR));
  });
});
