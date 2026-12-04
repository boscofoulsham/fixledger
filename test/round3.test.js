// Regression tests for the round 3 review (REVIEW-3): one block per finding.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SKILL_MD } from '../src/agent.js';
import { runCheck, stateMatches } from '../src/checks.js';
import { emptyLedger } from '../src/ledger.js';
import { compare } from '../src/match.js';
import { addItems } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';
import { APPS, APPS_R3, evaluateR2, junkCheck } from './eval-r2-lib.js';
import { BIN, cli, project, spawnCli, tmpDir, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const fixture = (rel) => fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url));
const T = '2026-12-03T10:00:00Z';

describe('H1: a line that confirms one thing and reports another is a request', () => {
  const lines = fs.readFileSync(fixture('r3/works-now-but.txt'), 'utf8').trim().split('\n');
  test('all 12 "works now, but ..." lines of the reviewer become items', () => {
    const p = parseFeedback(lines.join('\n') + '\n');
    assert.equal(p.items.length, 12);
    assert.deepEqual(p.skipped, []);
  });
  for (const l of lines) {
    test(`kept: ${l}`, () => {
      assert.equal(parseFeedback(`${l}\n- another request here\n- and one more\n`).items.length >= 3, true);
    });
  }
  test('an unticked box is never skipped, a ticked pure confirmation is', () => {
    assert.equal(parseFeedback('- [ ] Tavisport timetable works now\n- b thing\n- c thing\n').items.length, 3);
    const p = parseFeedback('- [x] Tavisport timetable works now\n- b thing\n- c thing\n');
    assert.equal(p.items.length, 2);
    assert.match(p.skipped[0].reason, /confirmation/);
  });
  test('residual clauses of every kind keep the line', () => {
    for (const w of ['but', 'still', 'except', 'however', 'although', 'though', 'only', 'apart from', 'yet']) {
      const p = parseFeedback(`- search works now ${w} the filter is odd\n- x\n- y\n`);
      assert.equal(p.items.length, 3, w);
    }
  });
  test('requests lost on every labelled list (hard floor): 0', () => {
    const lost = [];
    for (const n of APPS.flatMap((a) => [1, 2, 3].map((b) => `${a}${b}`)).concat(['m1', 'm2'])) lost.push(...junkCheck(n, 'r2').hidden);
    for (const n of APPS_R3.flatMap((a) => [1, 2, 3].map((b) => `${a}${b}`)).concat(['m3', 'm4', 'm5', 'm6'])) lost.push(...junkCheck(n, 'r3').hidden);
    assert.deepEqual(lost, []);
  });
});

