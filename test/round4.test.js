// Regression tests for the round 4 review (REVIEW-4): one block per finding.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES } from '../src/agent.js';
import { SCREENSWEEP_CHECK_IDS, runCheck } from '../src/checks.js';
import { compare } from '../src/match.js';
import { cli, project, tmpDir, write } from './helpers.js';

const fixture = (rel) => fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url));
const json = (r) => JSON.parse(r.out);
const tsv = (name) => fs.readFileSync(fixture(`r4/probes/${name}.tsv`), 'utf8').trim().split('\n').map((l) => l.split('\t'));
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));

// ------------------------------------------------------------------------------------------------ H1

// ------------------------------------------------------------------------------------------------ H2

// ------------------------------------------------------------------------------------------------ H3

describe('H3: texts that differ in direction or degree never merge automatically', () => {
  const over = tsv('overcorrection-pairs');
  test('16 over-correction pairs from the reviewer: none automatic, each labelled possible over-correction/opposite', () => {
    assert.equal(over.length, 16);
    // the real call is compare(new text, earlier wording): the "too X" marker counts on the new side only (round 5 L2)
    for (const [a, b] of over) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.ok(c.blockers.some((x) => /^possible (?:over-correction\/)?opposite/.test(x)), `${a} | ${b}: ${c.blockers}`);
      assert.equal(compare(a, b).auto, false);
    }
    assert.ok(over.slice(0, 14).every(([a, b]) => compare(b, a).blockers.some((x) => /over-correction/.test(x))));
  });
  test('41 opposite pairs from the reviewer: none automatic', () => {
    const rows = tsv('opposite-pairs');
    assert.equal(rows.length, 41);
    for (const [a, b] of rows) assert.equal(compare(a, b).auto, false, `${a} | ${b}`);
  });
  test('across comparative forms and degrees', () => {
    for (const [a, b] of [
      ['Make the text bigger', 'The text is too small now'],
      ['Make the text smaller', 'The text is too big now'],
      ['Make the app faster', 'The app is too fast now'],
      ['Slow down the animation', 'The animation is too slow'],
      ['Show fewer notifications', 'Too few notifications now'],
      ['Show more results per page', 'Too many results per page now'],
      ['Make the border thicker', 'The border is too thick now'],
      ['Change Gig to Concert everywhere', 'Change Concert back to Gig everywhere'],
      ['Remove the dark mode toggle', 'Put the dark mode toggle back'],
      ['Revert the header to the old logo', 'Change the header logo'],
      ['The banner should disappear quickly', 'The banner disappears quickly'],
      ['Tabs should keep their order', 'Tabs keep their order'],
    ]) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.ok(c.blockers.length > 0, `${a} | ${b}`);
    }
  });
  test('true repeats: the same sentence merges; the same words and direction are unblocked candidates', () => {
    assert.equal(compare('- Make the font bigger on the projector', 'Make the font bigger on the projector').auto, true);
    assert.equal(compare('make the font bigger on the projector!', 'Make the font bigger on the projector').auto, false);
    for (const [a, b] of [
      ['Make the font bigger on the projector', 'Make the font larger on the projector'],
      ['Make the font bigger on the projector', 'Make the font bigger on the projector please'],
      ['Bring back the old menu', 'Bring back the old menu please'],
      ['Ticking a name scrolls back to the top', 'Ticking a name scrolls back to the top again'],
    ]) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.deepEqual(c.blockers, [], `${a} | ${b}`);
      assert.ok(c.score >= 0.75, `${a} | ${b}: ${c.score}`);
    }
  });
  test('the reviewer repro: a verified "bigger" item is not re-raised by "too big now"', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Make the font bigger on the projector\n- other request one\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- The font on the projector is too big now\n- another request two\n' });
    assert.doesNotMatch(r.out, /FB-001 re-raised/);
    const list = await items(dir);
    assert.equal(list.find((i) => i.id === 'FB-001').status, 'verified');
    assert.equal(list.find((i) => i.id === 'FB-001').raised, 1);
    const t = await cli(['triage', '--format', 'compact'], { cwd: dir });
    assert.match(t.out, /possible over-correction\/opposite \("too big"\)/);
    assert.match(t.out, /FB-001/);
  });
  test('triage hints point at supersede for an over-correction candidate', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Make the logo larger in the header\n- other request one\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- The logo in the header is too large now\n- another request two\n' });
    const t = await cli(['triage'], { cwd: dir });
    assert.match(t.out, /asks for the opposite of FB-001/);
  });
  test('the agent instructions name the label', () => {
    assert.match(RULES, /possible over-correction\/opposite/);
  });
});

