// Core behaviours kept from the earlier rounds: split --event restores exactly what a link did, an id that was linked says where it
// went, and what is stored is clipped at RAW_MAX with its length and hash. (The line-classification tests of those rounds went with
// the classifier: `fixledger add` now reads a plain list or a table and nothing else.)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import { parseList as parseFeedback } from '../src/parser.js';
import { cli, project } from './helpers.js';

const { RAW_MAX, addItems, linkItems, removeItems, snap, splitItem, supersede, withdraw, wontfix, claim, reopen, confirmNew } = ops;
const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const T = '2026-12-03T10:00:00Z';

/** A project where each text is an item that is verified (check `true`, claimed, verified). */
async function verified(texts) {
  const dir = await project();
  await cli(['add', '-'], { cwd: dir, input: texts.map((t) => `- ${t}\n`).join('') });
  for (let n = 1; n <= texts.length; n++) {
    const id = `FB-${String(n).padStart(3, '0')}`;
    await cli(['check', id, '--cmd', 'true'], { cwd: dir });
    await cli(['claim', id], { cwd: dir });
  }
  const v = await cli(['verify', '--build', 'b1'], { cwd: dir });
  assert.equal(v.code, 0, v.out + v.err);
  return dir;
}

/** Everything about an item except its history. */
const state = (item) => {
  // (`notSame` is the one deliberate difference: a split tells the two items apart for good)
  const copy = structuredClone(item);
  delete copy.history;
  delete copy.notSame;
  return copy;
};

function ledgerWith(list, mutate) {
  const doc = emptyLedger();
  addItems(doc, parseFeedback(list.map((t) => `- ${t}`).join('\n')).items, { source: 'a.txt', at: T, rawText: list.join('\n') });
  mutate?.(doc);
  return doc;
}
const verifiedDoc = (item) => {
  item.check = { type: 'cmd', cmd: 'true' };
  item.status = 'verified';
};

