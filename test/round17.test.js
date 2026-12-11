// Round 17: JSON built from masked values, check identity for every type, in-paste rule, status-cell forms, address shapes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { checkKeys } from '../src/checks.js';
import { IN_PASTE_COMMON, IN_PASTE_SCORE, inPasteRule } from '../src/ops.js';
import { parseList } from '../src/parser.js';
import { DATE_FORMS, closedRule, maskEmails, wholeClosedWord } from '../src/tables.js';
import { cli, project, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: --json is valid and masked after tabs, newlines and quotes', () => {
  test('a TSV reporter column and a CSV cell with a line break', async () => {
    const dir = await project();
    write(dir, { 't.tsv': 'Title\tReporter\nExport crashes (iPad)\tana.vale@example.com\nShare sheet is empty\t"say\\\tcara.lin@example.com"\n', 'c.csv': 'Title\n"Share sheet is blank (iOS)\ncara.lin@example.com"\n"Quote ""x"" then\tdan.ford@example.com"\n' });
    for (const args of [['add', 't.tsv', '--column', 'Title', '--json'], ['add', 'c.csv', '--column', 'Title', '--json']]) {
      const r = await cli(args, { cwd: dir });
      assert.equal(r.code, 0, r.err);
      assert.doesNotThrow(() => json(r), args.join(' '));
      assert.ok(!/ana\.vale|cara\.lin|dan\.ford/.test(r.out));
    }
    for (const args of [['list', '--json'], ['show', 'FB-003', '--json'], ['triage', '--json'], ['verify', '--json', '--build', 'b1'], ['report', '--json']]) {
      const r = await cli(args, { cwd: dir });
      assert.doesNotThrow(() => json(r), `${args.join(' ')}: ${r.out.slice(0, 200)}`);
      assert.ok(!/ana\.vale|cara\.lin|dan\.ford/.test(r.out), args.join(' '));
    }
    const items = json(await cli(['list', '--json'], { cwd: dir }));
    assert.ok(items.every((i) => !/@/.test(i.text) || /\*\*\*@/.test(i.text)));
  });
  test('a masked address keeps its first letter in the JSON text after a tab', async () => {
    const dir = await project();
    write(dir, { 'k.csv': 'Title\n"Export crashes\tkay.lin@example.com when saving"\n' });
    await cli(['add', 'k.csv', '--column', 'Title'], { cwd: dir });
    const r = await cli(['list', '--json'], { cwd: dir });
    assert.match(r.out, /crashes(?:\\t| )k\*\*\*@example\.com/);
    assert.doesNotThrow(() => json(r));
  });
});

describe('H2: check identity ignores spelling, for every type', () => {
  const same = (a, b) => assert.deepEqual(checkKeys(a), checkKeys(b), JSON.stringify([a, b]));
  const differ = (a, b) => assert.notDeepEqual(checkKeys(a), checkKeys(b), JSON.stringify([a, b]));
  test('http: explicit default status, trailing space, timeout', () => {
    same({ type: 'http', url: 'http://localhost:3000/health' }, { type: 'http', url: 'http://localhost:3000/health', expectStatus: 200 });
    same({ type: 'http', url: 'http://localhost:3000/health' }, { type: 'http', url: ' http://localhost:3000/health ', expectStatus: '200', timeout: 10 });
    same({ type: 'http', url: 'http://x/y', bodyContains: ['a', 'b'] }, { type: 'http', url: 'http://x/y', bodyContains: ['b', ' a'] });
    differ({ type: 'http', url: 'http://x/y' }, { type: 'http', url: 'http://x/y', expectStatus: 201 });
  });
  test('grep: ./ prefix, default flags spelled out, extra spaces', () => {
    same({ type: 'grep', glob: 'src/App.tsx', contains: 'Save' }, { type: 'grep', glob: './src/App.tsx', contains: ' Save ', regex: false, ignoreCase: false, all: false, allowNoFiles: false });
    same({ type: 'grep', glob: 'src/**/*.tsx', contains: 'a  b' }, { type: 'grep', glob: './/src//**/*.tsx', contains: 'a b' });
    differ({ type: 'grep', glob: 'src/App.tsx', contains: 'Save' }, { type: 'grep', glob: 'src/App.tsx', contains: 'Save', regex: true });
    differ({ type: 'grep', glob: 'src/App.tsx', contains: 'Save' }, { type: 'grep', glob: 'src/Other.tsx', contains: 'Save' });
  });
  test('screensweep: the default report path spelled out', () => {
    same({ type: 'screensweep', route: '/', textVisible: 'Save' }, { type: 'screensweep', route: ' / ', textVisible: 'Save', report: './.screensweep/report.json', anyState: false, allowUnknownId: false });
    differ({ type: 'screensweep', route: '/', textVisible: 'Save' }, { type: 'screensweep', route: '/', textVisible: 'Save', report: 'other/report.json' });
  });
  test('through the CLI: a re-saved grep check with ./ and explicit flags keeps the marker', async () => {
    const dir = await project({ 'src/App.tsx': 'Save' });
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--grep', 'src/App.tsx', '--contains', 'Save');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Save button does nothing\n- Other thing here\n' });
    for (const extra of [['--grep', './src/App.tsx', '--contains', 'Save'], ['--grep', 'src/App.tsx', '--contains', ' Save ']]) {
      await run('check', 'FB-001', ...extra, '--force');
      await run('claim', 'FB-001');
      const v = await run('verify', '--ci', '--allow-unchecked', '--build', 'b3');
      assert.equal(v.code, 1, v.out);
      assert.ok(json(await run('list', '--json'))[0].suspect, extra.join(' '));
    }
  });
});

