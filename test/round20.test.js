// Round 20: the re-report marker survives every command; the "+1, and <new>" rule; address shapes; JSON errors; pasted layouts; escapes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { parseList, PASTED_PATTERNS } from '../src/parser.js';
import { maskEmails } from '../src/tables.js';
import { cli, project } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

// FB-001 verified, then reported again and verified once more: open*. FB-002 open, FB-003 verified.
const base = async () => {
  const dir = await project({ 'l.txt': '- Save button does nothing\n- Add a dark mode\n- Footer year is wrong\n', 'r.txt': '- Save button does nothing\n' });
  const run = (...a) => cli(a, { cwd: dir });
  await run('add', 'l.txt');
  await run('check', 'FB-001', '--cmd', 'true');
  await run('check', 'FB-003', '--cmd', 'true');
  await run('claim', 'FB-001', 'FB-003');
  await run('verify', '--build', 'b1');
  await run('add', 'r.txt');
  await run('verify', '--build', 'b2');
  return { dir, run };
};
const listOf = async (run) => json(await run('list', '--json'));
const marked = (list) => list.filter((i) => i.suspect || i.reported).map((i) => i.id);

describe('H1: no command takes the marker away from a person', () => {
  test('the base state is open* and verify --ci fails', async () => {
    const { run } = await base();
    const one = (await listOf(run)).find((i) => i.id === 'FB-001');
    assert.equal(one.status, 'open');
    assert.ok(one.suspect);
    assert.equal((await run('verify', '--ci')).code, 1);
  });
  // every command an agent could run; each must leave a marker somewhere or be refused (rc 2)
  const routes = {
    'check --force same': ['check', 'FB-001', '--cmd', 'true', '--force'],
    'check --force other': ['check', 'FB-001', '--cmd', 'test 1 -eq 1', '--force'],
    'check --add': ['check', 'FB-001', '--add', '--cmd', 'true && true'],
    'check --remove, then new check': [['check', 'FB-001', '--remove'], ['check', 'FB-001', '--cmd', ':']],
    'verify --only': ['verify', '--only', 'FB-001'],
    reopen: ['reopen', 'FB-001'],
    'wontfix, then reopen': [['wontfix', 'FB-001', '--reason', 'x'], ['reopen', 'FB-001']],
    supersede: ['supersede', 'FB-002', 'FB-001'],
    withdraw: ['withdraw', 'FB-001', '--quote', 'never mind that'],
    wontfix: ['wontfix', 'FB-001', '--reason', 'agent says done'],
    'link into an open item': ['link', 'FB-001', 'FB-002', '--force'],
    'link into a verified item': ['link', 'FB-001', 'FB-003', '--force'],
    'link, then check and claim the target': [['link', 'FB-001', 'FB-002', '--force'], ['check', 'FB-002', '--cmd', 'true'], ['claim', 'FB-002']],
    'split by wording': ['split', 'FB-001', 'Save button does nothing'],
    'remove': ['remove', 'FB-001'],
    'remove --force': ['remove', 'FB-001', '--force'],
    new: ['new', 'FB-001'],
    confirm: ['confirm', 'FB-001', '--note', 'works now'],
    'add again': ['add', 'r.txt', '--reimport'],
    'claim with a note': ['claim', 'FB-001', '--note', 'a person confirmed it'],
    'check --try': ['check', 'FB-001', '--try', '--cmd', 'true'],
    'verify twice with one build name': [['verify', '--build', 'b'], ['verify', '--build', 'b']],
    'verify --ci --allow-skips': ['verify', '--ci', '--allow-skips', '--allow-unchecked'],
    'init --force': ['init', '--force'],
    'init --agent --force': ['init', '--agent', '--force'],
  };
  for (const [name, spec] of Object.entries(routes)) {
    test(`route: ${name}`, async () => {
      const { dir, run } = await base();
      for (const a of Array.isArray(spec[0]) ? spec : [spec]) await run(...a);
      await run('claim', 'FB-001');
      await run('claim', 'FB-002');
      await run('verify', '--build', 'after');
      const list = await listOf(run);
      // some item still carries the marker (the command either left it alone, moved it or was refused)
      assert.ok(marked(list).length > 0, `${name}: a marker survives (${JSON.stringify(list.map((i) => [i.id, i.status, i.suspect, i.reported]))}) in ${dir}`);
    });
  }
  test('a person can pass --confirm for supersede, withdraw, wontfix and remove', async () => {
    for (const cmd of [['supersede', 'FB-002', 'FB-001'], ['withdraw', 'FB-001', '--quote', 'never mind that'], ['wontfix', 'FB-001', '--reason', 'x'], ['remove', 'FB-001', '--force']]) {
      const { run } = await base();
      const refused = await run(...cmd);
      assert.equal(refused.code, 2, cmd.join(' '));
      assert.match(refused.err, /marked \*.*only a person may.*--confirm/s);
      const ok = await run(...cmd, '--confirm');
      assert.equal(ok.code, 0, `${cmd.join(' ')}: ${ok.err}`);
    }
  });
  test('help and README say agents never pass --confirm', async () => {
    const { run } = await base();
    for (const c of ['supersede', 'withdraw', 'wontfix', 'remove']) assert.match((await run(c, '--help')).out, /--confirm/, c);
    assert.match(readme, /agents never pass it/);
    assert.match(RULES, /never\s+pass it/);
  });
  test('link carries the marker to the target, and verify --ci keeps failing', async () => {
    const { run } = await base();
    assert.equal((await run('link', 'FB-001', 'FB-002', '--force')).code, 0);
    await run('check', 'FB-002', '--cmd', 'true');
    await run('claim', 'FB-002');
    await run('verify', '--build', 'x');
    const two = (await listOf(run)).find((i) => i.id === 'FB-002');
    assert.ok(two.suspect, 'FB-002 is open*');
    assert.equal(two.status, 'open');
    assert.equal((await run('verify', '--ci')).code, 1);
    assert.equal((await run('check', 'FB-002', '--confirm')).code, 0);
  });
  test('link into a verified target marks it regressed, not verified', async () => {
    const { run } = await base();
    await run('link', 'FB-001', 'FB-003', '--force');
    const three = (await listOf(run)).find((i) => i.id === 'FB-003');
    assert.ok(three.reported || three.suspect);
  });
  test('split keeps the marker on both items, by event and by wording', async () => {
    for (const how of ['event', 'wording']) {
      const { run } = await base();
      const shown = json(await run('show', 'FB-001', '--json'));
      const no = shown.history.filter((h) => h.event === 're-raised').at(-1).no;
      const r = how === 'event' ? await run('split', 'FB-001', '--event', String(no)) : await run('split', 'FB-001', 'Save button does nothing');
      assert.equal(r.code, 0, r.err);
      const list = await listOf(run);
      assert.deepEqual(marked(list).sort(), ['FB-001', 'FB-004'], how);
      assert.equal((await run('verify', '--ci', '--allow-unchecked')).code, 1);
    }
  });
  test('triage --decide: remove, supersedes, withdraws and link keep or refuse', async () => {
    for (const line of ['FB-001 remove force', 'FB-002 supersedes FB-001', 'FB-002 withdraws FB-001']) {
      const { dir, run } = await base();
      fs.writeFileSync(`${dir}/d.txt`, `${line}\n`);
      const r = await run('triage', '--decide', 'd.txt');
      assert.equal(r.code, 2, line);
      assert.equal(marked(await listOf(run)).includes('FB-001'), true);
    }
    const { dir, run } = await base();
    fs.writeFileSync(`${dir}/d.txt`, 'FB-001 link FB-002\n');
    await run('triage', '--decide', 'd.txt');
    const list = await listOf(run);
    assert.ok(marked(list).length > 0 || list.every((i) => i.id !== 'FB-001'));
  });
  test('show and LEDGER.md say only a person clears the mark', async () => {
    const { dir, run } = await base();
    const shown = (await run('show', 'FB-001')).out;
    assert.match(shown, /only a person clears the mark/);
    assert.doesNotMatch(shown, /replace it, or run/i);
    const md = fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8');
    assert.match(md, /only a person clears the mark, with "fixledger check FB-xxx --confirm"/);
    assert.doesNotMatch(md, /replace it, or run/);
  });
});

