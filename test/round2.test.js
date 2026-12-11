// Regression tests for the round 2 review (REVIEW-2): one block per finding.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SKILL_MD, AGENTS_SNIPPET } from '../src/agent.js';
import { errorLine, redact, runCheck } from '../src/checks.js';
import { compare } from '../src/match.js';
import { closedRule } from '../src/tables.js';
import { cli, project, tmpDir, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const fixture = (n) => fileURLToPath(new URL(`./fixtures/screensweep/${n}.report.json`, import.meta.url));

describe('H1: reversals and narrowings never merge automatically', () => {
  const reversals = [
    ['Confetti animation when a habit is completed', 'Remove the confetti animation when a habit is completed'],
    ['Send a reminder email every morning', 'Send fewer reminder emails every morning'],
    ['Show the rating prompt after the third session', 'Stop showing the rating prompt after the third session'],
    ['Auto-save drafts every few seconds', 'Disable auto-save for drafts'],
    ['Sound effect when you complete a lesson', 'Get rid of the sound effect when you complete a lesson'],
    ['Push notification for every new comment', 'No push notification for every new comment'],
    ['Pop-up asking for a review on launch', 'Kill the pop-up asking for a review on launch'],
    ['Make the onboarding video autoplay', 'Make the onboarding video stop autoplaying'],
    ['Splash screen with the logo animation', 'Skip the splash screen with the logo animation'],
    ['Show prices with VAT', 'Show prices without VAT'],
    ['Export the report with headers', 'Export the report without headers'],
    ['Make the header sticky', 'Make the header non-sticky'],
    ['Make the header sticky on scroll', 'Make the header unsticky on scroll'],
    ['Allow guests to comment on recipes', 'Prevent guests from commenting on recipes'],
    ['Increase the font size of the chord sheet', 'Reduce the font size of the chord sheet'],
    ['Autoplay the next video', 'Stop autoplaying the next video'],
    ['Include weekends in the streak', 'Exclude weekends from the streak'],
    ['Remember the last used filter', 'Forget the last used filter on logout'],
    ['Show the password strength meter', 'Turn off the password strength meter'],
  ];
  const narrower = [
    ['Add a dark mode', 'Add a dark mode schedule'],
    ['Show a warning before deleting a list', 'Show a warning before deleting a list item'],
    ['Add CSV export for invoices', 'Add CSV export scheduling for invoices'],
    ['Weekly summary email', 'Weekly summary email for managers'],
    ['Show the total price', 'Show the total price per person'],
    ['Sort recipes by rating', 'Sort recipes by rating, lowest first'],
    ['Add a search bar to the recipes page', 'Add a search bar shortcut to the recipes page'],
    ['Add a timer to each recipe step', 'Add a timer to each recipe'],
    ['Hide the sidebar by default', 'Hide the sidebar by default on wide screens'],
    ['Show the password strength meter', 'Show the password strength meter in red when weak'],
    ['Users can invite teammates', 'Users can invite teammates as admins'],
  ];
  for (const [a, b] of [...reversals, ...narrower]) {
    test(`not automatic: "${a}" vs "${b}"`, () => {
      assert.equal(compare(b, a).auto, false);
      assert.equal(compare(a, b).auto, false);
    });
  }
  test('the pairs still appear as triage candidates, labelled "possible opposite" or "possible narrower"', () => {
    const labelled = [...reversals.slice(0, 5), ...reversals.slice(6, 9), ...narrower.slice(0, 4)];
    for (const [a, b] of labelled) {
      const c = compare(b, a);
      assert.ok(c.score >= 0.3, `${a} <> ${b}: ${c.score}`);
      assert.ok(c.blockers.some((x) => /^possible (opposite|narrower)/.test(x)), `${a} <> ${b}: ${c.blockers.join(';')}`);
    }
  });
  test('a repeat with extra decoration is a high-scoring candidate, not a merge (since round 5 only the same sentence merges)', () => {
    const c = compare("Please remove the debug banner, it's still there", 'Remove the debug banner at the top');
    assert.equal(c.auto, false);
    assert.ok(c.score >= 0.75);
    assert.equal(compare('please remove the debug banner at the top!', 'Remove the debug banner at the top').auto, false);
    assert.equal(compare('remove the debug banner at the top!', 'Remove the debug banner at the top').auto, false);
    assert.equal(compare('- Remove the debug banner at the top', 'Remove the debug banner at the top').auto, true);
  });
  test('CLI repro: a verified "autoplay" item is not re-raised by "Stop autoplaying", which becomes a labelled candidate', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Autoplay the next video\n- Make the header sticky\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Stop autoplaying the next video\n- Make the header non-sticky\n' });
    assert.doesNotMatch(r.out, /! FB-\d+ re-raised/);
    assert.match(r.out, /needs triage/);
    assert.match(r.out, /possible opposite/);
    const list = await items(dir);
    assert.equal(list.find((i) => i.id === 'FB-001').status, 'verified');
    assert.equal(list.find((i) => i.id === 'FB-001').suspect, undefined);
    assert.equal(list.length, 4);
  });
});

