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
import { parseFeedback as parseRaw, problemSignal } from '../src/parser.js';
import { csvAware } from './helpers.js';
import { maskEmails } from '../src/tables.js';
const parseFeedback = csvAware(parseRaw);
import { APPS_BLIND7, APPS_BLIND, APPS_R4, APPS_R5, APPS_R6, APPS_R7, DIR_BLIND7, DIR_BLIND, DIR_R5, DIR_R6, DIR_R7, evaluateBlind7, evaluateR7, readR4 } from './eval-r4-lib.js';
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
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Still broken:\n* Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 're-raised', r.out);
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: plain-line headings are section context; the same sentence under two of them never merges', () => {
  const variants = { plain: ['iPhone', 'Android'], colon: ['iPhone:', 'Android:'], bold: ['**iPhone**', '**Android**'], emoji: ['📱 iPhone', '🤖 Android'], caps: ['IPHONE', 'ANDROID'] };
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
    const p = parseFeedback('iPhone\n- Login button does nothing\n- Login button does nothing\n');
    const { outcomes } = addItems(doc, p.items, { source: 's', at: T });
    assert.deepEqual(outcomes.map((o) => o.action).slice(-1), ['merged']);
  });
});

// ------------------------------------------------------------------------------------------------ H3 / H7

describe('H3, H7: split restores the exact prior state, tags are not inherited, and the two items are distinct', () => {
  test('verify, raise, split, verify: verified stays verified and CI is green', async () => {
    const dir = await verified(['Login button does nothing']);
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Build 2:\n- Login button does nothing\n' });
    assert.equal(json(r).outcomes[0].action, 're-raised', r.out);
    assert.equal((await items(dir))[0].status, 'regressed');
    const show = await cli(['show', 'FB-001'], { cwd: dir });
    const no = /#(\d+) re-raised/.exec(show.out)?.[1];
    assert.ok(no, show.out);
    const s = await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    assert.equal(s.code, 0, s.err + s.out);
    let list = await items(dir);
    assert.equal(list[0].status, 'verified');
    assert.equal(list[0].raised, 1);
    assert.ok(!list[0].reported);
    assert.ok(!list[0].suspect);
    await cli(['wontfix', 'FB-002', '--reason', 'a different request, kept out of this test'], { cwd: dir });
    const v = await cli(['verify', '--ci', '--build', 'b2'], { cwd: dir });
    assert.equal(v.code, 0, v.out);
    assert.match(v.out, /CI: clean/);
    list = await items(dir);
    assert.equal(list[0].status, 'verified');
  });
  test('split after verify ran on the reported item puts it back too', async () => {
    const dir = await verified(['Rename the tab to "To Buy"']);
    await cli(['add', '-'], { cwd: dir, input: 'Build 2:\n- Rename the tab to "To Buy"\n' });
    const v1 = await cli(['verify', '--build', 'b2'], { cwd: dir });
    assert.match(v1.out, /re-raised after verification/);
    const no = /#(\d+) re-raised/.exec((await cli(['show', 'FB-001'], { cwd: dir })).out)[1];
    await cli(['split', 'FB-001', '--event', no], { cwd: dir });
    await cli(['wontfix', 'FB-002', '--reason', 'kept out of this test'], { cwd: dir });
    const v = await cli(['verify', '--ci', '--build', 'b3'], { cwd: dir });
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
    const again = await cli(['add', '-', '--json'], { cwd: dir, input: '## iPhone\nRound 3\n- Login button does nothing\n' });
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

describe('H4: a report with a problem in it is never a confirmation', () => {
  const lines = ['VAT is now added twice on parts', 'Delivery is now charged twice', 'The search box is now huge', 'Login now takes 30 seconds', 'Basket total now shows £0.00 in the header', 'Reminder emails now go out twice'];
  const bases = ['Parts total ignores VAT', 'Prices should include delivery', 'The search box is too small', 'Login is slow', 'Show the basket total in the header', 'Reminder emails go out at midnight'];
  test('all six become flagged items in ledger.json and LEDGER.md, and verify --ci is not clean', async () => {
    const dir = await verified(bases);
    const r = await cli(['add', '-'], { cwd: dir, input: lines.map((l) => `- ${l}\n`).join('') });
    assert.doesNotMatch(r.out, /confirmed working/);
    const ledger = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    const md = fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8');
    for (const l of lines) {
      assert.ok(ledger.includes(l), l);
      assert.ok(md.includes(l), l);
    }
    const v = await cli(['verify', '--ci'], { cwd: dir });
    assert.equal(v.code, 1);
    assert.doesNotMatch(v.out, /CI: clean/);
  });
  test('problemSignal: negations, now, still, again, twice, counts, question marks, request verbs', () => {
    for (const t of ['it is now huge', 'still slow', 'crashes again', 'charged twice', 'adds 3 times', 'shows 2.5x', "doesn't work", 'cannot sign in', 'is it fixed?', 'please fix it', 'it is wrong', 'broken', 'error 500', 'missing icon', 'bug in the list']) assert.equal(problemSignal(t), true, t);
    for (const t of ['dark mode 😍😍', 'love the new icons', 'paid ✅']) assert.equal(problemSignal(t), false, t);
  });
  test('praise with no problem is a confirmation note on the item, with the line as typed, and changes no status', async () => {
    const dir = await verified(['Add dark mode to the app']);
    const r = await cli(['add', '-'], { cwd: dir, input: '- dark mode 😍😍\n' });
    assert.match(r.out, /confirmed working \(not an item; FB-001, verified, status unchanged\)/);
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    const ev = doc.items[0].history.find((h) => h.event === 'confirmed');
    assert.ok(ev, 'a confirmed event is in the item history');
    assert.match(ev.note, /dark mode 😍😍/);
    assert.equal(doc.items[0].status, 'verified');
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /confirmed working by the user, status unchanged:.*dark mode 😍😍/);
  });
  test('addItems itself refuses to turn a line with a problem signal into a confirmation, whatever flag the parser gave it', () => {
    const doc = emptyLedger();
    addItems(doc, [{ text: 'Parts total ignores VAT', detail: [], tags: [], checked: null, line: 1 }], { source: 's', at: T });
    doc.items[0].status = 'verified';
    for (const unsure of ['looks like a confirmation (praise, no complaint in it): not a request?', 'ends with a tick: done already, or a request?']) {
      const { outcomes } = addItems(doc, [{ text: 'VAT is now added twice on parts', detail: [], tags: [], checked: null, line: 1, unsure }], { source: 't', at: T, reimport: true });
      assert.notEqual(outcomes[0].action, 'confirmed');
    }
    const { outcomes } = addItems(doc, [{ text: 'Parts total VAT looks great 😍', detail: [], tags: [], checked: null, line: 1, unsure: 'looks like a confirmation (praise, no complaint in it): not a request?' }], { source: 'u', at: T, reimport: true });
    assert.equal(outcomes[0].action, 'confirmed');
  });
  test('a "Fixed:" section line is written to the item it matches', async () => {
    const dir = await verified(['The keyboard covers the notes field']);
    await cli(['add', '-'], { cwd: dir, input: 'Fixed:\n- The keyboard covers the notes field\n' });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.ok(doc.items[0].history.some((h) => h.event === 'confirmed' && /keyboard covers/.test(h.note)));
  });
});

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

// ------------------------------------------------------------------------------------------------ trace property

/** Every string in a value, joined with whitespace collapsed (what a person could find by searching the ledger). */
function hayOf(value) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return out.join('\n').replace(/\s+/g, ' ');
}

const SETS = [
  [APPS_R4, undefined, 'r4'],
  [APPS_R5, DIR_R5, 'r5'],
  [APPS_R6, DIR_R6, 'r6'],
  [APPS_BLIND, DIR_BLIND, 'blind6'],
  [APPS_R7, DIR_R7, 'r7'],
  [APPS_BLIND7, DIR_BLIND7, 'blind7'],
];

describe('every input line leaves a trace in the ledger (property over all fixtures)', () => {
  for (const [apps, dir, label] of SETS) {
    test(`${label}: count(input lines) == count(traces), and each line is findable in ledger.json`, () => {
      let lines = 0;
      let traces = 0;
      const missing = [];
      for (const app of apps) {
        const doc = emptyLedger();
        for (const b of [1, 2, 3]) {
          const { text } = readR4(`${app}${b}`, dir);
          const parsed = parseFeedback(text);
          addItems(doc, parsed.items, { source: `${app}${b}`, at: `2026-12-0${b}T10:00:00Z`, rawText: text, confirmed: parsed.skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw })), trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings }, reimport: true });
        }
        const hay = hayOf(doc);
        for (const b of [1, 2, 3]) {
          const { text } = readR4(`${app}${b}`, dir);
          for (const raw of text.split('\n')) {
            const t = raw.trim();
            if (!t) continue;
            lines += 1;
            const core = t.replace(/^(?:[-*•–—]|\d{1,3}[.)]|[a-z]{1,4}[.)])\s+/i, '').replace(/^\[[ xX✓✔]\]\s+/, '').replace(/\s+/g, ' ').trim();
            if (hay.includes(maskEmails(t).replace(/\s+/g, ' ')) || hay.includes(maskEmails(core))) traces += 1;
            else missing.push(`${app}${b}: ${t}`);
          }
        }
        // the import records account for every line count
        const counted = doc.imports.reduce((n, i) => n + (i.lines ?? 0), 0);
        const expected = [1, 2, 3].reduce((n, b) => n + readR4(`${app}${b}`, dir).text.split('\n').filter((l) => l.trim()).length, 0);
        assert.equal(counted, expected, `${app}: imports record ${counted} lines, input has ${expected}`);
      }
      assert.equal(traces, lines, `${lines - traces} of ${lines} lines left no trace:\n${missing.slice(0, 12).join('\n')}`);
    });
  }
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: fail-closed junk handling', () => {
  const kind = (text, opts) => {
    const p = parseFeedback(text, opts);
    if (p.items.length === 0) return 'skipped';
    return p.items[0].unsure ? 'flagged' : 'item';
  };
  test('Messenger, WhatsApp and Slack system lines are skipped', () => {
    for (const l of ['You sent', 'Liked a message', 'Dana reacted 👍 to your message', 'Sam laughed at a message', 'Active now', 'You unsent a message']) assert.equal(kind(l), 'skipped', l);
  });
  test('a name on its own, a reply, a title and a sign-off are skipped or flagged, never plain items', () => {
    for (const l of ['Dana', 'Priyanka Rao', 'ok will look at it tonight', 'np will do', 'Potluck – things to fix', 'Climb Club – things to fix', 'Timer 5:00', '[08:55] Dan Whitlock']) assert.notEqual(kind(l), 'item', l);
    assert.equal(kind('— Dana'), 'skipped');
  });
  test('real requests keep their shape: a problem or a request is a plain item', () => {
    for (const l of ['Login button does nothing', 'Add a dark mode toggle', 'Photos upload sideways', 'The search box is too small', 'Prices should include delivery']) assert.equal(kind(`- ${l}`), 'item', l);
  });
  test('a CSV header row is skipped, and the rows give the answer column', () => {
    const p = parseFeedback('Timestamp,Your name,Which screen?,What is wrong or what would you like?,How annoying (1-5)\n2026/12/09 8:02 PM,Dana,Classes,Booking slots show in the wrong time zone,4\n');
    assert.ok(p.skipped.some((k) => /table header/.test(k.reason)));
    assert.deepEqual(p.items.map((i) => i.text).sort(), ['Booking slots show in the wrong time zone', 'Classes', 'Dana']);
  });
  test('--owner: chat lines sent by the list owner are skipped, with a reason', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--owner', 'Dana', '--json'], { cwd: dir, input: '[12/12/2026, 09:05:40] Dana: np will do, looking at the login button now\n[12/12/2026, 09:06:00] Mo: Login button does nothing\n' });
    const out = json(r);
    assert.equal(out.outcomes.length, 1);
    assert.ok(out.skipped.some((k) => /list owner \(Dana\)/.test(k.reason)));
  });
  test('owner in config.json works like --owner, and a bad value is an error', async () => {
    const dir = await project({ '.fixledger/config.json': '{"owner":"Dana"}' });
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '[12/12/2026, 09:05:40] Dana: np will do, looking at the login button now\n[12/12/2026, 09:06:00] Mo: Login button does nothing\n' });
    assert.equal(json(r).outcomes.length, 1);
    const bad = await project({ '.fixledger/config.json': '{"owner":3}' });
    assert.equal((await cli(['list'], { cwd: bad })).code, 2);
  });
  for (const [label, evaluate, apps] of [['review-7 data', evaluateR7, APPS_R7], ['blind set', evaluateBlind7, APPS_BLIND7]]) {
    test(`${label}: no request lost, no false automatic merge, junk at most 2 percent, real requests flagged at most 15 percent`, () => {
      const t = evaluate();
      assert.deepEqual(t.lost, []);
      assert.deepEqual(t.autoWrong, []);
      assert.deepEqual(t.junkAutoMerged, []);
      assert.ok((t.junkPlain.length + t.junkTriageUnflagged.length) / t.items <= 0.02, [...t.junkPlain, ...t.junkTriageUnflagged].join('\n'));
      assert.ok(t.requestsFlagged.length / t.requestLines <= 0.15, t.requestsFlagged.join('\n'));
      assert.ok(apps.length > 0);
    });
  }
});