// ------------------------------------------------------------------------------------------------ M1

// ------------------------------------------------------------------------------------------------ M2 and L8

describe('M2: screensweep check ids', () => {
  const report = (issues, screens) => JSON.stringify({ tool: 'screensweep', reportVersion: 1, screens, issues });
  const screens = [{ screen: '/', path: '/', state: 'light/small/default-text' }, { screen: '/', path: '/', state: 'dark/large/default-text' }];
  const run = (dir, check) => runCheck({ type: 'screensweep', route: '/', ...check }, { root: dir });
  test('content is a known id, and passes once the issue is fixed (the reviewer repro)', async () => {
    assert.ok(SCREENSWEEP_CHECK_IDS.includes('content'));
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([], screens) });
    const r = await run(dir, { noIssue: 'content' });
    assert.equal(r.outcome, 'pass');
    assert.doesNotMatch(r.detail, /WARNING/);
  });
  test('an id fixledger does not know fails with the valid ids unless the report has it or --allow-unknown-id is given (L7)', async () => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([], screens) });
    const r = await run(dir, { noIssue: 'brand-new-check' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /Valid ids: .*overflow/);
    const allowed = await run(dir, { noIssue: 'brand-new-check', allowUnknownId: true });
    assert.equal(allowed.outcome, 'pass');
    assert.match(allowed.detail, /WARNING/);
    write(dir, { '.screensweep/report.json': report([{ check: 'brand-new-check', path: '/', state: 'light/small/default-text', message: 'x' }], screens) });
    assert.equal((await run(dir, { noIssue: 'brand-new-check' })).outcome, 'fail');
    // an id seen in the report is known: no warning
    write(dir, { '.screensweep/report.json': report([{ check: 'brand-new-check', path: '/other', state: 's', message: 'x' }], screens) });
    const seen = await run(dir, { noIssue: 'brand-new-check' });
    assert.equal(seen.outcome, 'pass');
    assert.doesNotMatch(seen.detail, /WARNING/);
  });
  test('a screensweep note is never a silent pass: the check waits for a judgement', async () => {
    const dir = tmpDir();
    const note = (kind, path = '/', state = 'light/small/default-text') => ({ kind, path, state, observed: 'The price went back to 5.00' });
    const withNotes = (notes) => write(dir, { '.screensweep/report.json': JSON.stringify({ tool: 'screensweep', reportVersion: 2, screens, issues: [], notes }) });
    withNotes([note('revert')]);
    const r = await run(dir, { noIssue: 'revert' });
    assert.equal(r.outcome, 'skip');
    assert.match(r.detail, /1 "revert" note\(s\) on \/ need a person or agent to judge: The price went back/);
    for (const [asked, kind] of [['cutoff', 'unreachable'], ['cutoff', 'clipped'], ['overlap', 'covered'], ['dead-loop', 'loop'], ['sticky', 'sticky']]) {
      withNotes([note(kind)]);
      assert.equal((await run(dir, { noIssue: asked })).outcome, 'skip', asked);
    }
    withNotes([note('revert', '/other'), note('flicker')]);
    assert.equal((await run(dir, { noIssue: 'revert' })).outcome, 'pass');
    withNotes([note('revert')]);
    assert.equal((await run(dir, { noIssue: 'revert', state: 'dark/large' })).outcome, 'pass');
    assert.equal((await run(dir, { noIssue: 'overflow' })).outcome, 'pass');
    withNotes([note('brand-new-kind', '/other')]);
    assert.equal((await run(dir, { noIssue: 'brand-new-kind' })).outcome, 'pass');
  });
  test('L8: "content" is reported once per route, so a state in the check does not filter it', async () => {
    const dir = tmpDir();
    const issue = { check: 'content', path: '/', state: 'dark/large/default-text', message: 'dark mode text differs' };
    write(dir, { '.screensweep/report.json': report([issue], screens) });
    const r = await run(dir, { noIssue: 'content', state: 'dark/small' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /once per route/);
    // other ids keep filtering by state
    write(dir, { '.screensweep/report.json': report([{ ...issue, check: 'overflow' }], screens) });
    assert.equal((await run(dir, { noIssue: 'overflow', state: 'light/small' })).outcome, 'pass');
  });
});

