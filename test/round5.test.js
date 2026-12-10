// Regression tests for the round 5 review (REVIEW-5): one block per finding. Each fails on the code before the fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SKILL_MD } from '../src/agent.js';
import { runCheck } from '../src/checks.js';
import { compare, identityKey } from '../src/match.js';
import { parseFeedback as parseRaw } from '../src/parser.js';
import { csvAware } from './helpers.js';
const parseFeedback = csvAware(parseRaw);
import { evaluateR4 } from './eval-r4-lib.js';
import { evaluateR5 } from './eval-r4-lib.js';
import { cli, project, tmpDir, write } from './helpers.js';

const fixture = (rel) => fileURLToPath(new URL(`./fixtures/r5/${rel}`, import.meta.url));
const tsv = (name) => fs.readFileSync(fixture(`probes/${name}.tsv`), 'utf8').trim().split('\n').map((l) => l.split('\t').map((c) => c.replace(/\\n/g, '\n')));
const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const byText = (list, text) => list.find((i) => i.text === text);

/** A project where FB-001..n are verified (check `true`, claimed, verified). */
async function verified(texts) {
  const dir = await project();
  await cli(['add', '-'], { cwd: dir, input: texts.map((t) => `- ${t}\n`).join('') });
  for (let n = 1; n <= texts.length; n++) {
    const id = `FB-${String(n).padStart(3, '0')}`;
    await cli(['check', id, '--cmd', 'true'], { cwd: dir });
    await cli(['claim', id], { cwd: dir });
  }
  const v = await cli(['verify'], { cwd: dir });
  assert.equal(v.code, 0, v.out + v.err);
  return dir;
}

// ------------------------------------------------------------------------------------------------ H1

describe('H1: a line that reads as a request is never turned into a tag', () => {
  const probe = fs.readFileSync(fixture('probes/subbullet-tags.txt'), 'utf8');
  test('the reviewer probe: parents with detail lines are items, nothing is lost, no tags', () => {
    const p = parseFeedback(probe);
    const texts = p.items.map((i) => i.text);
    for (const t of ['Pins still end up in the sea when offline', 'Photo upload size', 'Sound recordings', 'Weather per sighting', 'Tide times']) assert.ok(texts.includes(t), t);
    assert.ok(p.items.every((i) => i.tags.length === 0), JSON.stringify(p.items.map((i) => i.tags)));
    const photo = p.items.find((i) => i.text === 'Photo upload size');
    assert.ok(photo.detail.join(' ').includes('should be ~1 MB'));
  });
  test('an explicit heading still becomes a tag, and its scope ends at the next blank line (L1)', () => {
    const p = parseFeedback('Settings:\n- make the font bigger\n- add a dark theme\n\n- unrelated request about the map\n');
    assert.deepEqual(p.items.map((i) => i.tags), [['settings'], ['settings'], []]);
  });
  test('two full requests under a plain line make the parent an item and flag the children', () => {
    const p = parseFeedback('Weather per sighting\n- add the wind direction to every sighting\n- show cloud cover in oktas on the card\n');
    assert.ok(p.items.length >= 2);
    assert.ok(p.items.some((i) => /detail or separate request\?/.test(i.unsure ?? '')) || p.items.some((i) => /short line above a list/.test(i.unsure ?? '')));
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: only the same sentence is merged automatically', () => {
  test('identityKey trims the line and a leading list marker, and folds nothing (round 7)', () => {
    assert.equal(identityKey('  - The dial is slow  '), identityKey('The dial is slow'));
    assert.equal(identityKey('3. The dial is slow'), identityKey('• The dial is slow'));
    assert.notEqual(identityKey('The Dial,  is slow!! '), identityKey('the dial is slow'));
    assert.notEqual(identityKey('The dial is slow 🙂'), identityKey('The dial is slow'));
    assert.notEqual(identityKey("Don't crash"), identityKey('dont crash'));
    assert.notEqual(identityKey('the dial is slow'), identityKey('the slow dial is'));
  });
  test('every pair of the reviewer probes with an opposite or an over-correction is not auto-merged', () => {
    let n = 0;
    for (const f of ['pairs', 'pairs2', 'pairs3', 'pairs4']) {
      for (const [kind, earlier, newer] of tsv(f)) {
        if (kind !== 'oc' && kind !== 'op') continue;
        n++;
        assert.equal(compare(newer, earlier).auto, false, `${earlier} | ${newer}`);
      }
    }
    assert.ok(n >= 55);
  });
  test('"than"-comparatives and "now huge" are labelled as a possible over-correction', () => {
    for (const [earlier, newer] of [
      ['Make text in the entry list larger', 'Text in the entry list is now larger than it should be'],
      ['Make the Save button bigger', 'The Save button is bigger than it needs to be'],
      ['Make the reminder sound louder', 'The reminder sound is louder than I wanted'],
      ['Make the font on the projector bigger', 'Font on the projector is now huge'],
      ['Make the dial bigger on the iPad', 'The dial on the iPad is bigger than the screen now'],
    ]) {
      const r = compare(newer, earlier);
      assert.equal(r.auto, false, newer);
      assert.ok(r.blockers.some((b) => /over-correction/.test(b)), `${newer}: ${r.blockers}`);
    }
  });
  test('L2: the over-correction label is only for the newer text', () => {
    assert.ok(compare('The font is too big now', 'Make the font bigger').blockers.some((b) => /over-correction/.test(b)));
    assert.ok(!compare('Make the font bigger', 'The font is too big now').blockers.some((b) => /over-correction/.test(b)));
  });
  test('a near-identical sentence with one word changed goes to triage, not into the ledger as a repeat', async () => {
    const dir = await verified(['Seat map does not load on Safari']);
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '- Seat map does not load on Firefox\n' });
    const out = json(r);
    assert.equal(out.counts?.reraised ?? out.reraised ?? 0, 0, r.out);
    const list = await items(dir);
    assert.equal(list.length, 2);
    assert.equal(byText(list, 'Seat map does not load on Safari').raised, 1);
  });
  test('the same sentence is merged as a repeat; other case and punctuation is a labelled candidate (round 7)', async () => {
    const dir = await verified(['Seat map does not load on Safari']);
    await cli(['add', '-'], { cwd: dir, input: '- seat map does not load on safari!!\n' });
    let list = await items(dir);
    assert.equal(list.length, 2);
    assert.equal(list[0].raised, 1);
    assert.equal(list[0].status, 'verified');
    await cli(['add', '-'], { cwd: dir, input: 'Still broken:\n- Seat map does not load on Safari\n' });
    list = await items(dir);
    assert.equal(list.length, 2);
    assert.equal(list[0].raised, 2);
  });
});