describe('M1: junk is skipped or flagged "is this a request?", never a plain item', () => {
  const classify = (line) => {
    const p = parseFeedback(`- first real request\n- second real request\n- third real request\n${line}\n- fourth real request\n`);
    const hit = p.items.find((i) => i.text.includes(line.replace(/^[-*] /, '').slice(0, 12)));
    return hit ? (hit.unsure ? 'unsure' : 'ITEM') : 'skipped';
  };
  const junk = [
    'Bramble – build 2 feedback',
    'Quayside v0.9 – notes from testing on desktop chrome + my phone',
    'Inkwell 0.5 - second pass',
    "that's all for now, really promising!",
    "ok that's it, cheers",
    "that's everything, see you thursday",
    'Thanks — Priya',
    'duplicate notifications are gone',
    'the round sound is gone, thanks',
    'the rating prompt now shows after 2 days, much better',
    'port dropdown order ✓',
    'FIXED, THANKS',
    'quiz #3 - mostly good!! couple of repeats',
    'Hiya, tested Tallyho at the Fox & Hound quiz last night, here goes 🍺',
    '-- Marta',
  ];
  for (const j of junk) {
    test(`not a plain item: ${j}`, () => {
      assert.notEqual(classify(j), 'ITEM');
    });
  }
  test('colon intros and chatter before a bulleted list are skipped or flagged', () => {
    const p = parseFeedback("Here's what I found today (desktop + Zpix 8):\nBeen using it as my main notes app for 5 days. Overall solid.\n- the first button is broken\n- the second button is broken\n- the third button is broken\n");
    assert.deepEqual(p.items.filter((i) => !i.unsure).map((i) => i.text), ['the first button is broken', 'the second button is broken', 'the third button is broken']);
  });
  test('"New: add a footer" loses its prefix', () => {
    assert.equal(parseFeedback('New: add a footer\n').items[0].text, 'add a footer');
  });
  test('real requests that resemble chatter stay plain items', () => {
    const p = parseFeedback('- health endpoint returns 500\n- Thanks button does nothing\n- Build 3 crashes on launch\n');
    assert.deepEqual(p.items.map((i) => Boolean(i.unsure)), [false, false, false]);
  });
  test('a soft confirmation ("X is gone") is flagged, never dropped: it could be a request', () => {
    const p = parseFeedback('- the first button is broken\n- the second button is broken\n- the settings page is gone after update\n- duplicate notifications are gone\n');
    assert.equal(p.items.length, 4);
    assert.deepEqual(p.items.map((i) => Boolean(i.unsure)), [false, false, true, true]);
  });
  test('an unsure line is added as an item flagged for triage with its original line, and never auto-merged', () => {
    const doc = emptyLedger();
    addItems(doc, parseFeedback('- Make the header sticky\n- Footer year is wrong\n').items, { source: 's', at: T });
    const { outcomes } = addItems(doc, parseFeedback('- Make the header sticky\n- x thing\n- y thing\nSent from my phone\n').items, { source: 't', at: T });
    assert.equal(outcomes[0].action, 're-raised');
    const last = outcomes.at(-1);
    assert.equal(last.action, 'needs-triage');
    assert.ok(last.unsure);
    const it = doc.items.find((i) => i.id === last.id);
    assert.equal(it.triage.original, 'Sent from my phone');
  });
  test('CLI: add says "is this a request?", triage shows the original line, new keeps and remove deletes', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- alpha request\n- beta request\n- gamma request\nSent from my phone\n' });
    assert.match(r.out, /is this a request\?/);
    assert.match(r.out, /may not be requests at all/);
    const t = await cli(['triage'], { cwd: dir });
    assert.match(t.out, /Original line: "Sent from my phone"/);
    assert.match(t.out, /fixledger remove FB-004/);
    assert.match((await cli(['verify', '--ci', '--allow-unchecked'], { cwd: dir })).out, /need triage/);
    assert.equal((await cli(['remove', 'FB-004'], { cwd: dir })).code, 0);
    assert.equal((await items(dir)).length, 3);
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- delta request\n- epsilon request\n- zeta request\nJo\n' });
    assert.equal((await cli(['new', 'FB-008'], { cwd: dir })).code, 0);
    assert.equal((await items(dir)).find((i) => i.id === 'FB-008').triage, undefined);
  });
  test('measured on the reviewer lists and on 4 lists written by me: junk accepted without triage 0, requests lost 0', () => {
    const r3 = evaluateR2({ set: 'r3' });
    assert.deepEqual(r3.junk, []);
    assert.deepEqual(r3.hidden, []);
    assert.deepEqual(r3.autoWrong, []);
    for (const n of ['m3', 'm4', 'm5', 'm6']) {
      const j = junkCheck(n, 'r3');
      assert.deepEqual(j.junkAsItems, [], n);
      assert.deepEqual(j.hidden, [], n);
    }
  });
  test(`matching on the round 3 lists: recall@3 at least 92%, at most 3% of repeats with no candidate, no false automatic merge (measured ${(evaluateR2({ set: 'r3' }).recallAt3 * 100).toFixed(1)}%)`, () => {
    const r3 = evaluateR2({ set: 'r3' });
    assert.ok(r3.recallAt3 >= 0.92, String(r3.recallAt3));
    assert.ok(r3.noCandidateRate <= 0.03, r3.noCandidates.join('\n'));
  });
});