// ------------------------------------------------------------------------------------------------ L items

describe('LOW items', () => {
  test('a heading is not merged away by a repeated paste: the headings are recorded with the import', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '## Home\n- Login button does nothing\n' });
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.deepEqual(doc.imports[0].headings.map((h) => h.text), ['## Home']);
    assert.match(fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8'), /Lines that did not become items/);
  });
  test('L4: a sentence ending in a colon and a one-hash title are not section tags', () => {
    const a = parseFeedback("Quick one after Saturday's shift. Top ones first:\n- Login button does nothing\n");
    assert.deepEqual(a.items.map((i) => i.tags), [[]]);
    const b = parseFeedback("# Tidepool beta 3 - feedback from the parents group\n- Login button does nothing\n");
    assert.deepEqual(b.items.map((i) => i.tags), [[]]);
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
  test('L3: a form export without a Summary column still gives the answer column as the item text', () => {
    const p = parseFeedback('Date,Name,Screen,Problem or request\n2026/12/09,Dana,Classes,Booking slots show in the wrong time zone\n2026/12/09,Lee,Waitlist,The waitlist toggle does nothing\n');
    const requests = p.items.map((i) => i.text).filter((t) => /zone|toggle/.test(t));
    assert.deepEqual(requests, ['Booking slots show in the wrong time zone', 'The waitlist toggle does nothing']);
    assert.ok(p.items.filter((i) => /^(?:Classes|Waitlist)$/.test(i.text)).every((i) => i.unsure), 'round 12: name and screen cells are items, flagged, never hidden');
  });
});