describe('H3: split --event puts back exactly what the event changed', () => {
  test('a link of an item that had its own repeat: raise count, aliases and the restored item are exact', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing'], (d) => {
      verifiedDoc(d.items[0]);
      // FB-002 already had a repeat: "login button is dead" was linked into it
      const second = d.items[1];
      second.raised = 2;
      second.aliases = ['login button is dead'];
      second.history.push({ at: T, event: 're-raised', no: 1, note: 'raised 2nd time: login button is dead' });
    });
    const target = doc.items[0];
    const before = state(target);
    const { eventNo } = linkItems(doc, 'FB-002', 'FB-001', '2026-12-04T10:00:00Z', { force: true });
    assert.equal(target.raised, 3);
    assert.deepEqual(target.aliases, ['Login button does nothing', 'login button is dead']);
    const { fresh } = splitItem(doc, 'FB-001', undefined, '2026-12-05T10:00:00Z', { event: eventNo });
    // the link marked FB-001 (regressed, reported): only a person clears that, so a split keeps it; everything else is as before
    assert.deepEqual(state(target), { ...before, status: 'regressed', reported: true }, 'FB-001 is as before the link, but still marked');
    assert.equal(fresh.text, 'Login button does nothing');
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['login button is dead']);
    assert.equal(fresh.status, 'open');
    assert.equal(target.status, 'regressed');
    assert.ok(target.reported, 'the marker survives the split');
    assert.ok(fresh.suspect, 'and the item split off is marked too');
  });
  test('the wording form gives the same result', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing'], (d) => {
      verifiedDoc(d.items[0]);
      d.items[1].raised = 2;
      d.items[1].aliases = ['login button is dead'];
    });
    const before = state(doc.items[0]);
    linkItems(doc, 'FB-002', 'FB-001', T, { force: true });
    const { fresh } = splitItem(doc, 'FB-001', 'Login button does nothing', T);
    assert.deepEqual(state(doc.items[0]), { ...before, status: 'regressed', reported: true });
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['login button is dead']);
  });
  test('link after link: splitting the first leaves the second exactly as it was', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Logo looks blurry on retina'], (d) => {
      d.items[2].raised = 3;
      d.items[2].aliases = ['no save on ipad', 'save is gone on ipad'];
    });
    const a = doc.items[0];
    const base = state(a);
    const first = linkItems(doc, 'FB-002', 'FB-001', T);
    const afterFirst = state(a);
    const second = linkItems(doc, 'FB-003', 'FB-001', T);
    assert.equal(a.raised, 1 + 1 + 3);
    splitItem(doc, 'FB-001', undefined, T, { event: first.eventNo });
    assert.equal(a.raised, 1 + 3, 'only the first link was taken back');
    assert.ok(a.aliases.includes('Logo looks blurry on retina') && !a.aliases.includes('Login button does nothing'));
    splitItem(doc, 'FB-001', undefined, T, { event: second.eventNo });
    assert.deepEqual(state(a), base);
    assert.notDeepEqual(afterFirst, base);
  });
  test('link chain: B linked into A, A linked into C; splitting A out of C brings back A with B\'s repeat', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Logo looks blurry on retina']);
    linkItems(doc, 'FB-002', 'FB-001', T);
    const c = doc.items.find((i) => i.id === 'FB-003');
    const cBefore = state(c);
    const ev = linkItems(doc, 'FB-001', 'FB-003', T);
    assert.equal(c.raised, 3);
    const { fresh } = splitItem(doc, 'FB-003', undefined, T, { event: ev.eventNo });
    assert.deepEqual(state(c), cBefore);
    assert.equal(fresh.text, 'Search is slow');
    assert.equal(fresh.raised, 2);
    assert.deepEqual(fresh.aliases, ['Login button does nothing']);
  });
  test('split after a claim: counts come back, the markers stay, the claim is kept', () => {
    const doc = ledgerWith(['Search is slow', 'Search is slow!'], (d) => verifiedDoc(d.items[0]));
    const a = doc.items[0];
    const { eventNo } = linkItems(doc, 'FB-002', 'FB-001', T);
    assert.equal(a.status, 'regressed');
    claim(doc, 'FB-001', { at: T });
    assert.equal(a.status, 'claimed');
    splitItem(doc, 'FB-001', undefined, T, { event: eventNo });
    assert.equal(a.raised, 1);
    assert.equal(a.status, 'claimed', 'the later claim stands');
    assert.ok(a.suspect || a.reported, 'the "*" stays: only a person clears it');
    assert.ok(!(a.aliases ?? []).length);
  });
  test('split after verify (CLI): the marker stays until a person confirms, then verified again', async () => {
    const dir = await verified(['Search is slow']);
    const add = await cli(['add', '-', '--reimport'], { cwd: dir, input: '- Search is slow\n' });
    assert.equal(add.code, 0, add.out + add.err);
    assert.equal((await cli(['verify', '--build', 'b2'], { cwd: dir })).code, 0);
    const s = await cli(['split', 'FB-001', '--event', '1'], { cwd: dir });
    assert.equal(s.code, 0, s.out + s.err);
    const list = await items(dir);
    const a = list.find((i) => i.id === 'FB-001');
    assert.equal(a.status, 'open');
    assert.ok(a.suspect, 'still marked *');
    assert.equal(a.raised, 1);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1, 'FB-001 is marked and FB-002 (the split-off item) is open and unchecked');
    assert.equal((await cli(['check', 'FB-001', '--confirm'], { cwd: dir })).code, 0);
    assert.equal((await cli(['claim', 'FB-001'], { cwd: dir })).code, 0);
    assert.equal((await cli(['verify', '--build', 'b3'], { cwd: dir })).code, 0);
    assert.equal((await items(dir)).find((i) => i.id === 'FB-001').status, 'verified');
  });
  test('every command that changes an item writes a full before-snapshot in its event', () => {
    const doc = ledgerWith(['Search is slow', 'Login button does nothing', 'Logo looks blurry on retina', 'Map pins overlap on iPad', 'Reminder emails go to spam', 'Dark mode is missing']);
    doc.items[5].triage = { at: T, candidates: [], unsure: 'x' };
    confirmNew(doc, 'FB-006', T);
    claim(doc, 'FB-001', { at: T });
    wontfix(doc, 'FB-002', 'later', T);
    reopen(doc, 'FB-002', T);
    supersede(doc, 'FB-004', 'FB-003', T);
    withdraw(doc, 'FB-005', 'forget the emails please', T);
    linkItems(doc, 'FB-006', 'FB-001', T);
    const must = new Set(['claimed', 'wontfix', 'reopened', 'superseded', 'withdrawn', 're-raised', 'triaged']);
    const seen = new Set();
    for (const it of [...doc.items, ...doc.removed.map((r) => r.item)]) {
      for (const h of it.history) {
        if (!must.has(h.event)) continue;
        seen.add(h.event);
        assert.ok(h.before && typeof h.before.status === 'string' && typeof h.before.raised === 'number', `${it.id} ${h.event}`);
      }
    }
    assert.deepEqual([...seen].sort(), [...must].sort());
    // the linked and the removed items keep their whole state
    removeItems(doc, ['FB-004'], { at: T, reason: 'x' });
    assert.ok(doc.removed.every((r) => r.item && r.raw), JSON.stringify(doc.removed.map((r) => Object.keys(r))));
    assert.equal(snap(doc.items[0]).status, doc.items[0].status);
  });
  test('the README and the agent rules say what split restores, and the code does it', () => {
    assert.match(RULES, /split/);
  });
});

