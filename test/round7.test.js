// Regression tests for the round 7 review (REVIEW-7): one block per finding. Each fails on a7a3e2e.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { RULES, SKILL_MD } from '../src/agent.js';
import { compare, identityKey } from '../src/match.js';
import { emptyLedger } from '../src/ledger.js';
import { addItems } from '../src/ops.js';
import { parseList as parseRaw } from '../src/parser.js';
const parseFeedback = parseRaw;
import { decodeInput } from '../src/cli.js';
import { BIN, cli, project } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const T = '2026-12-03T10:00:00Z';

/** A project where each text is an item that is verified (check `true`, claimed, verified). */
async function verified(texts, input) {
  const dir = await project();
  await cli(['add', '-'], { cwd: dir, input: input ?? texts.map((t) => `- ${t}\n`).join('') });
  for (let n = 1; n <= texts.length; n++) {
    const id = `FB-${String(n).padStart(3, '0')}`;
    await cli(['check', id, '--cmd', 'true'], { cwd: dir });
    await cli(['claim', id], { cwd: dir });
  }
  const v = await cli(['verify', '--build', 'b1'], { cwd: dir });
  assert.equal(v.code, 0, v.out + v.err);
  return dir;
}

// ------------------------------------------------------------------------------------------------ H1

describe('H1: automatic merging is byte-identical text only; a different "!" or "?" or case is a labelled candidate', () => {
  const pairs = [
    ['Tapping the ? icon opens nothing', 'Tapping the ! icon opens nothing'],
    ['Overdue jobs need a ! badge', 'Overdue jobs need a ? badge'],
    ['Rename the tab to "To Buy"', 'Rename the tab to "To buy"'],
    ['Button label should be "OK" not "Ok"', 'Button label should be "Ok" not "OK"'],
    ['Show "N/A" when there is no price', 'Show "n/a" when there is no price'],
    ['Title should read "iPhone" not "IPHONE"', 'Title should read "IPHONE" not "iPhone"'],
  ];
  for (const [a, b] of pairs) {
    test(`not merged: ${a} | ${b}`, async () => {
      assert.equal(compare(b, a).auto, false);
      const dir = await verified([a]);
      const r = await cli(['add', '-', '--json'], { cwd: dir, input: `- ${b}\n` });
      const out = json(r);
      assert.equal(out.outcomes[0].action, 'needs-triage', r.out);
      assert.ok(out.outcomes[0].candidates[0].why.length > 0, 'the candidate carries a label');
      const list = await items(dir);
      assert.equal(list[0].status, 'verified');
      assert.equal(list[0].raised, 1);
      assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1, 'CI is not clean while the candidate is unresolved');
    });
  }
  test('identityKey is the line with its list marker and surrounding space removed, nothing else', () => {
    assert.equal(identityKey('  1.  Login is slow '), 'Login is slow');
    assert.equal(identityKey('• Login is slow'), 'Login is slow');
    assert.equal(identityKey('Login is slow.'), 'Login is slow.');
    assert.notEqual(identityKey('login is slow'), identityKey('Login is slow'));
  });
  test('the exact sentence, with a different list marker, under the same heading, still merges', async () => {
    const dir = await verified(['Login button does nothing']);
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '## Still broken\n* Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 're-raised', r.out);
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: plain-line headings are section context; the same sentence under two of them never merges', () => {
  const variants = { plain: ['## iPhone', '## Android'], 'two levels': ['## iPhone', '### Android'] };
  for (const [name, [h1, h2]] of Object.entries(variants)) {
    test(`${name}: "${h1}" / "${h2}"`, () => {
      const doc = emptyLedger();
      const p = parseFeedback(`${h1}\n- Login button does nothing\n- Photos upload sideways\n\n${h2}\n- Login button does nothing\n`);
      const { outcomes } = addItems(doc, p.items, { source: 's', at: T });
      assert.ok(!outcomes.some((o) => o.action === 'merged' || o.action === 're-raised'), JSON.stringify(outcomes.map((o) => o.action)));
      assert.equal(doc.items.filter((i) => i.text === 'Login button does nothing').length, 2);
    });
  }
  test('the same sentence twice under the same plain heading is still merged', () => {
    const doc = emptyLedger();
    const p = parseFeedback('## iPhone\n- Login button does nothing\n- Login button does nothing\n');
    const { outcomes } = addItems(doc, p.items, { source: 's', at: T });
    assert.deepEqual(outcomes.map((o) => o.action).slice(-1), ['merged']);
  });
});

// ------------------------------------------------------------------------------------------------ H3 / H7

describe('H3, H7: split restores the exact prior state, tags are not inherited, and the two items are distinct', () => {
  test('verify, raise, split, verify: the marker stays until a person confirms, then CI is green', async () => {
    const dir = await verified(['Login button does nothing']);
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '## Build 2\n- Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 're-raised', r.out);
    assert.equal((await items(dir))[0].status, 'regressed');
    const show = await cli(['show', 'FB-001'], { cwd: dir });
    const no = /#(\d+) re-raised/.exec(show.out)?.[1];
    assert.ok(no, show.out);
    const s = await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    assert.equal(s.code, 0, s.err + s.out);
    let list = await items(dir);
    assert.equal(list[0].status, 'regressed');
    assert.equal(list[0].raised, 1);
    assert.ok(list[0].reported, 'the report is only cleared by a person');
    await cli(['wontfix', 'FB-002', '--reason', 'a different request, kept out of this test', '--confirm'], { cwd: dir });
    assert.equal((await cli(['verify', '--ci', '--build', 'b2'], { cwd: dir })).code, 1);
    assert.equal((await cli(['check', 'FB-001', '--confirm'], { cwd: dir })).code, 0);
    // FB-002 was split off a marked item, so it is marked too (even closed): CI fails until a person has read it as well
    assert.equal((await cli(['check', 'FB-002', '--confirm'], { cwd: dir })).code, 0);
    await cli(['claim', 'FB-001'], { cwd: dir });
    const v = await cli(['verify', '--ci', '--build', 'b2b'], { cwd: dir });
    assert.equal(v.code, 0, v.out);
    assert.match(v.out, /CI: clean/);
    list = await items(dir);
    assert.equal(list[0].status, 'verified');
  });
  test('split after verify ran on the reported item keeps the marker until a person confirms', async () => {
    const dir = await verified(['Rename the tab to "To Buy"']);
    await cli(['add', '-'], { cwd: dir, input: '## Build 2\n- Rename the tab to "To Buy"\n' });
    const v1 = await cli(['verify', '--build', 'b2'], { cwd: dir });
    assert.match(v1.out, /re-raised after verification/);
    const no = /#(\d+) re-raised/.exec((await cli(['show', 'FB-001'], { cwd: dir })).out)[1];
    await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    await cli(['wontfix', 'FB-002', '--reason', 'kept out of this test', '--confirm'], { cwd: dir });
    assert.equal((await cli(['verify', '--ci', '--build', 'b3'], { cwd: dir })).code, 1);
    await cli(['check', 'FB-001', '--confirm'], { cwd: dir });
    await cli(['check', 'FB-002', '--confirm'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const v = await cli(['verify', '--ci', '--build', 'b4'], { cwd: dir });
    assert.equal(v.code, 0, v.out);
    assert.match(v.out, /CI: clean/);
  });
  test('the split-off item has only the tags it was raised under, and its own wording no longer merges into the original', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## iPhone\n- Login button does nothing\n' });
    await cli(['add', '-', '--reimport'], { cwd: dir, input: '## iPhone\n- Login button does nothing\n' });
    const no = /#(\d+) re-raised/.exec((await cli(['show', 'FB-001'], { cwd: dir })).out)[1];
    await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    const list = await items(dir);
    assert.deepEqual(list[1].tags, ['iphone'], 'raised under the same heading');
    // an Android line merges into neither automatically, an iPhone line into the original only
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '## Android\n- Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 'needs-triage');
    const again = await cli(['add', '-', '--json'], { cwd: dir, input: '## iPhone\n- Login button does nothing\n- Zoom is stuck\n' });
    assert.equal(json(again).outcomes[0].action, 'needs-triage', 'two items with this wording and the same heading: which one?');
  });
  test('a split-off item raised under no heading does not inherit the original heading', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## iPhone\n- Login button does nothing\n' });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.deepEqual(doc.items[0].tags, ['iphone']);
    const l = await cli(['add', '-', '--json'], { cwd: dir, input: '- Login button does nothing\n' });
    assert.equal(json(l).outcomes[0].action, 'needs-triage');
    const link = await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.equal(link.code, 0, link.err);
    const no = /#(\d+) re-raised/.exec((await cli(['show', 'FB-001'], { cwd: dir })).out)[1];
    await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    const list = await items(dir);
    assert.deepEqual(list.at(-1).tags, []);
  });
  test('SKILL.md says what split does, and nothing that is not true', () => {
    assert.match(SKILL_MD, /split/);
    assert.doesNotMatch(SKILL_MD, /restores FB-007/);
    assert.match(SKILL_MD, /--event/);
  });
});

// ------------------------------------------------------------------------------------------------ H4

// ------------------------------------------------------------------------------------------------ H5

describe('H5: pasted text is never part of a printed shell command', () => {
  const nasty = ['$(touch PWNED_SUB)', '`touch PWNED_TICK`', 'a "quoted" \'single\' thing', 'line one\nline two'];
  for (const text of nasty) {
    test(`link prints a command with no user text, and running it executes nothing: ${JSON.stringify(text)}`, async () => {
      const dir = await verified(['Login button does nothing']);
      await cli(['add', '-'], { cwd: dir, input: `- ${text.replace(/\n/g, ' ')} Sign in button is dead on Android\n` });
      const l = await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
      assert.equal(l.code, 0, l.err);
      const line = l.out.split('\n').find((x) => /undo it with: /.test(x));
      assert.ok(line, l.out);
      const cmd = line.replace(/^.*undo it with: /, '');
      assert.match(cmd, /^fixledger split FB-001 --event \d+$/);
      assert.doesNotMatch(l.out, /touch PWNED/);
      const run = execFileSync('sh', ['-c', cmd.replace(/^fixledger/, `node ${JSON.stringify(BIN)}`)], { cwd: dir, encoding: 'utf8' });
      assert.match(run, /created from the wording/);
      assert.equal(fs.existsSync(path.join(dir, 'PWNED_SUB')), false);
      assert.equal(fs.existsSync(path.join(dir, 'PWNED_TICK')), false);
    });
  }
  test('shell syntax in a pasted line is stored as text and is not executed by anything fixledger prints', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- Tapping "$(touch PWNED_ADD)" in `touch PWNED_ADD2` does nothing\n' });
    assert.equal(r.code, 0);
    assert.equal(fs.existsSync(path.join(dir, 'PWNED_ADD')), false);
    assert.equal(fs.existsSync(path.join(dir, 'PWNED_ADD2')), false);
  });
  test('split by wording still works when a person types it, and --event rejects non-numbers', async () => {
    const dir = await verified(['Login button does nothing']);
    await cli(['add', '-'], { cwd: dir, input: '- Sign in button is dead on Android\n' });
    await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    const bad = await cli(['split', 'FB-001', '--event', '$(id)'], { cwd: dir });
    assert.equal(bad.code, 2);
    const ok = await cli(['split', 'FB-001', 'Sign in button is dead on Android'], { cwd: dir });
    assert.equal(ok.code, 0, ok.err);
  });
});