// ------------------------------------------------------------------------------------------------ LOW

describe('L1 to L7', () => {
  test('L1: linking a verified item says the check has not run, not "too weak"', async () => {
    const dir = await project({ 'a.txt': 'x' });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- the star saves after reload\n- other request\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'x'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- the star doesn't save after reload\n- third request here\n" });
    const r = await cli(['link', 'FB-003', 'FB-001'], { cwd: dir });
    assert.match(r.out, /reported broken; the next "fixledger verify" will run its check/);
    assert.doesNotMatch(r.out, /too weak/);
  });
  test('L2: two runs of verify on one day are two builds, with their own record', async () => {
    const dir = await project({ 'a.txt': 'x' });
    await cli(['add', '-'], { cwd: dir, input: '- first request\n- second request\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'x'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const env = { FIXLEDGER_NOW: '2026-12-03T10:00:00Z' };
    await cli(['verify'], { cwd: dir, env });
    write(dir, { 'a.txt': 'y' });
    await cli(['verify'], { cwd: dir, env });
    write(dir, { 'a.txt': 'x' });
    await cli(['verify'], { cwd: dir, env });
    const builds = json(await cli(['report', '--json'], { cwd: dir })).builds;
    assert.deepEqual(builds.map((b) => b.label), ['2026-12-03', '2026-12-03-2', '2026-12-03-3']);
    assert.deepEqual(builds.map((b) => b.newlyRegressed ?? []), [[], ['FB-001'], []]);
    // an explicit label still overwrites
    await cli(['verify', '--build', 'nightly'], { cwd: dir, env });
    await cli(['verify', '--build', 'nightly'], { cwd: dir, env });
    assert.equal(json(await cli(['report', '--json'], { cwd: dir })).builds.filter((b) => b.label === 'nightly').length, 1);
  });
  test('L4: --decide refuses two decisions for one item, naming both lines', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Sort the order list newest first\n- other request\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Sort the order list oldest first\n- third request here\n- fourth request here\n' });
    const pending = json(await cli(['triage', '--json'], { cwd: dir })).map((p) => p.id);
    fs.writeFileSync(path.join(dir, 'd.txt'), `${pending[0]} new\n${pending[0]} link FB-001\n`);
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.txt:2: .* already has a decision on line 1/);
    assert.equal((await items(dir)).find((i) => i.id === 'FB-001').raised, 1);
  });
  test('L5: a repeat inside the same list gets the earlier item as a candidate', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- photo upload fails for HEIC files from my iPhone\n- crop tool does not let me rotate\n- the stamp preview is blurry on retina\n- address autocomplete only works for Veldmark postcodes\n- cannot save an address to my address book\n- checkout total does not include postage\n- +1 to the HEIC thing\n' });
    assert.match(r.out, /\? FB-007 {2}added, needs triage {2}\+1 to the HEIC thing\n {6}maybe FB-001 .*earlier in this list/);
    assert.equal((await cli(['link', 'FB-007', 'FB-001'], { cwd: dir })).code, 0);
  });
  test('L5 does not add noise: items of one list sharing only common words get no candidates', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- alpha item\n- beta item\n- gamma item\n- delta item\n' });
    assert.doesNotMatch(r.out, /needs triage/);
  });
  test('L7: "back to" and "revert" on one side only is labelled', () => {
    const c = compare('change Gig to Concert everywhere', 'change Concert back to Gig everywhere');
    assert.equal(c.auto, false);
    assert.ok(c.blockers.some((b) => /possible opposite \("back to"/.test(b)), c.blockers.join(';'));
    assert.ok(compare('Revert the menu to how it was', 'Change the menu layout').blockers.some((b) => /possible opposite/.test(b)));
  });
});
