// Regression tests for the round 6 review (REVIEW-6): one block per finding. Each fails on 82fc3be.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SKILL_MD } from '../src/agent.js';
import { compare, identityKey } from '../src/match.js';
import { emptyLedger } from '../src/ledger.js';
import { addItems } from '../src/ops.js';
import { parseFeedback } from '../src/parser.js';
import { APPS_BLIND, APPS_R4, APPS_R5, APPS_R6, DIR_BLIND, DIR_R5, DIR_R6, evaluateBlind, evaluateR6, readR4 } from './eval-r4-lib.js';
import { cli, project, spawnCli, tmpDir, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const byText = (list, text) => list.find((i) => i.text === text);

/** A project where each text is an item that is verified (check `true`, claimed, verified). */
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

describe('H1: a symbol, an emoji, a digit or a currency is part of the sentence', () => {
  const pairs = [
    ['The + button for walk-ins does nothing', 'The − button for walk-ins does nothing'],
    ['👍 button on the match post does not register', '👎 button on the match post does not register'],
    ['Discount button should take 10% off', 'Discount button should take £10 off'],
    ['Prices show in $ instead of £', 'Prices show in £ instead of $'],
    ['Paid shows ✓ instead of ✗', 'Paid shows ✗ instead of ✓'],
    ['Rating shows ★★★★★ for 4 stars', 'Rating shows ★★★☆☆ for 4 stars'],
    ['🔥 reaction does nothing', '❤️ reaction does nothing'],
    ['Save button does nothing', 'Save button does nothing 👍'],
  ];
  for (const [a, b] of pairs) {
    test(`not identical: ${a} | ${b}`, () => {
      assert.notEqual(identityKey(a), identityKey(b));
      assert.equal(compare(b, a).auto, false);
      assert.equal(compare(a, b).auto, false);
    });
  }
  test('nothing is folded since round 7: only the line trim and a leading list marker', () => {
    assert.notEqual(identityKey("  Don't   Crash!! "), identityKey('dont crash'));
    assert.notEqual(identityKey('Résumé fails.'), identityKey('resume fails'));
    assert.notEqual(identityKey('The - button'), identityKey('The − button'));
    assert.notEqual(identityKey('1.5 seconds'), identityKey('15 seconds'));
    assert.equal(identityKey('  * The − button  '), identityKey('1. The − button'));
  });
  test('the reviewer repro: verified items stay verified, and each new line is an item with a label', async () => {
    const dir = await verified(['The + button for walk-ins does nothing', '👍 button on the match post does not register', 'Discount button should take 10% off']);
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '- The − button for walk-ins does nothing\n- 👎 button on the match post does not register\n- Discount button should take £10 off\n' });
    const out = json(r);
    assert.ok(out.outcomes.every((o) => o.action === 'needs-triage'), r.out);
    assert.ok(out.outcomes.every((o) => o.candidates[0].why.length > 0));
    assert.ok(out.outcomes.every((o) => !o.likely));
    const list = await items(dir);
    assert.equal(list.length, 6);
    assert.ok(list.slice(0, 3).every((i) => i.status === 'verified' && i.raised === 1));
  });
});