describe('M1: "+1, and <something new>" gives the earlier request a line too', () => {
  test('the guide says the earlier request always gets a line, and the example is the one that follows', () => {
    const rules = RULES.replace(/\s+/g, ' ');
    assert.match(rules, /The earlier request ALWAYS gets a line for this person, even when it is already in the list/);
    assert.match(rules, /"\+1 to 2" works the same way/);
    assert.match(rules, /fern wrote "1\) let me group plants by room" and pete replies "\+1 to 1, and rooms should have their own light level"/);
    assert.match(rules, /write "Let me group plants by room" again for pete \(his raise\) and "Rooms should have their own light level" \(the new thing\), two lines for pete/);
    assert.doesNotMatch(rules, /also add the earlier request as a line if it is not yet in the list/);
  });
  test('following the example literally: fern 1, pete 2 lines, so the first request is raised twice and the new one once', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: '- Let me group plants by room\n- Let me group plants by room\n- Rooms should have their own light level\n' });
    assert.equal(r.code, 0, r.err);
    const list = json(await cli(['list', '--json'], { cwd: dir }));
    const group = list.find((i) => /group plants by room/.test(i.text));
    assert.equal(group.raised, 2, 'two people asked for it');
    assert.equal(list.find((i) => /light level/.test(i.text)).raised, 1);
    assert.equal(list.length, 2);
  });
});

