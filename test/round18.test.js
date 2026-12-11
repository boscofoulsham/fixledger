// Round 18: allow-listed status marks, the union of recorded checks, URL and path identity, per-line escapes, small fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { checkKeys } from '../src/checks.js';
import { parseList, parseTable, PASTED_PATTERNS } from '../src/parser.js';
import { POSITIVE_MARKS, closedRule, maskEmails, wholeClosedWord } from '../src/tables.js';
import { cli, project, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: only an allow-list of marks may stand beside a closed word', () => {
  test('every allowed mark closes, with skin tones', () => {
    for (const m of [...POSITIVE_MARKS, '✔️', '\u{1f44d}\u{1f3fd}']) assert.equal(wholeClosedWord(`Done ${m}`), true, m);
  });
  test('any other emoji or symbol keeps the row an item', () => {
    for (const m of ['❓', '❔', '⁉️', '❎', '❌', '😭', '😔', '😟', '😕', '😩', '🔴', '🚧', '⚠️', '🛑', '🙅', '🇬🇧', '✗', '✘', '👎', '⭐', '→', '©', ':(']) assert.equal(wholeClosedWord(`Done ${m}`), false, m);
  });
  test('the rule text is built from the allow-list and says so', () => {
    const rule = closedRule();
    for (const m of POSITIVE_MARKS) assert.ok(rule.includes(m), m);
    assert.match(rule, /any other emoji or symbol/);
    assert.ok(readme.includes(rule));
  });
  test('through add: the reviewer rows are items, none is lost', async () => {
    const dir = await project();
    write(dir, { 't.csv': 'Title,Status\nDark mode for the score viewer,Done ❓\nExport to PDF,Done ❎\nShare sheet is empty,Done 😭\nSearch is slow,Done ✅\n' });
    const r = json(await cli(['add', 't.csv', '--column', 'Title', '--status-column', 'Status', '--json'], { cwd: dir }));
    assert.equal(r.outcomes.length, 3);
  });
  test('fail closed: no date, time or version after the word closes a row', () => {
    for (const c of ['Done as of 8 Dec', 'Done 8 Dec 26', 'Done 1/2', 'Done 2/3', 'Done 50.5', 'Done Dec. 8 26']) assert.equal(wholeClosedWord(c), false, c);
    for (const c of ['Done 8/12', 'Done 12/8/26', 'Fixed in 1.4 (57)', 'Done 1.3.0']) assert.equal(wholeClosedWord(c), false, c);
  });
});

describe('H2 (superseded in round 19: only a person clears the marker)', () => {
  const setup = async () => {
    const dir = await project({ 'a.txt': 'ok' });
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    let n = 1;
    const report = () => cli(['add', '-', '--source', `r${n}`], { cwd: dir, input: `- Save button does nothing\n- Another unrelated line ${n++}\n` });
    const item = async () => json(await run('list', '--json'))[0];
    const again = async (build) => {
      await run('claim', 'FB-001');
      const v = await run('verify', '--ci', '--allow-unchecked', '--build', build);
      return { v, it: await item() };
    };
    return { dir, run, report, item, again };
  };
  test('R2: A, report, B fails, report again, A put back: still marked', async () => {
    const { run, report, again } = await setup();
    await report();
    await run('check', 'FB-001', '--cmd', 'test -d nope', '--force');
    await again('x1');
    await report();
    await run('check', 'FB-001', '--cmd', 'true', '--force');
    const { v, it } = await again('x2');
    assert.equal(v.code, 1, v.out);
    assert.ok(it.suspect);
    assert.notEqual(it.status, 'verified');
  });
  test('R3: B passes first, a second report, then A: still marked', async () => {
    const { run, report, again } = await setup();
    await report();
    await run('check', 'FB-001', '--cmd', 'true && true', '--force');
    const first = await again('x1');
    assert.ok(first.it.suspect);
    await report();
    await run('check', 'FB-001', '--cmd', 'true', '--force');
    const { it } = await again('x2');
    assert.ok(it.suspect || it.status !== 'verified');
  });
  test('R4: check removed, claimed without one, second report, A back: still marked', async () => {
    const { run, report, again } = await setup();
    await report();
    await run('check', 'FB-001', '--remove', '--force');
    await run('claim', 'FB-001');
    await report();
    await run('check', 'FB-001', '--cmd', 'true', '--force');
    const { v, it } = await again('x3');
    assert.equal(v.code, 1, v.out);
    assert.ok(it.suspect);
  });
  test('a check outside everything recorded does not clear it; a person does', async () => {
    const { run, report, again } = await setup();
    await report();
    await run('check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok', '--force');
    const { it } = await again('x4');
    assert.ok(it.suspect);
    assert.equal(it.status, 'open');
    assert.equal((await run('check', 'FB-001', '--confirm')).code, 0);
  });
});

