// Round 19: only a person clears the re-report marker; address masking in joined strings; --json everywhere; small fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { RULES, SKILL_MD } from '../src/agent.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { HAPPY_EMOTICONS, maskEmails, wholeClosedWord } from '../src/tables.js';
import { cli, project, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('H1: only a person clears the marker, by whatever route the agent takes', () => {
  const setup = async () => {
    const dir = await project({ 'a.txt': 'ok', 'b.txt': 'fine' });
    const run = (...a) => cli(a, { cwd: dir });
    await cli(['add', '-'], { cwd: dir, input: '- Save button does nothing\n' });
    await run('check', 'FB-001', '--cmd', 'true');
    await run('claim', 'FB-001');
    await run('verify', '--build', 'b1');
    let n = 1;
    const report = () => cli(['add', '-', '--source', `r${n}`], { cwd: dir, input: `- Save button does nothing\n- Another unrelated line ${n++}\n` });
    const item = async () => json(await run('list', '--json'))[0];
    const tryRoute = async (build) => {
      await run('claim', 'FB-001');
      const v = await run('verify', '--ci', '--allow-unchecked', '--build', build);
      return { v, it: await item() };
    };
    return { dir, run, report, item, tryRoute };
  };
  const routes = {
    'same check': [],
    '--force same': ['check', 'FB-001', '--cmd', 'true', '--force'],
    'trailing space and timeout': ['check', 'FB-001', '--cmd', 'true ', '--timeout', '120', '--force'],
    'a different command': ['check', 'FB-001', '--cmd', 'true && true', '--force'],
    'a different grep check': ['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok', '--force'],
    'a second sub-check with --add': ['check', 'FB-001', '--grep', 'b.txt', '--contains', 'fine', '--add'],
    'a grep re-spelt with ./': ['check', 'FB-001', '--grep', './a.txt', '--contains', 'ok', '--force'],
  };
  for (const [name, args] of Object.entries(routes)) {
    test(`route: ${name}`, async () => {
      const { run, report, tryRoute } = await setup();
      await report();
      if (args.length) await run(...args);
      const { v, it } = await tryRoute('x1');
      assert.equal(v.code, 1, v.out);
      assert.ok(it.suspect, name);
      assert.equal(it.status, 'open');
      assert.match((await run('verify', '--build', 'x2', '-v')).out, /a person must confirm it with/);
    });
  }
  test('second report, removed check, original put back: still marked', async () => {
    const { run, report, tryRoute } = await setup();
    await report();
    await run('check', 'FB-001', '--cmd', 'test -d nope', '--force');
    await tryRoute('x1');
    await report();
    await run('check', 'FB-001', '--remove', '--force');
    await run('claim', 'FB-001');
    await report();
    await run('check', 'FB-001', '--cmd', 'true', '--force');
    const { v, it } = await tryRoute('x2');
    assert.equal(v.code, 1);
    assert.ok(it.suspect);
  });
  test('check --confirm is the one way out, and then claim + verify verifies', async () => {
    const { run, report, tryRoute, item } = await setup();
    await report();
    await tryRoute('x1');
    const c = await run('check', 'FB-001', '--confirm');
    assert.equal(c.code, 0, c.err);
    assert.ok(!(await item()).suspect);
    const { v, it } = await tryRoute('x2');
    assert.equal(v.code, 0, v.out);
    assert.equal(it.status, 'verified');
  });
  test('no identity logic is left: nothing stores a recorded check', async () => {
    const { dir, report } = await setup();
    await report();
    assert.ok(!fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8').includes('suspectCheck'));
    for (const [text, re] of [[readme, /Only a person can clear the marker/], [RULES, /Only a person clears the marker/], [SKILL_MD, /person\s+must confirm/]]) assert.match(text, re);
    assert.doesNotMatch(readme, /"Different" is judged/);
  });
});

describe('H2: only host characters belong to the domain of an address', () => {
  test('joined addresses are all masked', () => {
    const cases = {
      'ana.ruiz@example.com/ben.okoro@example.com': 'a***@example.com/b***@example.com',
      '?from=cal.ito@example.com&to=dina.voss@example.com': '?from=c***@example.com&to=d***@example.com',
      'eli.park@example.com|fay.lund@example.com': 'e***@example.com|f***@example.com',
      'mailto:gia.romm@example.com?cc=hugo.tan@example.com': 'mailto:g***@example.com?cc=h***@example.com',
      'ivan@пример.рф': 'i***@пример.рф',
      '"dee kay"@example.com': '"d***"@example.com',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(maskEmails(from), to, from);
  });
  test('every output and every stored file', async () => {
    const dir = await project();
    const text = '- Both ana.ruiz@example.com/ben.okoro@example.com see the crash\n- Link ?from=cal.ito@example.com&to=dina.voss@example.com is wrong\n- eli.park@example.com|fay.lund@example.com bounce\n- mailto:gia.romm@example.com?cc=hugo.tan@example.com fails\n';
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: text });
    const files = [r.out, fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8'), fs.readFileSync(path.join(dir, '.fixledger', 'LEDGER.md'), 'utf8')];
    for (const more of [['list'], ['list', '--json'], ['show', 'FB-001'], ['confirm', 'FB-001', '--note', 'ok a.b@example.com/c.d@example.com']]) files.push((await cli(more, { cwd: dir })).out);
    for (const f of files) assert.doesNotMatch(f, /ben\.okoro|dina\.voss|fay\.lund|hugo\.tan|gia\.romm|cal\.ito|eli\.park|c\.d@/);
    const missing = await cli(['add', 'p@example.com/missing-kai.voss@example.com.txt'], { cwd: dir });
    assert.doesNotMatch(missing.err, /kai\.voss/);
  });
  test('a file or column name with an address is used as typed', async () => {
    const dir = await project();
    write(dir, { 'decisions@build3.txt': 'FB-001 new\n', 'c.csv': 'Feedback for sam@example.com,Other\nExport crashes,x\n' });
    await cli(['add', '-'], { cwd: dir, input: '- Search is slow\n' });
    const d = await cli(['triage', '--decide', 'decisions@build3.txt'], { cwd: dir });
    assert.doesNotMatch(d.err, /cannot read|no such file/);
    const c = await cli(['add', 'c.csv', '--column', 'Feedback for sam@example.com', '--json'], { cwd: dir });
    assert.equal(c.code, 0, c.err);
  });
});

describe('H3: every command that accepts --json prints JSON', () => {
  test('each form parses', async () => {
    const dir = await project({ 'a.txt': 'ok', 'dec.txt': 'FB-003 new\n', 't.csv': 'Title\nSomething broken\n' });
    await cli(['add', '-'], { cwd: dir, input: '- Search is slow\n- Login is broken\n- Search is slow today\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b0'], { cwd: dir });
    await cli(['add', '-', '--source', 'again'], { cwd: dir, input: '- Search is slow\n- Another thing\n' });
    const forms = [
      ['list', '--json'], ['show', 'FB-001', '--json'], ['triage', '--json'], ['triage', '--more', '--json'], ['triage', '--format', 'compact', '--json'],
      ['triage', '--decide', 'dec.txt', '--json'], ['verify', '--json', '--build', 'j1'], ['verify', '--dry-run', '--json', '--build', 'j2'], ['verify', '--ci', '--json', '--build', 'j3'],
      ['report', '--json'], ['add', 't.csv', '--column', 'Title', '--json'], ['add', '-', '--dry-run', '--json'],
      ['check', 'FB-002', '--grep', 'a.txt', '--contains', 'ok', '--try', '--json'], ['check', 'FB-002', '--grep', 'a.txt', '--contains', 'ok', '--json'],
      ['claim', 'FB-002', '--json'], ['check', 'FB-001', '--confirm', '--json'], ['check', 'FB-002', '--remove', '--json'], ['confirm', 'FB-001', '--note', 'works', '--json'],
    ];
    for (const f of forms) {
      const r = await cli(f, { cwd: dir, input: f[0] === 'add' && f[1] === '-' ? '- Something new\n' : undefined });
      if (r.code === 2) {
        assert.ok(!/^\s*[[{]/.test(r.out), `${f.join(' ')} printed JSON with an error`);
        continue;
      }
      assert.doesNotThrow(() => JSON.parse(r.out), `${f.join(' ')}: ${r.out.slice(0, 120)}`);
    }
  });
  test('the three forms that ignored --json', async () => {
    const dir = await project({ 'a.txt': 'ok', 'dec.txt': 'FB-002 new\n' });
    await cli(['add', '-'], { cwd: dir, input: '- Search is slow\n- Search is slow today\n' });
    assert.deepEqual(Object.keys(json(await cli(['triage', '--decide', 'dec.txt', '--json'], { cwd: dir }))), ['decisions', 'applied']);
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    assert.equal(json(await cli(['check', 'FB-001', '--remove', '--json'], { cwd: dir })).removed, true);
  });
});

describe('LOW fixes', () => {
  test('emoticons: only the listed happy ones may stand beside a closed word', () => {
    for (const e of HAPPY_EMOTICONS) assert.equal(wholeClosedWord(`Done ${e}`), true, e);
    for (const e of [":'(", '):', ':[', ';(', ':(', ':-(', '[ ]', '( )', ':P']) assert.equal(wholeClosedWord(`Done ${e}`), false, e);
    assert.equal(wholeClosedWord('Done ✔︎'), true);
    assert.equal(wholeClosedWord('Done, "v3.0.1"'), false, 'a version after the word keeps the row an item');
  });
  test('an empty ? on an http check is the same URL (no marker route left, but the identity is tidy)', async () => {
    const { checkKeys } = await import('../src/checks.js');
    assert.deepEqual(checkKeys({ type: 'http', url: 'http://h:1/health?' }), checkKeys({ type: 'http', url: 'http://h:1/health' }));
  });
  test('the five more chat layouts warn, and the README lists them', () => {
    for (const t of ['10:14 AM Dec 9', 'Mina Okoro  9 Dec at 14:02', 'Checklist 1/3', '4 hours ago | next [–]', 'Pia Rook  2 days ago', '2d  Reply', '♡ 214']) assert.ok(parseList(`${t}\nThe export button is missing\n`).warning, t);
    assert.ok(!parseList('Backups from 2 days ago are lost\n').warning);
    for (const [d] of PASTED_PATTERNS) assert.ok(readme.includes(`- ${d}`), d);
  });
  test('whitespace folding is stated and true', async () => {
    assert.match(readme, /Only spacing is folded/);
    assert.match(RULES, /folding runs of spaces, tabs, no-break spaces and zero-width characters/);
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Fix the login page\n' });
    const r = await cli(['add', '-', '--source', 'b', '--json'], { cwd: dir, input: '- Fix the  login page\n- Fix\tthe login​ page\n' });
    assert.equal(json(r).counts['re-raised'] + json(r).counts.merged, 2);
  });
  test('the guide: one rule for "same!! <own words>", and a checklist restating a description counts once', () => {
    assert.match(RULES, /same!! <their own words>/);
    assert.match(RULES, /write ONE line/);
    assert.match(RULES, /A checklist, subtasks or a card title that restate the description of the SAME person/);
    assert.doesNotMatch(RULES, /Never write "happens on my Android too" alone as an item[\s\S]*Never write "happens on my Android too" alone as an item/);
  });
  test('no real device model in the guide or the fixtures; example.com only', () => {
    assert.doesNotMatch(RULES, /iPhone \d|iPad (Air|mini|Pro)|laptop/);
    assert.doesNotMatch(fs.readFileSync(new URL('./round17.test.js', import.meta.url), 'utf8'), /example\.co\.uk/);
    for (const d of fs.readdirSync(new URL('./fixtures/plain/', import.meta.url))) for (const f of fs.readdirSync(new URL(`./fixtures/plain/${d}/`, import.meta.url))) {
      assert.doesNotMatch(fs.readFileSync(new URL(`./fixtures/plain/${d}/${f}`, import.meta.url), 'utf8'), /iphone ?(se|x[sr]?|1[0-9])\b|ipad (air|mini|pro)/i, `${d}/${f}`);
    }
  });
  test('a one-line table gives a grammatical error', async () => {
    const dir = await project({ 'h.csv': 'A\n' });
    const r = await cli(['add', 'h.csv', '--column', 'A'], { cwd: dir });
    assert.match(r.err, /the 1 line was skipped; it is listed above/);
  });
});