describe('L3: every local part is masked', () => {
  test('RFC specials, comments, quoted, joined addresses', () => {
    const cases = {
      "o'brien.kay@example.com": 'o***@example.com',
      'ana&ben.lowe@example.com': 'a***@example.com',
      'first=last.dunn@example.com': 'f***@example.com',
      'ops#team.five@example.com': 'o***@example.com',
      'dept/sales.lead@example.com': 'd***@example.com',
      'x|yvonne.tull@example.com': 'x***@example.com',
      'ana?q.mark@example.com': 'a***@example.com',
      'ana:col.on@example.com': 'a***@example.com',
      'ana.c(work)@example.com': 'a***@example.com',
      'ana%lee.hart@example.com': 'a***@example.com',
      '{ana.brace}@example.com': '{***@example.com',
      '~ana.tilde@example.com': '~***@example.com',
      '[Ana](mailto:ana.link@example.com)': '[Ana](mailto:a***@example.com)',
      '<ana.angle@example.com>': '<a***@example.com>',
      'ana.ruiz@example.com/ben.okoro@example.com': 'a***@example.com/b***@example.com',
      '?from=cal.ito@example.com&to=dina.voss@example.com': '?from=c***@example.com&to=d***@example.com',
      'mailto:gia.romm@example.com?cc=hugo.tan@example.com': 'mailto:g***@example.com?cc=h***@example.com',
      '"ana lee"@example.com': '"a***"@example.com',
      'ana.lee@example.com.': 'a***@example.com.',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(maskEmails(from), to, from);
  });
  test('stored files and add --json show none of them', async () => {
    const dir = await project();
    const lines = ['ana&ben.lowe@example.com', 'first=last.dunn@example.com', 'ops#team.five@example.com', 'dept/sales.lead@example.com', 'x|yvonne.tull@example.com', 'ana.c(work)@example.com', 'ana?q.mark@example.com', 'ana:col.on@example.com'];
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: lines.map((l, i) => `- Item ${i} from ${l} crashes\n`).join('') });
    assert.equal(r.code, 0, r.err);
    const all = r.out + fs.readFileSync(`${dir}/.fixledger/ledger.json`, 'utf8') + fs.readFileSync(`${dir}/.fixledger/LEDGER.md`, 'utf8');
    assert.doesNotMatch(all, /ana&b|first=l|ops#t|dept\/s|x\|y|\(work\)|ana\?q|ana:c|lowe@|dunn@|five@|lead@|tull@|mark@|col\.on@/);
  });
});

describe('L4: a user error with --json prints a JSON error object', () => {
  test('show, check and add', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Something\n' });
    for (const args of [['show', 'FB-099', '--json'], ['check', 'FB-099', '--cmd', 'true', '--json'], ['add', 'missing.txt', '--json'], ['frobnicate', '--json']]) {
      const r = await cli(args, { cwd: dir });
      assert.equal(r.code, 2, args.join(' '));
      const o = json(r);
      assert.equal(o.code, 2);
      assert.equal(typeof o.error, 'string');
      assert.ok(o.error.length > 5);
      assert.match(r.err, /fixledger:/);
    }
  });
  test('without --json stdout stays empty, and the README says so', async () => {
    const dir = await project();
    const r = await cli(['show', 'FB-099'], { cwd: dir });
    assert.equal(r.out, '');
    assert.match(readme, /prints `\{"error": "\.\.\.", "code": 2\}` on stdout/);
  });
});

describe('L6: three more pasted layouts are warned about', () => {
  const warn = (text) => Number(parseList(text).warning?.match(/^(\d+)/)?.[1] ?? 0);
  test('Google Forms response view, voting board, tab-separated sheet', () => {
    const forms = 'Sprigtally beta survey — Response 4 of 9\nSubmitted 9 Dec 2026, 18:22\nHow often do you open the app? *\nDaily\n';
    const board = '▲ 31   Group plants by room\n       Planned · 9 comments\n▲ 18   Dark mode\n       Under review · 4 comments\n';
    const sheet = 'ID\tStep\tExpected\tActual\tResult\tTester notes\nU1\tAdd a plant\tPhoto shows\tPhoto shows\tPass\t\n';
    for (const t of [forms, board, sheet]) assert.ok(warn(t) >= 2, t);
    assert.equal(warn('- Add a dark mode\n- Save fails\tand more\n'), 0);
  });
  test('the README list is generated from the patterns', () => {
    for (const [label] of PASTED_PATTERNS.slice(-4)) assert.ok(readme.includes(label), label);
  });
});

describe('L8: a malformed escape never eats a printable character', () => {
  test('ESC [ space k keeps the k, and a sequence with a final byte is still removed', () => {
    const t = (s) => parseList(`- ${s}\n`).items[0].text;
    assert.equal(t('Request 3 \u001b[ keeps its words'), 'Request 3 [ keeps its words');
    assert.equal(t('Request \u001b[ k kept'), 'Request [ k kept');
    assert.equal(t('Plain \u001b[1;31mred\u001b[0m words'), 'Plain red words');
    assert.equal(t('Move \u001b[2Kclear'), 'Move clear');
  });
});