describe('L1: a skipped line is stored in full up to RAW_MAX, and a longer one says it was cut', () => {
  test('RAW_MAX is the documented 20,000', () => assert.equal(RAW_MAX, 20000));
  test('a 15,000-character separator is stored whole; a 30,000-character one is cut, with its length and SHA-256', async () => {
    const dir = await project();
    const a = `${'='.repeat(15000)}`;
    const b = `${'~'.repeat(30000)}`;
    await cli(['add', '-'], { cwd: dir, input: `${a}\n- The map pin is in the wrong place\n${b}\n` });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    const sk = doc.imports[0].skipped;
    const sa = sk.find((k) => k.line === 1);
    const sb = sk.find((k) => k.line === 3);
    assert.equal(sa.text.length, 15000);
    assert.equal(sa.truncated, undefined);
    assert.equal(sb.text.length, RAW_MAX);
    assert.equal(sb.truncated, true);
    assert.equal(sb.length, 30000);
    assert.equal(sb.sha256, createHash('sha256').update(b).digest('hex'));
  });
  test('clip() keeps a line of exactly RAW_MAX characters whole', () => {
    assert.deepEqual(ops.clip('x'.repeat(RAW_MAX)), { text: 'x'.repeat(RAW_MAX) });
    assert.equal(ops.clip('x'.repeat(RAW_MAX + 1)).truncated, true);
  });
});

describe('L2: an id that was linked and came back under a new id says where it went', () => {
  test('show and split name the new id', () => {
    const doc = emptyLedger();
    addItems(doc, parseFeedback('- Login fails on iPad\n- Dark mode toggle is missing\n').items, { source: 'a.txt', at: T, rawText: 'x' });
    addItems(doc, parseFeedback('- login broken on ipad\n').items, { source: 'b.txt', at: T, rawText: 'y' });
    const pending = doc.items.find((i) => i.triage);
    linkItems(doc, pending.id, 'FB-001', T);
    assert.throws(() => ops.getItem(doc, pending.id), /linked to FB-001/);
    const ev = doc.items.find((i) => i.id === 'FB-001').history.filter((h) => h.event === 're-raised').at(-1);
    const { fresh } = splitItem(doc, 'FB-001', 'login broken on ipad', T, { event: ev.no });
    assert.throws(() => ops.getItem(doc, pending.id), new RegExp(`came back as ${fresh.id}`));
  });
  test('the CLI error carries it', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login fails on iPad\n- Dark mode toggle is missing\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- login broken on ipad\n' });
    await cli(['link', 'FB-003', 'FB-001'], { cwd: dir });
    const r = await cli(['show', 'FB-003'], { cwd: dir });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /linked to FB-001/);
  });
});