// ------------------------------------------------------------------------------------------------ H6, L6, L7: documents match the code

describe('H6 and the other claims: README, SKILL and help say what the code does', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const changelog = fs.readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  test('no document says that case, punctuation, spacing or emoji are ignored when merging', () => {
    for (const [name, text] of [['README', readme], ['SKILL', SKILL_MD], ['RULES', RULES]]) {
      assert.doesNotMatch(text, /ignoring (?:case|[^.]*emoji)/i, name);
      assert.doesNotMatch(text, /case, (?:spacing|punctuation)[^.]*(?:ignored|folded)/i, name);
    }
  });
  test('README does not claim every column was re-measured with the latest code', () => {
    assert.doesNotMatch(readme, /Every column was re-measured with the round \d code/);
  });
  test('the README matching table has a round 7 column and a blind-set column', () => {
    assert.match(readme, /Round 7/);
    assert.match(readme, /blind/i);
  });
  test('the CHANGELOG has a round 7 entry', () => {
    assert.match(changelog, /round 7/i);
  });
});



// ------------------------------------------------------------------------------------------------ M1

// ------------------------------------------------------------------------------------------------ L items

describe('LOW items', () => {
  test('a heading is not merged away by a repeated paste: the headings are recorded with the import', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## Home\n- Login button does nothing\n' });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.deepEqual(doc.imports[0].headings.map((h) => h.text), ['## Home']);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /Lines that did not become items/);
  });
  test('L5: UTF-16BE without a BOM is decoded, and undecodable characters are reported by add', async () => {
    const be = Buffer.from('- Login button does nothing\n', 'utf16le').swap16();
    assert.equal(decodeInput(be, 'x'), '- Login button does nothing\n');
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: Buffer.from([...Buffer.from('- Price shows '), 0xa3, ...Buffer.from('5 instead of '), 0xa3, ...Buffer.from('6\n')]).toString('latin1') });
    assert.equal(r.code, 0);
    const w = await cli(['add', '-', '--source', 'bytes'], { cwd: dir, input: 'Price shows \uFFFD5 instead of \uFFFD6 on the basket\n' });
    assert.match(w.out, /warning: 2 characters could not be read as UTF-8/);
  });
  test('L1, L2: split --help does not offer --dry-run, and its errors name the right wording', async () => {
    const help = await cli(['split', '--help']);
    assert.doesNotMatch(help.out, /--dry-run/);
    const dir = await verified(['Login button does nothing']);
    const bad = await cli(['split', 'FB-001', 'Login button does nothing'], { cwd: dir });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /was created with, not a later merge/);
    const none = await cli(['split', 'FB-001', 'login button does nothing'], { cwd: dir });
    assert.match(none.err, /no merged wording like "login button does nothing"/);
  });
});