describe('batch triage: --format compact, --decide, likely repeats at add time', () => {
  const setup = async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Autoplay the next video\n- Make the header sticky\n- The favourite star must save after reload\n- sound effect when a round ends\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- Favourite star still doesn't save after reload\n- Stop autoplaying the next video\n- remove the round-end sound, too loud\nHey there Sam, round 2 below\n" });
    return dir;
  };
  test('add prints "likely a repeat" for a strong candidate that still needs triage', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- The favourite star must save after reload\n- other thing\n' });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- Favourite star still doesn't save after reload\n- something else entirely\n" });
    assert.match(r.out, /likely a repeat: FB-001 would be raised 2nd time/);
    assert.match(r.out, /look like repeats|looks like a repeat/);
  });
  test('compact format is one line per pending item with its candidates and labels', async () => {
    const dir = await setup();
    const r = await cli(['triage', '--format', 'compact'], { cwd: dir });
    const rows = r.out.split('\n').filter((l) => /^FB-\d+ {2}"/.test(l));
    assert.equal(rows.length, 4);
    assert.match(r.out, /possible opposite/);
    assert.match(r.out, /FB-003 0\.\d+ open/);
    assert.match(r.out, /--decide/);
  });
  test('--decide applies link, new, remove, supersedes and withdraws together', async () => {
    const dir = await setup();
    const f = path.join(dir, 'd.txt');
    fs.writeFileSync(f, '# decisions\nFB-005 link FB-003\nFB-006 new\nFB-007 supersedes FB-004\n');
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /3 decisions applied/);
    const list = await items(dir);
    assert.equal(list.find((i) => i.id === 'FB-003').raised, 2);
    assert.equal(list.find((i) => i.id === 'FB-004').status, 'wontfix');
    assert.equal(list.find((i) => i.id === 'FB-005'), undefined);
    assert.equal(list.find((i) => i.id === 'FB-006').triage, undefined);
  });
  test('--decide is all or nothing, and names the failing line', async () => {
    const dir = await setup();
    fs.writeFileSync(path.join(dir, 'd.txt'), 'FB-005 link FB-003\nFB-006 link FB-999\n');
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.txt:2/);
    assert.match(r.err, /nothing was changed/);
    assert.equal((await items(dir)).find((i) => i.id === 'FB-005').raised, 1);
    fs.writeFileSync(path.join(dir, 'e.txt'), 'FB-005 maybe FB-003\n');
    assert.match((await cli(['triage', '--decide', 'e.txt'], { cwd: dir })).err, /cannot read/);
  });
  test('the agent instructions use this flow', () => {
    for (const t of [RULES, SKILL_MD]) {
      assert.match(t, /triage --format compact/);
      assert.match(t, /triage --decide <file>/);
      assert.match(t, /FB-034 supersedes FB-010/);
    }
  });
});