describe('H1: split undoes a wrong merge, and re-adding does not merge it again', () => {
  test('link, then split: the status and the raise count come back, and the wording is its own item', async () => {
    const dir = await verified(['Login button does nothing']);
    await cli(['add', '-'], { cwd: dir, input: '- Sign in button is dead on Android\n' });
    const l = await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.match(l.out, /regressed \(reported\)|reported broken/);
    assert.match(l.out, /warning: FB-001 was verified/);
    assert.match(l.out, /fixledger split FB-001/);
    const s = await cli(['split', 'FB-001', 'Sign in button is dead on Android'], { cwd: dir });
    assert.equal(s.code, 0, s.err + s.out);
    const list = await items(dir);
    assert.equal(list.length, 2);
    assert.equal(byText(list, 'Login button does nothing').status, 'verified');
    assert.equal(byText(list, 'Login button does nothing').raised, 1);
    assert.equal(byText(list, 'Sign in button is dead on Android').status, 'open');
  });
  test('an exact wording that was merged wrongly is not merged again after a split', async () => {
    const dir = await verified(['Login button does nothing']);
    await cli(['add', '-'], { cwd: dir, input: 'Still broken:\n- Login button does nothing\n' });
    assert.equal((await items(dir))[0].raised, 2);
    const s = await cli(['split', 'FB-001', 'Login button does nothing'], { cwd: dir });
    assert.equal(s.code, 0, s.err);
    const list = await items(dir);
    assert.equal(list.length, 2);
    assert.equal(list[0].status, 'verified');
    assert.equal(list[0].raised, 1);
    // the two are marked as different requests: the same wording is no longer merged automatically into either
    const again = await cli(['add', '-', '--json'], { cwd: dir, input: 'Round 3:\n- Login button does nothing\n' });
    const out = json(again);
    assert.equal(out.outcomes[0].action, 'needs-triage', again.out);
    const after = await items(dir);
    assert.equal(after[0].status, 'verified');
    assert.equal(after[0].raised, 1);
  });
  test('split refuses a wording the item never merged', async () => {
    const dir = await verified(['Login button does nothing']);
    const s = await cli(['split', 'FB-001', 'something else entirely'], { cwd: dir });
    assert.equal(s.code, 2);
    assert.match(s.err, /no merged wording/);
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: the same line under another heading, or with another leading emoji, is another request', () => {
  const list = '## Home screen\n- Text is too small\n- Logo is blurry\n## Settings screen\n- Text is too small\n## iPhone\n- Login button does nothing\n## Android\n- Login button does nothing\n';
  test('the reviewer repro: five lines become five items, the repeats are flagged "same text, different section"', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: list });
    const out = json(r);
    assert.equal(out.outcomes.length, 5);
    assert.ok(out.outcomes.every((o) => o.action !== 'merged'), r.out);
    assert.equal((await items(dir)).length, 5);
    const settings = out.outcomes[2];
    assert.match(settings.candidates[0].why, /same text, different section/);
    assert.equal(settings.candidates[0].id, 'FB-001');
  });
  test('two identical lines under the same heading are merged, and the merge is recorded in the history', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## Home screen\n- Text is too small\n- Logo is blurry\n- Text is too small\n' });
    assert.equal((await items(dir)).length, 2);
    const show = await cli(['show', 'FB-001'], { cwd: dir });
    assert.match(show.out, /repeated/);
  });
  test('across builds: the same line under another platform heading does not re-raise a verified item', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## iPhone\n- Login button does nothing\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '## Android\n- Login button does nothing\n' });
    const out = json(r);
    assert.equal(out.outcomes[0].action, 'needs-triage', r.out);
    assert.match(out.outcomes[0].candidates[0].why, /different section/);
    assert.equal((await items(dir))[0].status, 'verified');
  });
  test('across builds: a generic heading ("Still broken:") is not a different section', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login button does nothing\n' });
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Still broken:\n- Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 're-raised', r.out);
    // fail-closed (round 7): an item under a place heading is not merged by a line under no place
    const other = await project();
    await cli(['add', '-'], { cwd: other, input: '## Settings\n- Login button does nothing\n' });
    const r2 = await cli(['add', '-', '--json'], { cwd: other, input: 'Still broken:\n- Login button does nothing\n' });
    assert.equal(json(r2).outcomes[0].action, 'needs-triage', r2.out);
  });
  test('a leading emoji is kept, and two lines that differ by it are two items (L1)', async () => {
    const p = parseFeedback('[08/12/2026, 20:35:55] Dev: 👎 should ask why you cannot make it\n[08/12/2026, 20:36:55] Dev: 👍 button on the match post does nothing\n');
    assert.deepEqual(p.items.map((i) => i.text), ['👎 should ask why you cannot make it', '👍 button on the match post does nothing']);
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '* 🔥 reaction does nothing\n* ❤️ reaction does nothing\n' });
    assert.equal((await items(dir)).length, 2);
  });
});