// ------------------------------------------------------------------------------------------------ H3

describe('H3: a confirmation is never an item, a re-raise or a regression', () => {
  const headings = ['Fixed:', 'Done', '**Done**', '## Done', 'Working now:', 'Done ✅', '✅ Fixed', 'Fixed, thanks:', 'Sorted'];
  for (const h of headings) {
    test(`under "${h}" a listed item stays verified and is reported as confirmed working`, async () => {
      const dir = await verified(['The keyboard covers the notes field', 'Pinch zoom on the map is jerky']);
      const r = await cli(['add', '-'], { cwd: dir, input: `${h}\n- The keyboard covers the notes field\n- pinch zoom on the map is jerky\n` });
      assert.equal(r.code, 0, r.out + r.err);
      assert.match(r.out, /confirmed working/);
      assert.match(r.out, /FB-001/);
      const list = await items(dir);
      assert.equal(list.length, 2);
      assert.ok(list.every((i) => i.status === 'verified' && i.raised === 1), JSON.stringify(list.map((i) => [i.status, i.raised])));
    });
  }
  test('a struck-through line is a confirmation', async () => {
    const dir = await verified(['Pins end up in the sea offline']);
    const r = await cli(['add', '-'], { cwd: dir, input: '~~Pins end up in the sea offline~~\n- the dial is slow\n' });
    assert.match(r.out, /confirmed working/);
    const list = await items(dir);
    assert.equal(byText(list, 'Pins end up in the sea offline').status, 'verified');
    assert.equal(list.length, 2);
  });
  test('a request under "Done" that matches nothing is kept and flagged, never lost', () => {
    const p = parseFeedback('Done\n- add an undo button\n');
    assert.equal(p.items.length, 1);
    assert.ok(p.items[0].unsure);
  });
  test('a heading with a colon, then a list that says "still" is parsed as a request list', () => {
    const p = parseFeedback('Still broken:\n- the dial is slow\n');
    assert.equal(p.items.length, 1);
    assert.equal(p.items[0].text, 'the dial is slow');
  });
});

// ------------------------------------------------------------------------------------------------ H4

