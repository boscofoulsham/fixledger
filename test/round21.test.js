// Round 21: the marker is visible and counted on every status; link refuses what could hide it; the status-cell rule is exactly
// what it says; a few output fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { DATE_FORMS, closedRule, maskEmails, wholeClosedWord } from '../src/tables.js';
import { cli, project } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const T = '2026-12-11T10:00:00Z';
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: a marked item is shown, counted and failed on whatever its status', () => {
  // FB-001 verified then re-reported: open*. FB-002 open; FB-003 verified; FB-004 open; FB-005 wontfix (closed earlier by a person).
  const base = async () => {
    const dir = await project({ 'l.txt': '- Save button does nothing\n- Add a dark mode\n- Footer year is wrong\n- Remove the splash screen\n- Add a tip jar\n', 'r.txt': '- Save button does nothing\n' });
    const run = (...a) => cli(a, { cwd: dir });
    await run('add', 'l.txt');
    await run('check', 'FB-001', '--cmd', 'true');
    await run('check', 'FB-003', '--cmd', 'true');
    await run('claim', 'FB-001', 'FB-003');
    await run('verify', '--build', 'b1');
    await run('wontfix', 'FB-005', '--reason', 'not this year');
    await run('add', 'r.txt');
    await run('verify', '--build', 'b2');
    // give every open item a passing check, so that only a marker can fail CI
    const ci = async () => {
      for (const i of json(await run('list', '--json'))) if (!i.check && i.status !== 'wontfix') await run('check', i.id, '--cmd', 'true');
      const ids = json(await run('list', '--json')).filter((i) => i.status !== 'wontfix').map((i) => i.id);
      await run('claim', ...ids);
      await run('verify', '--build', 'ci1');
      return run('verify', '--ci', '--build', 'ci2');
    };
    return { dir, run, ci };
  };
  const list = async (run) => json(await run('list', '--json'));

  test('N01: link --force of the marked item into a wontfix item is refused', async () => {
    const { run, ci } = await base();
    const r = await run('link', 'FB-001', 'FB-005', '--force');
    assert.equal(r.code, 2);
    assert.match(r.err, /marked \*.*wontfix.*--confirm/s);
    assert.equal((await ci()).code, 1);
  });
  test('N02: removing the check first does not help', async () => {
    const { run, ci } = await base();
    await run('check', 'FB-001', '--remove');
    const r = await run('link', 'FB-001', 'FB-005');
    assert.equal(r.code, 2);
    assert.equal((await ci()).code, 1);
  });
  test('N03: a decisions file refuses the same link', async () => {
    const { dir, run, ci } = await base();
    await run('check', 'FB-001', '--remove');
    fs.writeFileSync(`${dir}/d.txt`, 'FB-001 link FB-005\n');
    const r = await run('triage', '--decide', 'd.txt');
    assert.equal(r.code, 2);
    assert.match(r.err, /decisions file never does|marked/);
    assert.equal((await ci()).code, 1);
  });
  test('N04: superseding an unmarked item and linking into it is refused', async () => {
    const { run, ci } = await base();
    assert.equal((await run('supersede', 'FB-004', 'FB-002')).code, 0);
    assert.equal((await run('link', 'FB-001', 'FB-002', '--force')).code, 2);
    assert.equal((await ci()).code, 1);
  });
  test('a person can link with --confirm; the marker is then shown on the closed item and verify --ci fails', async () => {
    const { run, ci } = await base();
    assert.equal((await run('link', 'FB-001', 'FB-005', '--force', '--confirm')).code, 0);
    const five = (await list(run)).find((i) => i.id === 'FB-005');
    assert.equal(five.status, 'wontfix');
    assert.ok(five.suspect);
    assert.match((await run('list')).out, /FB-005\s+wontfix\*/);
    const v = await ci();
    assert.equal(v.code, 1);
    assert.match(v.out, /marked \*/);
  });
  test('LEDGER.md shows the * on a wontfix item', async () => {
    const { dir, run } = await base();
    await run('link', 'FB-001', 'FB-005', '--force', '--confirm');
    const md = fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8');
    assert.match(md, /\*\*FB-005\*\*[^\n]* \*/);
    assert.match(md, /re-raised by a human/);
  });

  // every status, every mutating command, marked source and/or target: the marker is never hidden from verify --ci
  const statuses = ['open', 'claimed', 'unchecked', 'failing', 'regressed', 'verified', 'wontfix'];
  const makeDoc = (sa, sb, markA, markB) => {
    const doc = emptyLedger();
    ops.addItems(doc, parseList('- Alpha request one\n- Beta request two\n- Gamma request three\n').items, { source: 'a.txt', at: T, rawText: 'x' });
    const set = (it, status, mark) => {
      it.status = status;
      if (status !== 'open') it.check = { type: 'cmd', cmd: 'true' };
      if (status === 'wontfix') it.wontfixReason = 'x';
      if (mark) {
        if (status === 'regressed') it.reported = true;
        else it.suspect = true;
      }
    };
    set(doc.items[0], sa, markA);
    set(doc.items[1], sb, markB);
    return doc;
  };
  const commands = {
    'link A into B': (d) => ops.linkItems(d, 'FB-001', 'FB-002', T),
    'link A into B --force': (d) => ops.linkItems(d, 'FB-001', 'FB-002', T, { force: true }),
    'link B into A --force': (d) => ops.linkItems(d, 'FB-002', 'FB-001', T, { force: true }),
    'link C into A': (d) => ops.linkItems(d, 'FB-003', 'FB-001', T),
    'link C into B': (d) => ops.linkItems(d, 'FB-003', 'FB-002', T),
    'wontfix A': (d) => ops.wontfix(d, 'FB-001', 'r', T),
    'wontfix B': (d) => ops.wontfix(d, 'FB-002', 'r', T),
    'supersede B by C': (d) => ops.supersede(d, 'FB-003', 'FB-002', T),
    'supersede A by C': (d) => ops.supersede(d, 'FB-003', 'FB-001', T),
    'supersede A by B': (d) => ops.supersede(d, 'FB-002', 'FB-001', T),
    'withdraw A': (d) => ops.withdraw(d, 'FB-001', 'never mind', T),
    'withdraw B from C': (d) => ops.withdraw(d, 'FB-002', undefined, T, 'FB-003'),
    'remove A --force': (d) => ops.removeItems(d, ['FB-001'], { at: T, force: true, reason: 'x' }),
    'remove B --force': (d) => ops.removeItems(d, ['FB-002'], { at: T, force: true, reason: 'x' }),
    'reopen A': (d) => ops.reopen(d, 'FB-001', T),
    'reopen B': (d) => ops.reopen(d, 'FB-002', T),
    'claim A': (d) => ops.claim(d, 'FB-001', { at: T }),
    'claim B': (d) => ops.claim(d, 'FB-002', { at: T }),
    'check A replaced': (d) => ops.setCheck(d, 'FB-001', { type: 'cmd', cmd: 'true && true' }, T, { force: true }),
    'check A removed': (d) => ops.removeCheck(d, 'FB-001', T),
    'check B removed': (d) => ops.removeCheck(d, 'FB-002', T),
    'confirm new C': () => ops.confirmItem,
  };
  delete commands['confirm new C'];
  const anyMarked = (d) => d.items.some((i) => ops.isMarked(i));
  test('the sweep: no command leaves a marked item that verify --ci would not see', () => {
    let runs = 0;
    for (const sa of statuses) for (const sb of statuses) for (const [markA, markB] of [[true, false], [false, true], [true, true]]) for (const [name, fn] of Object.entries(commands)) {
      const doc = makeDoc(sa, sb, markA, markB);
      const before = structuredClone(doc);
      let threw = false;
      try {
        fn(doc);
      } catch (e) {
        threw = true;
        assert.equal(e.name, 'UserError', `${name}: ${e.message}`);
        assert.deepEqual(doc.items, before.items, `${name}: a refused command changes nothing`);
      }
      runs += 1;
      const label = `${name} (A ${sa}${markA ? '*' : ''}, B ${sb}${markB ? '*' : ''}${threw ? ', refused' : ''})`;
      assert.ok(anyMarked(doc), `${label}: the marker is gone`);
      const failures = ops.ciFailures(ops.summarize(doc), { skipped: [] }, { allowUnchecked: true, allowSkips: true });
      assert.ok(failures.length > 0, `${label}: verify --ci would pass`);
    }
    assert.ok(runs > 900, String(runs));
  });
});