describe('invariant: every request line ends up as an item, an alias, a recorded repeat or a flagged line', () => {
  const sets = [
    ...APPS_R4.map((a) => ['r4', undefined, a]),
    ...APPS_R5.map((a) => [DIR_R5, DIR_R5, a]),
    ...APPS_R6.map((a) => [DIR_R6, DIR_R6, a]),
    ...APPS_BLIND.map((a) => [DIR_BLIND, DIR_BLIND, a]),
  ];
  test('over every fixture list: nothing is merged away without a record', () => {
    let lines = 0;
    for (const [, dir, app] of sets) {
      const doc = emptyLedger();
      for (const b of [1, 2, 3]) {
        const name = `${app}${b}`;
        if (!fs.existsSync(path.join(dir ?? fileURLToPath(new URL('./fixtures/r4/specs/', import.meta.url)), `${name}.spec`))) continue;
        const { text } = readR4(name, dir);
        const parsed = parseFeedback(text);
        const before = doc.items.length;
        const { outcomes } = addItems(doc, parsed.items, { source: `${name}.txt`, at: `2026-12-0${b}T10:00:00Z`, rawText: text });
        assert.equal(outcomes.length, parsed.items.length);
        const added = doc.items.length - before;
        let accounted = 0;
        outcomes.forEach((o, i) => {
          lines += 1;
          if (o.action === 'added' || o.action === 'needs-triage') accounted += 1;
          else if (o.action === 're-raised') {
            const it = doc.items.find((x) => x.id === o.id);
            assert.ok(it.history.some((h) => h.event === 're-raised'), `${name}: ${parsed.items[i].text}`);
            // an automatic re-raise is the same sentence
            assert.equal(identityKey(parsed.items[i].text), identityKey(o.matchedText), `${name}: ${parsed.items[i].text} ~ ${o.matchedText}`);
          } else if (o.action === 'merged') {
            const it = doc.items.find((x) => x.id === o.id);
            assert.ok(it.history.some((h) => h.event === 'repeated' && h.note.includes(parsed.items[i].text.slice(0, 40))), `${name}: ${parsed.items[i].text}`);
          } else assert.ok(['confirmed', 'quoted-skipped'].includes(o.action), o.action);
        });
        assert.equal(added, accounted, name);
      }
    }
    assert.ok(lines > 800);
  });
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: chat, title and label lines that are not requests', () => {
  const skipped = ['[Sticker]', '[Photo]', '[Voice message]', '[08/12/2026, 20:31:40] Kofi: [Voice note]', "[01/12/2026, 21:25:30] Marco: ok that's enough for tonight cheers all 🍻", 'night all ⚽💤', '⚽ Kickabout – build 3 feedback'];
  for (const line of skipped) {
    test(`skipped: ${line}`, () => {
      const p = parseFeedback(`${line}\n- something is slow here\n`);
      assert.ok(!p.items.some((i) => i.text.includes(line.replace(/^.*?: /, ''))), JSON.stringify(p.items.map((i) => i.text)));
    });
  }
  const flagged = ["[08/12/2026, 20:31:40] Kofi: 😂 it's fate", 'STUDIO iPAD (front desk mode)', 'cloudvault toggle stays on 👍 👍', 'dark mode 😍😍'];
  for (const line of flagged) {
    test(`flagged, not dropped: ${line}`, () => {
      const p = parseFeedback(`${line}\n- something is slow here\n`);
      assert.equal(p.items.length, 2);
      assert.ok(p.items[0].unsure, line);
    });
  }
  test('"✨ New" is a heading like "🐛 Bugs"', () => {
    const p = parseFeedback('✨ New\n- Barcode scanner should beep on success\n\n🐛 Bugs\n- Shelf count shows a dash\n');
    assert.deepEqual(p.items.map((i) => [i.text, i.tags[0]]), [['Barcode scanner should beep on success', 'new'], ['Shelf count shows a dash', 'bugs']]);
  });
  test('requests with an emoji or a bracket are still items', () => {
    const p = parseFeedback('- add a share button 🙌\n- make the dial bigger 🙏\n- Export to CSV [new]\n- the login is slow 😩\n');
    assert.equal(p.items.length, 4);
    assert.equal(p.items[0].unsure, undefined);
    assert.equal(p.items[1].unsure, undefined);
  });
  const R6 = evaluateR6();
  const BLIND = evaluateBlind();
  test('review-6 lists: 0 lost, unflagged junk below 2%, 0 false automatic merges', () => {
    assert.equal(R6.lost.length, 0, R6.lost.join('\n'));
    assert.ok((R6.junkPlain.length + R6.junkTriageUnflagged.length) / R6.items < 0.02, `${R6.junkPlain} ${R6.junkTriageUnflagged}`);
    assert.equal(R6.autoWrong.length, 0);
    assert.ok(R6.recallAt3 >= 0.95, String(R6.recallAt3));
  });
  test('the blind set (bk, gw): 0 lost, 0 false merges, unflagged junk below 3%', () => {
    assert.equal(BLIND.lost.length, 0, BLIND.lost.join('\n'));
    assert.equal(BLIND.autoWrong.length, 0);
    assert.ok((BLIND.junkPlain.length + BLIND.junkTriageUnflagged.length) / BLIND.items < 0.03);
  });
});

// ------------------------------------------------------------------------------------------------ M2