describe('M2: a verified item the user reports broken is "regressed (reported)"', () => {
  const run = async (contents) => {
    const dir = await project({ 'index.html': '<input step="0.5">\n' });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- half points are not allowed\n' });
    await cli(['check', 'FB-001', '--grep', 'index.html', '--contains', 'step="0.5"'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    write(dir, { 'index.html': contents });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- half points STILL not possible\n- other thing\n' });
    assert.equal((await cli(['link', 'FB-002', 'FB-001'], { cwd: dir })).code, 0);
    return dir;
  };
  test('the reviewer repro: re-raise before verify, then verify counts a new regression', async () => {
    const dir = await run('<input step="1">\n');
    const list = await cli(['list'], { cwd: dir });
    assert.match(list.out, /FB-001 {2}regressed \(reported\)/);
    const v = await cli(['verify', '--build', 'b2'], { cwd: dir });
    assert.match(v.out, /FAIL {2}FB-001.*confirmed: reported broken and the check fails/);
    assert.match(v.out, /newly regressed +1 +FB-001/);
    assert.doesNotMatch(v.out, /too weak/);
    const report = json(await cli(['report', '--json'], { cwd: dir }));
    assert.deepEqual(report.builds.at(-1).newlyRegressed, ['FB-001']);
    assert.equal((await items(dir))[0].status, 'regressed');
    assert.equal((await items(dir))[0].suspect, undefined);
  });
  test('the re-raise message does not blame the check', async () => {
    const dir = await run('<input step="1">\n');
    const r = await cli(['show', 'FB-001'], { cwd: dir });
    assert.match(r.out, /reported broken/);
    assert.doesNotMatch(r.out, /too weak/);
  });
  test('a check that still passes while the user says it is broken is called out exactly', async () => {
    const dir = await run('<input step="0.5">\n');
    const v = await cli(['verify', '--build', 'b2', '-v'], { cwd: dir });
    assert.match(v.out, /check passes but you reported it broken: the check may be testing the wrong thing/);
    assert.equal((await items(dir))[0].suspect, true);
    assert.equal((await items(dir))[0].status, 'open');
  });
  test('SKILL.md says to verify before adding a new list', () => {
    assert.match(RULES, /first run `fixledger verify`/);
  });
});

describe('M3: supersede and withdraw', () => {
  const base = async () => {
    const dir = await project({ 'app.js': "play('round-end.mp3')\n" });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- sound effect when a round ends\n- negative marking for wrong answers\n' });
    await cli(['check', 'FB-001', '--grep', 'app.js', '--contains', 'round-end.mp3'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1', '--allow-unchecked'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- remove the round-end sound, too loud in a quiet pub\n- don't bother with negative marking, our regulars hated it\n- filler request a\n- filler request b\n" });
    return dir;
  };
  test('the reviewer repro: after supersede, removing the sound no longer shows a regression', async () => {
    const dir = await base();
    assert.equal((await cli(['new', 'FB-003'], { cwd: dir })).code, 0);
    const s = await cli(['supersede', 'FB-003', 'FB-001'], { cwd: dir });
    assert.equal(s.code, 0, s.err);
    assert.match(s.out, /superseded by FB-003/);
    await cli(['check', 'FB-003', '--grep', 'app.js', '--not-contains', 'round-end.mp3'], { cwd: dir });
    write(dir, { 'app.js': '// no sound\n' });
    await cli(['claim', 'FB-003'], { cwd: dir });
    const v = await cli(['verify', '--build', 'b2'], { cwd: dir });
    assert.match(v.out, /newly regressed +0/);
    const old = (await items(dir)).find((i) => i.id === 'FB-001');
    assert.equal(old.status, 'wontfix');
    assert.match(old.wontfixReason, /superseded by FB-003/);
    assert.match((await cli(['report'], { cwd: dir })).out + fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /superseded by FB-003/);
  });
  test('supersede refuses itself and an item still waiting for triage', async () => {
    const dir = await base();
    assert.equal((await cli(['supersede', 'FB-001', 'FB-001'], { cwd: dir })).code, 2);
    assert.match((await cli(['supersede', 'FB-001', 'FB-003'], { cwd: dir })).err, /waiting for triage/);
  });
  test('withdraw records the user\'s own words and needs them', async () => {
    const dir = await base();
    const none = await cli(['withdraw', 'FB-002'], { cwd: dir });
    assert.equal(none.code, 2);
    assert.match(none.err, /user's own words/);
    const w = await cli(['withdraw', 'FB-002', '--quote', "don't bother with negative marking, our regulars hated it"], { cwd: dir });
    assert.equal(w.code, 0, w.err);
    const it = (await items(dir)).find((i) => i.id === 'FB-002');
    assert.equal(it.status, 'wontfix');
    assert.match(it.wontfixReason, /withdrawn by the user: "don't bother with negative marking/);
  });
  test('withdraw --from uses the message item as the quote and removes it', async () => {
    const dir = await base();
    await cli(['new', 'FB-004'], { cwd: dir });
    const w = await cli(['withdraw', 'FB-002', '--from', 'FB-004'], { cwd: dir });
    assert.equal(w.code, 0, w.err);
    const list = await items(dir);
    assert.equal(list.find((i) => i.id === 'FB-004'), undefined);
    assert.match(list.find((i) => i.id === 'FB-002').wontfixReason, /don't bother/);
  });
  test('triage labels a possible reversal and a possible withdrawal and shows how to resolve them', async () => {
    const dir = await base();
    const t = await cli(['triage'], { cwd: dir });
    assert.match(t.out, /asks for the opposite of FB-001.*fixledger supersede FB-003 FB-001/);
    assert.match(t.out, /withdraws an earlier request: fixledger withdraw FB-xxx --quote/);
    assert.match((await cli(['triage', '--format', 'compact'], { cwd: dir })).out, /possible withdrawal/);
  });
  test('the instructions say when to use them, with the user\'s words, and that wontfix is the user\'s', () => {
    assert.match(RULES, /fixledger supersede FB-050 FB-026/);
    assert.match(RULES, /fixledger withdraw FB-007 --quote/);
    assert.match(RULES, /user's own words, never your paraphrase/);
    assert.match(RULES, /You may not use `wontfix`/);
  });
});

describe('L2-L8', () => {
  test('L2: unprefixed opposites carry an "opposite words" label and never merge', () => {
    const pairs = [
      ['Mark a message as read when I open it', 'Mark a message as unread when I open it'],
      ['Pin the shopping list to the top of the home screen', 'Unpin the shopping list from the top of the home screen'],
      ['Make the trial expiry banner visible on every page', 'Make the trial expiry banner invisible on every page'],
      ['Make the phone number field required at signup', 'Make the phone number field optional at signup'],
      ['Keep the search text when I go back to the list', 'Clear the search text when I go back to the list'],
      ['Check the remember me box by default on the login page', 'Uncheck the remember me box by default on the login page'],
      ['Select all rows by default in the export dialog', 'Deselect all rows by default in the export dialog'],
      ['Archive finished projects automatically after 30 days', 'Unarchive finished projects automatically after 30 days'],
      ['Make the plant cards wider on the iPad', 'Make the plant cards narrower on the iPad'],
      ['Make the leaderboard animation faster', 'Make the leaderboard animation slower'],
      ['Sort the invoices in ascending order by date', 'Sort the invoices in descending order by date'],
      ['Follow the author from the feed', 'Unfollow the author from the feed'],
      ['Subscribe to the weekly digest', 'Unsubscribe from the weekly digest'],
      ['Install the update silently', 'Uninstall the update silently'],
    ];
    for (const [a, b] of pairs) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} <> ${b}`);
      assert.ok(c.blockers.some((x) => /^opposite words/.test(x)), `${a} <> ${b}: ${c.blockers.join(';')}`);
    }
  });
  test('L3: adjacent-letter swaps of different words never merge automatically, and say why', () => {
    for (const [a, b] of [['Add a dairy filter to the recipe search', 'Add a diary filter to the recipe search'], ['Sort the chores list by causal order', 'Sort the chores list by casual order'], ['Make the trail map load offline', 'Make the trial map load offline']]) {
      const c = compare(b, a);
      assert.equal(c.auto, false);
      assert.ok(c.blockers.some((x) => /^different spelling/.test(x)), c.blockers.join(';'));
      assert.ok(c.score >= 0.3, 'still a triage candidate');
    }
    assert.equal(compare('Remove the debug banner at the top', 'Remove the debug banner at the top').auto, true);
  });
  test('L4: screensweep state matching is by whole segment', async () => {
    assert.equal(stateMatches('large-text', 'dark/large/default-text'), false);
    assert.equal(stateMatches('large-text', 'light/small/large-text'), true);
    assert.equal(stateMatches('large', 'dark/large/default-text'), true);
    assert.equal(stateMatches('large', 'dark/small/large-text'), false);
    assert.equal(stateMatches('dark/large', 'dark/large/large-text'), true);
    assert.equal(stateMatches('dark', 'dark-small-default'), true, 'states with other separators still match by word');
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': fs.readFileSync(fixture('screensweep/buggy.report.json'), 'utf8') });
    const rep = JSON.parse(fs.readFileSync(fixture('screensweep/buggy.report.json'), 'utf8'));
    const all = rep.issues.filter((i) => i.path === '/profile' && i.check === 'overflow');
    const exact = all.filter((i) => /(^|\/)large-text$/.test(i.state)).length;
    const r = await runCheck({ type: 'screensweep', route: '/profile', state: 'large-text', noIssue: 'overflow' }, { root: dir });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, new RegExp(`^${exact} "overflow" issue\\(s\\)`));
    assert.match(r.detail, /state\(s\) \(.*large-text/);
    assert.doesNotMatch(r.detail, /large\/default-text/);
  });
  test('L5: "only", "also" and "instead" are caught by the narrower-or-broader rule', () => {
    for (const [a, b] of [['Show the offline banner on the home page', 'Show the offline banner only on the home page'], ['Send the weekly email to all users', 'Send the weekly email instead to all users'], ['Show the sync status on the profile page', 'Show the sync status also on the profile page']]) {
      const c = compare(b, a);
      assert.equal(c.auto, false);
      assert.ok(c.blockers.some((x) => /possible narrower or broader/.test(x)));
    }
  });
  test('L6: the instructions use a new inbox file per paste, and init --agent git-ignores the inbox', async () => {
    assert.match(RULES, /inbox\/<date>-<n>\.txt/);
    assert.match(RULES, /a different name for each paste/);
    const dir = tmpDir();
    await cli(['init', '--agent'], { cwd: dir });
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/.gitignore'), 'utf8'), /^inbox\/$/m);
    const old = tmpDir();
    write(old, { '.fixledger/.gitignore': 'ledger.lock\n*.tmp\n' });
    await cli(['init'], { cwd: old });
    await cli(['init', '--agent'], { cwd: old });
    assert.match(fs.readFileSync(path.join(old, '.fixledger/.gitignore'), 'utf8'), /^inbox\/$/m);
  });
  test('L7: several checks on one item, all of which must pass', async () => {
    const dir = await project({ 'a.txt': 'alpha', 'b.txt': 'beta' });
    await cli(['add', '-'], { cwd: dir, input: '- needs both files\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'alpha'], { cwd: dir });
    const refused = await cli(['check', 'FB-001', '--grep', 'b.txt', '--contains', 'beta'], { cwd: dir });
    assert.equal(refused.code, 2);
    assert.match(refused.err, /--add/);
    const added = await cli(['check', 'FB-001', '--grep', 'b.txt', '--contains', 'beta', '--add'], { cwd: dir });
    assert.equal(added.code, 0, added.err);
    assert.match(added.out, /all of \(grep: a\.txt .*; grep: b\.txt/);
    await cli(['claim', 'FB-001'], { cwd: dir });
    assert.equal((await cli(['verify'], { cwd: dir })).code, 0);
    assert.equal((await items(dir))[0].status, 'verified');
    write(dir, { 'b.txt': 'gone' });
    const v = await cli(['verify'], { cwd: dir });
    assert.match(v.out, /check 2 of 2 failed \(1 passed\)/);
    assert.equal((await items(dir))[0].status, 'regressed');
    await cli(['check', 'FB-001', '--cmd', 'true', '--add'], { cwd: dir });
    assert.equal((await items(dir))[0].check.checks.length, 3);
  });
  test('L8: NO_COLOR with FORCE_COLOR prints no Node warning and no colour', async () => {
    const dir = await project();
    const r = await spawnCli(['list'], { cwd: dir, env: { NO_COLOR: '1', FORCE_COLOR: '1' } });
    assert.equal(r.code, 0);
    assert.equal(r.err, '');
    assert.equal(r.out.includes('\u001b['), false);
  });
  test('`--try` shows the failing assertion lines, not just the runner summary', async () => {
    const dir = await project();
    const tests = ['import test from "node:test";', 'import assert from "node:assert/strict";'];
    for (let i = 0; i < 30; i++) tests.push(`test("ok a${i}", () => {});`);
    tests.push('test("half points", () => { assert.equal(1, 0.5, "step must be 0.5"); });');
    for (let i = 0; i < 30; i++) tests.push(`test("ok b${i}", () => {});`);
    write(dir, { 'tests/a.test.js': tests.join('\n') });
    await cli(['add', '-'], { cwd: dir, input: '- half points\n' });
    // a nested `node --test` inherits the outer runner's context unless this is cleared
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const tryIt = (reporter) => {
      const r = spawnSync(process.execPath, [BIN, 'check', 'FB-001', '--cmd', `node --test --test-reporter=${reporter} "tests/*.test.js"`, '--try'], { cwd: dir, env, encoding: 'utf8' });
      return { code: r.status, out: r.stdout };
    };
    const tap = tryIt('tap');
    assert.equal(tap.code, 1);
    assert.match(tap.out, /expected: 0\.5/);
    assert.match(tap.out, /actual: 1/);
    assert.match(tap.out, /not ok 31 - half points/);
    assert.match(tap.out, /failure lines/);
    const spec = tryIt('spec');
    assert.equal(spec.code, 1);
    assert.match(spec.out, /half points/);
    assert.match(spec.out, /step must be 0\.5/);
    assert.match(spec.out, /expected: 0\.5/);
  });
});