describe('H3: URLs, paths and routes are compared as what they request', () => {
  const same = (a, b) => assert.deepEqual(checkKeys(a), checkKeys(b), JSON.stringify([a, b]));
  const differ = (a, b) => assert.notDeepEqual(checkKeys(a), checkKeys(b), JSON.stringify([a, b]));
  test('http', () => {
    same({ type: 'http', url: 'http://127.0.0.1:8080' }, { type: 'http', url: 'http://127.0.0.1:8080/' });
    same({ type: 'http', url: 'http://127.0.0.1:8080/health' }, { type: 'http', url: 'HTTP://127.0.0.1:8080/health' });
    same({ type: 'http', url: 'http://Example.com:80/a/' }, { type: 'http', url: 'http://example.com/a' });
    same({ type: 'http', url: 'http://x/%7Efoo' }, { type: 'http', url: 'http://x/~foo' });
    differ({ type: 'http', url: 'http://x/a?b=1' }, { type: 'http', url: 'http://x/a' });
    differ({ type: 'http', url: 'http://x:8080/a' }, { type: 'http', url: 'http://x:8081/a' });
  });
  test('grep and screensweep', () => {
    same({ type: 'grep', glob: 'src/./App.tsx', contains: 'a' }, { type: 'grep', glob: 'src/App.tsx', contains: 'a' });
    same({ type: 'grep', glob: 'src//x/../App.tsx/', contains: 'a' }, { type: 'grep', glob: './src/App.tsx', contains: 'a' });
    same({ type: 'screensweep', route: '/settings/', textVisible: 'a' }, { type: 'screensweep', route: '/settings', textVisible: 'a' });
    differ({ type: 'screensweep', route: '/settings', textVisible: 'a' }, { type: 'screensweep', route: '/other', textVisible: 'a' });
  });
});

describe('H4: escape sequences are removed per line, never whole lines', () => {
  test('an unterminated OSC on one line and a BEL on a later line lose nothing', async () => {
    const text = '- First request \u001b]0;title\n- Second request\n- Third request \u0007 tail\n- Fourth request\n';
    const p = parseList(text);
    assert.deepEqual(p.items.map((i) => i.text), ['First request ]0;title', 'Second request', 'Third request tail', 'Fourth request']);
    assert.ok(p.items.every((i) => ![...i.text].some((c) => c.charCodeAt(0) < 9 || c === '\u001b')));
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: text });
    assert.equal(r.code, 0, r.err);
    const md = fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8');
    for (const w of ['Second request', 'Third request']) assert.ok(md.includes(w), w);
  });
  test('an OSC 8 hyperlink opened on one line and closed on a third keeps every line', () => {
    const p = parseList('- First \u001b]8;;http://x\u001b\\done\n- Second\n- Third \u001b]8;;\u001b\\ end\n');
    assert.equal(p.items.length, 3);
  });
  test('a complete sequence inside a line is removed whole', () => {
    assert.deepEqual(parseList('- \u001b[31mred\u001b[0m \u001b]0;t\u0007button\n').items.map((i) => i.text), ['red button']);
  });
});

describe('LOW fixes', () => {
  test('a duplicated --column does not double the raise', async () => {
    const dir = await project();
    write(dir, { 't.csv': 'Title\nExport crashes\n' });
    const r = json(await cli(['add', 't.csv', '--column', 'Title', '--column', 'title', '--json'], { cwd: dir }));
    assert.equal(r.counts.added, 1);
    assert.equal(r.counts.merged, 0);
    assert.ok(parseTable('Title\nx\n', { columns: ['Title', 'title'] }).items.length === 1);
  });
  test('U+2028, U+2029, VT, FF and NEL are line breaks in a plain list', () => {
    for (const sep of [' ', ' ', '\u000b', '\u000c', '\u0085']) assert.deepEqual(parseList(`First request${sep}Second request\n`).items.map((i) => i.text), ['First request', 'Second request'], JSON.stringify(sep));
  });
  test('single-label and small at-sign addresses are masked', () => {
    assert.equal(maskEmails('mail dev@localhost now'), 'mail d***@localhost now');
    assert.equal(maskEmails('kim﹫example.com'), 'k***﹫example.com');
    assert.equal(maskEmails('a@b.example'), 'a***@b.example');
  });
  test('a quoted local part in list --json parses (kills the mask-after-serialise mutant)', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: 'Reply to "dee kay"@example.com please\n' });
    const r = await cli(['list', '--json'], { cwd: dir });
    const items = json(r);
    assert.match(items[0].text, /"d\*\*\*"@example\.com/);
  });
  test('Zoom, Telegram and Mastodon copies warn, and the README lists them', () => {
    for (const t of ['10:02:15 From  Pia Rook  to  Everyone:', 'Pia Rook, [9 Dec 2026 at 21:14]:', '2h · Reply · Boost', '45m · 2 boosts']) assert.ok(parseList(`${t}\nThe export button is missing\n`).warning, t);
    for (const [d] of PASTED_PATTERNS) assert.ok(readme.includes(`- ${d}`), d);
  });
  test('"all 1 line were skipped" is grammatical', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '---\n' });
    assert.equal(r.code, 2);
    assert.doesNotMatch(r.err, /all 1 line were/);
    assert.match(r.err, /the 1 line was skipped/);
  });
  test('the template sentence says three or more lines; the guide has the new cases; fixtures name no country', () => {
    assert.match(readme, /Three or more lines that follow one template/);
    assert.match(RULES, /Show more/);
    assert.match(RULES, /observer's note/);
    assert.match(RULES, /same here, and it also wipes/);
    assert.match(readme, /`\(reported\)` is the same marker spelled out/);
    for (const f of fs.readdirSync(new URL('./fixtures/plain/b4/', import.meta.url))) assert.doesNotMatch(fs.readFileSync(new URL(`./fixtures/plain/b4/${f}`, import.meta.url), 'utf8'), /\bUK\b|\bFrance\b/);
  });
});