describe('H2: pasted text never goes through a shell', () => {
  test('the generated instructions do not use printf or echo with the pasted text', () => {
    for (const text of [RULES, SKILL_MD, AGENTS_SNIPPET]) {
      assert.doesNotMatch(text, /printf/);
      assert.doesNotMatch(text, /echo ['"]?<?(?:pasted|the list)/i);
      assert.match(text, /FIXLEDGER_EOF|inbox/);
    }
    assert.match(RULES, /\.fixledger\/inbox\/<date>-<n>\.txt/);
    assert.match(RULES, /cat <<'FIXLEDGER_EOF' \| fixledger add -/);
    assert.match(RULES, /NEVER pass the pasted\s+text through a shell/);
  });
  const nasty = ['- Button says "Save" but should say "Save draft"', "- Don't show $HOME or $(touch PWNED) in the footer", '- Use `touch PWNED2` for the path label', '- Price shows "$5" not \\$5, and a lone \' quote'].join('\n') + '\n';
  const check = async (dir, run) => {
    assert.equal(fs.existsSync(path.join(dir, 'PWNED')), false);
    assert.equal(fs.existsSync(path.join(dir, 'PWNED2')), false);
    const list = await items(dir);
    assert.equal(list.length, 4);
    const lines = nasty.trim().split('\n').map((l) => l.slice(2));
    assert.deepEqual(list.map((i) => i.text), lines, run);
  };
  test('a quoted heredoc piped into `fixledger add -` keeps quotes, $ and backticks intact', async () => {
    const dir = await project();
    const bin = fileURLToPath(new URL('../bin/fixledger.js', import.meta.url));
    const script = `cat <<'FIXLEDGER_EOF' | node "${bin}" add -\n${nasty}FIXLEDGER_EOF\n`;
    const r = spawnSync('sh', ['-c', script], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    await check(dir, 'heredoc');
  });
  test('a file written with a file tool and added by path keeps the text intact', async () => {
    const dir = await project();
    write(dir, { '.fixledger/inbox/2026-12-03.txt': nasty });
    const r = await cli(['add', '.fixledger/inbox/2026-12-03.txt'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    await check(dir, 'file');
  });
  test('L2: the instructions bake in no date', () => {
    for (const text of [RULES, SKILL_MD, AGENTS_SNIPPET]) assert.doesNotMatch(text.replace(closedRule(), ''), /20\d\d-\d\d-\d\d/);
  });
});

describe('M3 and M4: screensweep checks against real screensweep output', () => {
  const setup = (name = 'buggy') => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': fs.readFileSync(fixture(name), 'utf8') });
    return dir;
  };
  const run = (dir, c) => runCheck({ type: 'screensweep', ...c }, { root: dir });
  test('the fixtures are real screensweep demo reports with page text on every screen', () => {
    for (const n of ['buggy', 'fixed']) {
      const r = JSON.parse(fs.readFileSync(fixture(n), 'utf8'));
      assert.equal(r.tool, 'screensweep');
      assert.ok(r.screens.length > 40);
      assert.ok(r.screens.every((s) => Array.isArray(s.visibleText)));
    }
  });
  test('profile overflow fails on the buggy report and passes on the fixed one', async () => {
    assert.equal((await run(setup('buggy'), { route: '/profile', noIssue: 'overflow' })).outcome, 'fail');
    assert.equal((await run(setup('fixed'), { route: '/profile', noIssue: 'overflow' })).outcome, 'pass');
  });
  test('--text-visible passes when the text is on every matching screen', async () => {
    const r = await run(setup('fixed'), { route: '/profile', textVisible: 'Member since 2024' });
    assert.equal(r.outcome, 'pass', r.detail);
  });
  test('--text-visible fails when the text is missing from some dark states, unless --any-state', async () => {
    const dir = setup('fixed');
    const file = path.join(dir, '.screensweep/report.json');
    const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const s of rep.screens) if (s.path === '/profile' && s.state.startsWith('dark')) s.visibleText = s.visibleText.filter((t) => t !== 'Member since 2024');
    fs.writeFileSync(file, JSON.stringify(rep));
    const all = await run(dir, { route: '/profile', textVisible: 'Member since 2024' });
    assert.equal(all.outcome, 'fail');
    assert.match(all.detail, /missing .*in 4 of 8 state/);
    const some = await run(dir, { route: '/profile', textVisible: 'Member since 2024', anyState: true });
    assert.equal(some.outcome, 'pass');
    const dark = await run(dir, { route: '/profile', state: 'dark', textVisible: 'Member since 2024' });
    assert.equal(dark.outcome, 'fail');
    const light = await run(dir, { route: '/profile', state: 'light', textVisible: 'Member since 2024' });
    assert.equal(light.outcome, 'pass');
  });
  test('an unknown check id fails with the valid ids, an uncovered route is skipped (L7)', async () => {
    const dir = setup('buggy');
    const odd = await run(dir, { route: '/profile', noIssue: 'overflw' });
    assert.equal(odd.outcome, 'fail');
    assert.match(odd.detail, /unknown screensweep check id "overflw"/);
    assert.equal((await run(dir, { route: '/nowhere', noIssue: 'overflow' })).outcome, 'skip');
    assert.equal((await run(dir, { route: '/nowhere', textVisible: 'x' })).outcome, 'skip');
  });
  test('the CLI accepts --any-state only with --text-visible', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Profile shows the member date\n' });
    const bad = await cli(['check', 'FB-001', '--screensweep', '/profile', '--no-issue', 'overflow', '--any-state'], { cwd: dir });
    assert.equal(bad.code, 2);
    const ok = await cli(['check', 'FB-001', '--screensweep', '/profile', '--text-visible', 'Member since 2024', '--any-state', '--try'], { cwd: dir, env: {} });
    assert.ok([0, 1].includes(ok.code), ok.err);
    assert.doesNotMatch(ok.out + ok.err, /records no page text/);
  });
});

describe('L3, L4, L8: output, re-raised open items, redaction', () => {
  test('errorLine skips a test runner summary and finds the real error', () => {
    const out = ['# tests 3', '# pass 2', '# fail 1', 'not ok 2 - parses', "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 'a' !== 'b'", '# duration_ms 40'];
    assert.match(errorLine(out), /AssertionError/);
  });
  test('a failing cmd check keeps an output tail, and `check --try` and `verify -v` print it', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Run the suite\n' });
    const script = 'for i in 1 2 3 4 5 6; do echo "line $i"; done; echo "Error: expected 4 but got 5" >&2; echo "# fail 1"; exit 1';
    const r = await cli(['check', 'FB-001', '--cmd', script, '--try'], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.out + r.err, /line 6/);
    assert.match(r.out + r.err, /Error: expected 4 but got 5/);
    await cli(['check', 'FB-001', '--cmd', script], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const v = await cli(['verify', '-v'], { cwd: dir });
    assert.match(v.out + v.err, /line 6/);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /Error: expected 4 but got 5/);
  });
  test('L4 (round 3 M2): a verified item the user reports broken is regressed (reported); a passing check keeps it open until a different check passes', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Remove the debug banner at the top\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '## Still broken\n- Remove the debug banner at the top\n' });
    let it = (await items(dir))[0];
    assert.equal(it.status, 'regressed');
    assert.equal(it.reported, true);
    await cli(['verify'], { cwd: dir });
    it = (await items(dir))[0];
    assert.equal(it.status, 'open');
    assert.equal(it.suspect, true);
    const show = await cli(['show', 'FB-001'], { cwd: dir });
    assert.match(show.out, /check passes, but you reported it broken/);
    assert.match(show.out, /the item stays open, marked \*/);
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    assert.equal((await items(dir))[0].status, 'open', 'the same check passing again is not new evidence');
    await cli(['check', 'FB-001', '--cmd', 'true && true', '--force'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    it = (await items(dir))[0];
    assert.equal(it.status, 'open', 'a different check passing does not clear the marker either');
    assert.equal(it.suspect, true);
    await cli(['check', 'FB-001', '--confirm'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    it = (await items(dir))[0];
    assert.equal(it.status, 'verified');
    assert.ok(!it.suspect);
  });
  test('REVIEW-14 H4: the agent order claim-then-verify does not clear a reported regression', async () => {
    const dir = await project();
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Another thing\n' });
    assert.equal((await items(dir))[0].status, 'regressed');
    await run('claim', 'FB-001');
    const v = await run('verify', '--build', 'b2', '--ci', '--allow-unchecked');
    assert.equal(v.code, 1, v.out);
    assert.match(v.out, /re-raised after verification/);
    const it = (await items(dir))[0];
    assert.equal(it.status, 'open');
    assert.equal(it.suspect, true);
    assert.ok(!it.reported);
    assert.match((await run('list')).out, /open\*/);
    // a person can still confirm that the check is right
    assert.equal((await run('check', 'FB-001', '--confirm')).code, 0);
  });
  test('L8: AWS_SECRET_ACCESS_KEY and scheme://user:pass@ shapes are redacted', () => {
    assert.doesNotMatch(redact('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), /wJalr/);
    assert.doesNotMatch(redact('AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE'), /AKIAIOSF/);
    assert.doesNotMatch(redact('cloning postgres://admin:hunter2@db.example.com:5432/app failed'), /hunter2/);
    assert.match(redact('cloning https://user:pw@example.com/x failed'), /https:\/\/user:\[redacted\]@example\.com/);
    assert.equal(redact('GET https://example.com/path:80 failed'), 'GET https://example.com/path:80 failed');
  });
});

describe('M4: README and code no longer claim screensweep lacks page text', () => {
  const readme = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
  test('no stale claims', () => {
    assert.doesNotMatch(readme, /screensweep does not write/i);
    assert.doesNotMatch(readme, /screensweep's does not/i);
    assert.doesNotMatch(readme, /not against a real screensweep run/i);
    assert.doesNotMatch(readme, /roughly 4 in 10 items need/);
    assert.doesNotMatch(readme, /not a silent duplicate/);
    assert.match(readme, /visibleText/);
  });
});