describe('M2: praise about a verified item is a confirmation, never "likely a repeat"', () => {
  test('"dark mode 😍😍" and "paid ✅ ... 🙌🙌" are listed as confirmed working and change nothing', async () => {
    const dir = await verified(['Add dark mode to the app', 'The subs list should show who has paid ✅ / not paid ❌']);
    const r = await cli(['add', '-'], { cwd: dir, input: '- dark mode 😍😍\n- subs list showing who has paid ✅ 🙌🙌\n- price on the class list 👌\n' });
    assert.doesNotMatch(r.out, /likely a repeat/);
    assert.match(r.out, /confirmed working \(not an item; FB-001, verified, status unchanged\)/);
    assert.match(r.out, /confirmed working \(not an item; FB-002, verified, status unchanged\)/);
    const list = await items(dir);
    assert.ok(list.slice(0, 2).every((i) => i.status === 'verified' && i.raised === 1));
  });
  test('a praise line that matches nothing verified stays a flagged item', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '- dark mode 😍😍\n- another request here\n' });
    const out = json(r);
    assert.equal(out.outcomes[0].action, 'needs-triage');
    assert.match(out.outcomes[0].unsure, /confirmation/);
  });
  test('link onto a verified item warns that it marks it regressed, and says how to undo it', async () => {
    const dir = await verified(['Add dark mode to the app']);
    await cli(['add', '-'], { cwd: dir, input: '- dark mode is great, but the toggle label is odd\n' });
    const l = await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.match(l.out, /warning: FB-001 was verified/);
    assert.match(l.out, /regressed \(reported\)/);
  });
});

// ------------------------------------------------------------------------------------------------ L

describe('L2: UTF-16 and binary input', () => {
  test('a UTF-16 file with a BOM is decoded', async () => {
    const dir = await project();
    write(dir, { 'u16.txt': Buffer.from(`\uFEFF- Search ignores the author\n- Dark mode flickers on startup\n`, 'utf16le') });
    const r = await cli(['add', 'u16.txt', '--json'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual((await items(dir)).map((i) => i.text), ['Search ignores the author', 'Dark mode flickers on startup']);
  });
  test('UTF-16 without a BOM is decoded, and random bytes are refused with a clear message', async () => {
    const dir = await project();
    write(dir, { 'nobom.txt': Buffer.from('- Search ignores the author\n', 'utf16le'), 'bin.dat': Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 37 + 11) % 256)) });
    assert.equal((await cli(['add', 'nobom.txt'], { cwd: dir })).code, 0);
    assert.equal((await items(dir))[0].text, 'Search ignores the author');
    const b = await cli(['add', 'bin.dat'], { cwd: dir });
    assert.equal(b.code, 2);
    assert.match(b.err, /looks like a binary file/);
  });
});

describe('L4, L9: verify --only and the unknown-id warning', () => {
  test('verify --only counts the selected checks and says the run is not recorded', async () => {
    const dir = await verified(['first request here', 'second request here', 'third request here']);
    const r = await cli(['verify', '--only', 'FB-001'], { cwd: dir });
    assert.match(r.out, /Verifying 1 check for build ".*" \(--only: not recorded as a build\)/);
  });
  test('the unknown-id warning leads the PASS detail', async () => {
    const { runCheck } = await import('../src/checks.js');
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': JSON.stringify({ screens: [{ path: '/', state: 'a/b/c' }], issues: [] }) });
    const r = await runCheck({ type: 'screensweep', route: '/', noIssue: 'overflw', allowUnknownId: true }, { root: dir });
    assert.match(r.detail, /^WARNING: unknown screensweep check id "overflw"/);
  });
});

describe('L3, L5, L6 and the wording of the docs', () => {
  const readme = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
  test('README documents the 5 MB limit, the test time, and what "same sentence" ignores', () => {
    assert.match(readme, /5 MiB/);
    assert.match(readme, /one to three minutes/);
    assert.match(readme, /symbol/i);
    assert.match(readme, /fixledger split/);
  });
  test('the agent rules say what is merged, name split, and no longer say "word for word"', () => {
    assert.doesNotMatch(RULES, /carried over word for word/);
    assert.match(RULES, /fixledger split/);
    assert.match(RULES, /different section/);
    assert.match(SKILL_MD, /split/);
  });
  test('the HTTP test helper uses a port chosen by the OS', () => {
    const helpers = fs.readFileSync(fileURLToPath(new URL('./helpers.js', import.meta.url)), 'utf8');
    assert.doesNotMatch(helpers, /47300/);
  });
  test('two demos at once do not collide (port 0 and their own temp directories)', async () => {
    const [a, b] = await Promise.all([spawnCli(['demo', '--port', '0'], { env: { TMPDIR: tmpDir() } }), spawnCli(['demo', '--port', '0'], { env: { TMPDIR: tmpDir() } })]);
    assert.equal(a.code, 0, a.err);
    assert.equal(b.code, 0, b.err);
  });
});