describe('H3 and M1: the in-paste rule counts words in the paste only', () => {
  const add = async (dir, text) => json(await cli(['add', '-', '--json'], { cwd: dir, input: text })).outcomes;
  test('a true repeat is offered even when the ledger already uses the word', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'Widget text is cut off\n' });
    const o = await add(dir, 'Moon phase icon is upside down\nWould love a widget\nPlease add a widget for my desktop\n');
    const third = o.find((x) => /desktop/.test(x.text));
    assert.ok(third.candidates.some((c) => /earlier in this list/.test(c.why) && c.id === 'FB-003'), JSON.stringify(third.candidates));
  });
  test('identical lines count once: a reworded third mention is offered', async () => {
    const dir = await project();
    const o = await add(dir, 'The firing timer stops when the phone locks\nThe firing timer stops when the phone locks\nFiring timer stops whenever the screen locks\nCan we have dark mode\n');
    const third = o.find((x) => /whenever/.test(x.text));
    assert.equal(third.action, 'needs-triage', JSON.stringify(o));
  });
  test('common words and a single weak word do not pair lines', async () => {
    const dir = await project();
    const o = await add(dir, "Search can't find glazes by colour\nCan't edit a firing after I save it\nRecipe percentages don't add up\nExport the date column\nThe date picker is wrong\nThe number field is small\nPhone number is rejected\n");
    assert.ok(o.every((x) => x.action === 'added'), JSON.stringify(o.map((x) => [x.text, x.action])));
    for (const w of ['cant', 'number', 'field', 'date', 'page', 'button', 'screen', 'app']) assert.ok(IN_PASTE_COMMON.has(w), w);
  });
  test('a pointer line needs only the shared word', async () => {
    const dir = await project();
    const o = await add(dir, 'HEIC photos do not upload\nThe map is blank\n+1 to the HEIC thing\n');
    assert.equal(o[2].action, 'needs-triage');
  });
  test('the README prints the rule from the code', () => {
    assert.ok(readme.includes(inPasteRule()));
    assert.match(inPasteRule(), new RegExp(`score is at least ${IN_PASTE_SCORE}`));
    assert.match(inPasteRule(), /never over the ledger/);
  });
});

describe('H4: the status-cell forms', () => {
  const closed = ['Done 2pm', 'Done Tue 8 Dec', 'Fixed in 1.4 (57)', "Done 8 Dec '26", 'Done 2026-12-08T10:42Z', 'Done 2026-12-08T10:42:11+01:00', 'Done — 8 Dec', 'Done – 8 Dec', 'Done - 8 Dec', 'Done 8. Dec', 'Done, Tue, 8 Dec 2026', 'Fixed in v2', 'Fixed in 1.4 (57)', 'Fixed since 2.1', 'Done 8 Dec 2026 10:42', "Won't-fix", 'Wont_fix'];
  test('each listed and extra form closes the row', () => {
    for (const c of closed) assert.equal(wholeClosedWord(c), true, c);
    for (const f of DATE_FORMS) assert.equal(wholeClosedWord(`Done ${f}`), true, f);
  });
  test('anything else keeps it an item: other times, build words, marks that mean not done', () => {
    for (const c of ['Done 14h00', 'Fixed in build 57', 'Fixed in version 1.4', 'Done 12', 'Done Tue', 'Done ❌', 'Done 👎', 'Done :(', 'Done ✗', 'Done?']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('the sentence lists every form and says the rest are flagged, in README and the guide', () => {
    const rule = closedRule();
    for (const f of DATE_FORMS) assert.ok(rule.includes(f), f);
    assert.match(rule, /keeps the row an item/);
    assert.ok(readme.includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
  });
});

describe('H5: any local@domain shape is masked', () => {
  test('unicode, quoted, plus tags, sub-domains, IP literals, full-width at sign, paths', () => {
    const cases = {
      'ivan@пример.рф': 'i***@пример.рф',
      '"dee kay"@example.com': '"d***"@example.com',
      'a+tag@mail.sub.example.com': 'a***@mail.sub.example.com',
      'x@[192.168.0.1]': 'x***@[192.168.0.1]',
      'zoë@exämple.com': 'z***@exämple.com',
      'dan＠example.com': 'd***＠example.com',
      'C:\\Users\\cara.lin@example.com': 'C:\\Users\\c***@example.com',
      'ana@xn--p1ai.xn--p1ai': 'a***@xn--p1ai.xn--p1ai',
      'a***@example.com': 'a***@example.com',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(maskEmails(`see ${from} now`), `see ${to} now`, from);
    assert.equal(maskEmails('no @mention here'), 'no @mention here');
  });
  test('stored and printed masked', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: 'Contact ivan@пример.рф about the crash\nReply to "dee kay"@example.com please\n' });
    assert.ok(!/ivan@|dee kay/.test(r.out));
    assert.ok(!/ivan@|dee kay/.test(fs.readFileSync(`${dir}/.fixledger/ledger.json`, 'utf8')));
  });
});

describe('LOW: more pasted layouts warn', () => {
  test('Intercom, Android Messages, Figma and forum copies', () => {
    for (const t of ['Wren Abara · 9 Dec 10:02', '12:41 PM', 'You: ok', '#12 Bea Lund · 2d', 'Reply · Resolve', '▲ 14 ▼']) assert.ok(parseList(`${t}\nThe export button is missing\n`).warning, t);
    assert.ok(!parseList('Make the timer faster\nThe 12:41 train timetable is wrong\n').warning);
  });
  test('the guide names the three cases', () => {
    assert.match(RULES, /happens on my Android too/);
    assert.match(RULES, /marked "Resolved"/);
    assert.match(RULES, /Vote counts/);
  });
});