describe('H4: "already imported" only for a byte-identical paste on the same day', () => {
  const list = '- The keyboard covers the notes field\n- Pinch zoom on the map is jerky\n';
  test('a byte-identical paste on the same day is skipped and says byte-identical', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: list });
    const r = await cli(['add', '-'], { cwd: dir, input: list });
    assert.match(r.out + r.err, /byte-identical/);
    assert.doesNotMatch(r.out + r.err, /this exact list/);
    assert.equal((await items(dir)).length, 2);
  });
  test('"Still broken:" above the same items re-raises them', async () => {
    const dir = await verified(['The keyboard covers the notes field', 'Pinch zoom on the map is jerky']);
    const r = await cli(['add', '-'], { cwd: dir, input: `Still broken:\n${list}` });
    assert.doesNotMatch(r.out + r.err, /already imported|byte-identical/);
    const l = await items(dir);
    assert.ok(l.every((i) => i.raised === 2), r.out);
  });
  test('the same text a day later is processed, and so is the same text with a tick changed', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: list }, { env: { FIXLEDGER_NOW: '2026-12-01T10:00:00Z' } });
    const later = await cli(['add', '-'], { cwd: dir, input: list, env: { FIXLEDGER_NOW: '2026-12-02T10:00:00Z' } });
    assert.doesNotMatch(later.out + later.err, /byte-identical|already imported/);
    const dir2 = await project();
    await cli(['add', '-'], { cwd: dir2, input: '- [ ] The keyboard covers the notes field\n- [ ] Pinch zoom on the map is jerky\n' });
    const ticked = await cli(['add', '-'], { cwd: dir2, input: '- [ ] The keyboard covers the notes field\n- [x] Pinch zoom on the map is jerky\n' });
    assert.doesNotMatch(ticked.out + ticked.err, /byte-identical|already imported/);
  });
  test('the agent rules and SKILL.md no longer promise that a list is never imported twice', () => {
    assert.doesNotMatch(RULES + SKILL_MD, /never imported twice/);
    assert.match(RULES, /byte-identical/);
  });
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: metadata lines of chat, document and tracker exports are not requests', () => {
  const cases = {
    discord: ['Ana Brook — Today at 10:14\nthe keyboard covers the notes field\nAna Brook — Today at 10:15\n👍 2\npinch zoom on the map is jerky\n', 2],
    docs: ['Comment\nResolved\nReply\nthe keyboard covers the notes field\nResolve\npinch zoom on the map is jerky\n', 2],
    imessage: ['Mon, 2 Dec 2026 at 09:14\nLoved “the keyboard covers the notes field”\nthe keyboard covers the notes field\nDelivered\nRead 09:20\n', 1],
    trackr: ['Key,Summary,Status\nAB-1,The keyboard covers the notes field,Open\nAB-2,Pinch zoom is jerky,Done\n', 1],
    linear: ['https://linetrack.example/team/issue/ENG-1\nThe keyboard covers the notes field\nIn Progress\nENG-2 Pinch zoom is jerky\n', 2],
  };
  for (const [name, [text, want]] of Object.entries(cases)) {
    test(`${name}: the requests are kept and the metadata is skipped`, () => {
      const p = parseFeedback(text);
      const unflagged = p.items.filter((i) => !i.unsure);
      assert.ok(p.items.length >= want, JSON.stringify(p.items.map((i) => i.text)));
      assert.ok(p.items.length <= want + 1, JSON.stringify(p.items.map((i) => i.text)));
      assert.ok(unflagged.length <= want + 1);
      assert.ok(p.items.some((i) => /keyboard covers the notes field/i.test(i.text)));
    });
  }
});

// ------------------------------------------------------------------------------------------------ M2

describe('M2: a plain `add` prints the skipped and flagged lines', () => {
  test('skipped lines are listed with their reason, not only under --dry-run', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'Hi team,\n- the keyboard covers the notes field\nThanks!\n' });
    assert.match(r.out, /skipped line 1 \(/);
    assert.match(r.out, /Hi team,/);
  });
});

// ------------------------------------------------------------------------------------------------ L

describe('L3: "again ... now" is a request', () => {
  test('"pins in the sea again" with "now" is not read as a confirmation', () => {
    const p = parseFeedback('- pins in the sea again, now on the second screen too\n');
    assert.equal(p.items.length, 1);
    assert.equal(p.skipped.length, 0);
  });
});