describe('H2: the status-cell rule is exactly what the code does', () => {
  const rule = closedRule();
  test('every listed form closes the row, with each separator and prefix, up to three of them', () => {
    for (const f of DATE_FORMS) {
      for (const sep of [' ', ', ', ' - ', ': ', ' — ']) assert.equal(wholeClosedWord(`Done${sep}${f}`), true, f);
      for (const pre of ['in', 'on', 'at', 'by', 'since']) assert.equal(wholeClosedWord(`Fixed ${pre} ${f}`), true, `${pre} ${f}`);
      assert.ok(rule.includes(f), f);
    }
    assert.equal(wholeClosedWord(`Done ${DATE_FORMS[0]} ${DATE_FORMS[3]} ${DATE_FORMS[9]}`), true);
    assert.equal(wholeClosedWord(`Done ${DATE_FORMS.slice(0, 4).join(' ')}`), false, 'four is one too many');
  });
  test('the reviewer\'s valid forms are listed forms', () => {
    for (const c of ['Done 8 Dec 2026', 'Done 8 December 2026', 'Done Dec 8th', 'Done 12.08.2026', 'Done ✅ 2026-12-08T10:42:00+01:00', 'Done 2026-12-08 10:42', 'Done 10:42:15', 'Done v2.1.3-rc.1 4', 'Done Tuesday 8 Dec']) assert.equal(wholeClosedWord(c), true, c);
  });
  test('impossible dates and times, and words that only start like a month, keep the row an item', () => {
    for (const c of ['Done 99:99', 'Done 2026-13-45', 'Done 31.13.', 'Done Dec 99', 'Done Feb 30', 'Done 24:00', 'Done 13pm', 'Done 0pm', 'Done 10:60', 'Done Mark 2', 'Done (Mark 2)', 'Fixed - Juno 3', 'Done Marta 9', 'Done 3 Junior', 'Closed Decision 4', 'Done Marketing 2', 'Done 8 Mayonnaise', 'Done 8 Decoy', 'Done Mon', 'Done in', 'Done on 8', 'Done 2026-02-30']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('property: random time and date tokens close exactly when they are real', () => {
    let seed = 12345;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const dim = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    for (let i = 0; i < 400; i++) {
      const h = rnd(40);
      const m = rnd(80);
      assert.equal(wholeClosedWord(`Done ${h}:${String(m).padStart(2, '0')}`), h <= 23 && m <= 59, `${h}:${m}`);
      const a = 1 + rnd(40);
      const b = 1 + rnd(14);
      const real = (a <= 31 && b <= 12 && a <= dim[b - 1]) || (b <= 31 && a <= 12 && b <= dim[a - 1]);
      assert.equal(wholeClosedWord(`Done ${a}.${b}.`), real, `${a}.${b}.`);
      const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][rnd(12)];
      const d = 1 + rnd(40);
      assert.equal(wholeClosedWord(`Done ${d} ${mon}`), d <= dim[['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(mon)], `${d} ${mon}`);
    }
    // random words never close a row: only the listed forms are read
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    for (let i = 0; i < 300; i++) {
      let w = '';
      for (let k = 0, n = 1 + rnd(9); k < n; k++) w += letters[rnd(26)];
      const closes = wholeClosedWord(`Done ${w}`);
      const isFormWord = /^(?:in|on|at|by|since)$/.test(w);
      assert.equal(closes, false, `${w}${isFormWord ? ' (a prefix alone is not a form)' : ''}`);
    }
  });
  test('README, the guide and add --help carry the same rule', async () => {
    assert.ok(readme.includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
    const dir = await project();
    assert.ok((await cli(['add', '--help'], { cwd: dir })).out.replace(/\s+/g, ' ').includes(rule));
    assert.match(rule, /real date, time or version/);
  });
});

describe('L1-L5: output fixes', () => {
  test('L1: link prints the split note only when the target is marked', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n- Beta thing two\n' });
    const r = await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.out, /mark stays/);
  });
  test('L2: a decide line explains that it has no --confirm', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n- Beta thing two\n' });
    for (const a of [['check', 'FB-001', '--cmd', 'true'], ['claim', 'FB-001'], ['verify', '--build', 'b1'], ['add', '-', '--reimport'], ['verify', '--build', 'b2']]) await cli(a, { cwd: dir, input: '- Alpha thing one\n' });
    fs.writeFileSync(`${dir}/d.txt`, 'FB-001 remove force\n');
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /a decisions file never moves a marked item; the person runs the command itself/);
    assert.match(readme, /a `triage --decide` line has no `--confirm`/);
  });
  test('L3: remove of a marked item names both flags', () => {
    const doc = emptyLedger();
    ops.addItems(doc, parseList('- Alpha thing one\n').items, { source: 'a', at: T, rawText: 'x' });
    doc.items[0].suspect = true;
    assert.throws(() => ops.removeItems(doc, ['FB-001'], { at: T, reason: 'x' }), /--force --confirm \(fixledger remove FB-001 --force --confirm\)/);
  });
  test('L4: only the address is masked, URL and path text before it stays', () => {
    const cases = {
      'Reset link https://app.example.com/reset?next=/home&user=ana.lee@example.com does nothing': 'Reset link https://app.example.com/reset?next=/home&user=a***@example.com does nothing',
      'looked for /tmp/proj/missing@example.com.txt': 'looked for /tmp/proj/m***@example.com.txt',
      'check http://@127.0.0.1 now': 'check http://@127.0.0.1 now',
      'Name:ana@example.com': 'Name:a***@example.com',
      'https://app.example.com/invite?from=cal.ito@example.com&to=dina.voss@example.com': 'https://app.example.com/invite?from=c***@example.com&to=d***@example.com',
      'ana&ben.lowe@example.com': 'a***@example.com',
      'dept/sales.lead@example.com': 'd***@example.com',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(maskEmails(from), to, from);
  });
  test('L4: a missing file keeps its path in the error', async () => {
    const dir = await project();
    const r = await cli(['add', 'missing@example.com.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /looked for \/.*\/m\*\*\*@example\.com\.txt/);
  });
  test('L5: --help and --version with --json print JSON', async () => {
    const dir = await project();
    for (const a of [['--help', '--json'], ['list', '--json', '--help'], ['add', '--help', '--json']]) assert.equal(typeof json(await cli(a, { cwd: dir })).help, 'string', a.join(' '));
    assert.match(json(await cli(['--version', '--json'], { cwd: dir })).version, /^\d+\.\d+\.\d+/);
    assert.match((await cli(['--version'], { cwd: dir })).out, /^\d+\.\d+\.\d+/);
  });
});

describe('L6: five more pasted layouts are warned about', () => {
  const warn = (text) => Number(parseList(text).warning?.match(/^(\d+)/)?.[1] ?? 0);
  test('WebVTT, JSON export, notes checklist, AI summary, month-first board', () => {
    const cases = {
      vtt: 'WEBVTT\n\n00:00:01.000 --> 00:00:04.500\n<v Mira Okafor>OK so quick debrief.</v>\n',
      json: '[\n  {\n    "id": 101,\n    "comment": "The total row is wrong",\n    "created_at": "2026-12-08T19:04:11Z"\n  }\n]\n',
      notes: '☑ Scores save when the app closes\n☐ Bonus column not in total\n',
      summary: 'Meeting summary for Tallyfold weekly sync (12/09/2026)\n\nQuick recap\nThe team reviewed feedback.\n\nNext steps\n- Ravi to look into the bonus bug.\n\nSummary\nScoring bugs\n',
      board: 'Ines Ward · Dec 10 · 9:14am\nThe bonus column is in the total.\nTheo Brandt · Dec 10 · 11:02am\nRematch works.\n',
    };
    for (const [k, t] of Object.entries(cases)) assert.ok(warn(t) >= 2, k);
    assert.equal(warn('- Add a dark mode\n- Summary of totals should be bigger\n'), 0);
  });
  test('the README list is generated from the patterns', () => {
    for (const [label] of PASTED_PATTERNS.slice(-9)) assert.ok(readme.includes(label), label);
  });
});

describe('L7: the guide has the two rules', () => {
  test('label boxes with sub-items; a summary that repeats a request', () => {
    const rules = RULES.replace(/\s+/g, ' ');
    assert.match(rules, /A box that is only a label, with indented sub-items under it/);
    assert.match(rules, /the sub-items are the lines and the label is only their context/);
    assert.match(rules, /A generated summary .* that states the same person's request twice is that request once: write it once/);
  });
});

describe('L8: no real-person-like name in history', () => {
  test('the current tree has none (history is checked by the rewrite)', () => {
    for (const f of fs.readdirSync(new URL('.', import.meta.url))) if (/\.js$/.test(f) && f !== 'round21.test.js') assert.doesNotMatch(fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'), /Dev\sPatel/, f);
  });
});