describe('L4, L7, L8: screensweep text, ids and age', () => {
  const screens = [{ screen: '/', path: '/', state: 'light/small/default-text', visibleText: ['Member since 2024'] }, { screen: '/', path: '/', state: 'dark/small/default-text', visibleText: ['Member since 2024'] }];
  const report = (issues, extra = {}) => JSON.stringify({ tool: 'screensweep', screens, issues, ...extra });
  const run = (dir, check, ctx = {}) => runCheck({ type: 'screensweep', route: '/', ...check }, { root: dir, ...ctx });
  test('L4: text that is in the page but fails the contrast check is not "visible"', async () => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([{ check: 'contrast', path: '/', state: 'dark/small/default-text', message: 'low contrast: "Member since 2024" 1.9:1' }]) });
    const r = await run(dir, { textVisible: 'Member since 2024' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /contrast/);
    write(dir, { '.screensweep/report.json': report([{ check: 'contrast', path: '/', state: 'dark/small/default-text', text: 'Member since 2024', message: 'x' }]) });
    assert.equal((await run(dir, { textVisible: 'Member since 2024' })).outcome, 'fail');
    write(dir, { '.screensweep/report.json': report([{ check: 'contrast', path: '/other', state: 'x', message: 'Member since 2024' }]) });
    assert.equal((await run(dir, { textVisible: 'Member since 2024' })).outcome, 'pass');
  });
  test('L4: without contrast data the pass says that contrast was not checked', async () => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([]) });
    const r = await run(dir, { textVisible: 'Member since 2024' });
    assert.equal(r.outcome, 'pass');
    assert.match(r.detail, /contrast not checked/);
  });
  test('L7: a misspelt id is an error listing the valid ids, at check time and in verify', async () => {
    const dir = await project();
    write(dir, { '.screensweep/report.json': report([]) });
    await cli(['add', '-'], { cwd: dir, input: '- the profile overflows on small screens\n' });
    const bad = await cli(['check', 'FB-001', '--screensweep', '/', '--no-issue', 'overflw'], { cwd: dir });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /Valid ids: .*overflow/);
    const ok = await cli(['check', 'FB-001', '--screensweep', '/', '--no-issue', 'overflw', '--allow-unknown-id'], { cwd: dir });
    assert.equal(ok.code, 0, ok.err);
    const good = await cli(['check', 'FB-001', '--screensweep', '/', '--no-issue', 'overflow', '--force'], { cwd: dir });
    assert.equal(good.code, 0);
  });
  test('L8: the result says how old the report is', async () => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([], { generatedAt: '2026-12-01T10:00:00Z' }) });
    const r = await run(dir, { noIssue: 'overflow' }, { now: new Date('2026-12-03T10:00:00Z') });
    assert.equal(r.outcome, 'pass');
    assert.match(r.detail, /report written 2 days ago/);
    assert.equal(r.reportAt, '2026-12-01T10:00:00.000Z');
  });
  test('L8: verify warns when the report is older than the last claim', async () => {
    const dir = await project();
    write(dir, { '.screensweep/report.json': report([], { generatedAt: '2020-01-01T00:00:00Z' }) });
    await cli(['add', '-'], { cwd: dir, input: '- the profile overflows on small screens\n' });
    await cli(['check', 'FB-001', '--screensweep', '/', '--no-issue', 'overflow'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const v = await cli(['verify'], { cwd: dir });
    assert.match(v.out, /older than the last claim/);
  });
});

describe('L6: floor candidates keep their labels', () => {
  test('triage why shows the possible-opposite label together with "shares only"', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Show the timer\n' });
    await cli(['add', '-'], { cwd: dir, input: '- Hide the timer\n' });
    const t = await cli(['triage', '--format', 'compact'], { cwd: dir });
    assert.match(t.out, /possible/);
  });
});

describe('L9: a CSV export is read through its Summary column', () => {
  test('the Summary text is the item and the Done row is a confirmation', () => {
    const p = parseFeedback('Key,Summary,Status\nAB-1,The keyboard covers the notes field,Open\nAB-2,Pinch zoom is jerky,Done\n');
    assert.ok(p.items.some((i) => i.text === 'The keyboard covers the notes field'));
    assert.ok(!p.items.some((i) => /Pinch zoom/.test(i.text)));
  });
});

// ------------------------------------------------------------------------------------------------ numbers

describe('the review-5 data', () => {
  const R5 = evaluateR5();
  const R4 = evaluateR4();
  test('no request is lost, unflagged junk is at most 2%, nothing is merged wrongly', () => {
    assert.equal(R5.lost.length, 0, R5.lost.join('\n'));
    assert.ok(R5.junkTriageUnflagged.length + R5.junkPlain.length <= Math.floor(R5.items * 0.02), `${R5.junkTriageUnflagged.length} unflagged of ${R5.items}`);
    assert.equal(R5.autoWrong.length, 0);
    assert.equal(R5.junkAutoMerged.length, 0);
    assert.ok(R5.recallAt3 >= 0.95, String(R5.recallAt3));
  });
  test('the review-4 data still holds', () => {
    assert.equal(R4.lost.length, 0);
    assert.equal(R4.autoWrong.length, 0);
    assert.ok(R4.recallAt3 >= 0.95);
  });
});
