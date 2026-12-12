// Round 24 polish: the dry run never runs a stored check; the closed rule and the code agree on the edge cells; narrower warnings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { parseList } from '../src/parser.js';
import { closedRule, wholeClosedWord } from '../src/tables.js';
import { cli, project, serve } from './helpers.js';

const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('L1: verify --dry-run never runs a stored check', () => {
  test('no command runs and no HTTP request is made, in any form', async () => {
    let hits = 0;
    const srv = await serve((req, res) => {
      hits += 1;
      res.end('ok');
    });
    try {
      const dir = await project();
      const run = (...a) => cli(a, { cwd: dir });
      await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n- Beta thing two\n- Gamma thing three\n' });
      await run('check', 'FB-001', '--cmd', 'touch EXECUTED-1');
      await run('check', 'FB-002', '--http', `${srv.url}/health`, '--expect-status', '200');
      await run('check', 'FB-003', '--cmd', 'touch EXECUTED-3');
      await run('claim', 'FB-001', 'FB-002', 'FB-003');
      assert.equal(hits, 0);
      const forms = [[], ['--ci'], ['--json'], ['--ci', '--json'], ['-v'], ['--ci', '-v'], ['--ci', '--allow-skips', '--allow-unchecked'], ['--only', 'FB-001'], ['--only', 'claimed', '--ci'], ['--build', 'x', '--ci']];
      for (const f of forms) {
        const r = await run('verify', '--dry-run', ...f);
        assert.ok([0, 1].includes(r.code), `${f.join(' ')}: ${r.err}`);
        for (const n of ['EXECUTED-1', 'EXECUTED-3']) assert.equal(fs.existsSync(`${dir}/${n}`), false, `${f.join(' ')} ran ${n}`);
        assert.equal(hits, 0, `${f.join(' ')} made a request`);
      }
      // the real run does run them (so the test above can fail)
      await run('verify', '--build', 'real');
      assert.equal(fs.existsSync(`${dir}/EXECUTED-1`), true);
      assert.ok(hits > 0);
    } finally {
      await srv.close();
    }
  });
});

describe('L2: the closed rule and the code agree on the edge cells', () => {
  test('any emoticon that is not on the listed happy set keeps the row an item', () => {
    for (const c of ['Done :]', 'Done :}', 'Done (;', 'Done [:', 'Done :))', 'Done:)', 'Done;)', 'Done(:', ':)Done', 'Done:-)', 'Done=)', 'Done:):)', 'Done :):)']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('the listed happy emoticons close the row as separate words, in any case', () => {
    for (const c of ['Done :)', 'Done :-)', 'Done ;)', 'Done ;-)', 'Done =)', 'Done :D', 'Done :d', 'Done (:', ':) done']) assert.equal(wholeClosedWord(c), true, c);
  });
  test('quotes and apostrophes: round the cell or a word, one apostrophe inside Won\'t', () => {
    for (const c of ["'Done'", '“Done”', "Won't fix", 'Won’t fix', 'Won‘t fix']) assert.equal(wholeClosedWord(c), true, c);
    for (const c of ['Won"t fix', 'Won’’t fix']) assert.equal(wholeClosedWord(c), false, c);
  });
  test('the rule text says so, in README, the guide and help', async () => {
    const rule = closedRule();
    assert.match(rule, /inside Won't exactly one apostrophe/);
    assert.match(rule, /an emoticon that is not listed \(glued to a word, doubled, or another face\)/);
    assert.ok(readme.includes(rule));
    assert.ok(RULES.replace(/\s+/g, ' ').includes(rule));
    const dir = await project();
    assert.ok((await cli(['add', '--help'], { cwd: dir })).out.replace(/\s+/g, ' ').includes(rule));
    const src = fs.readFileSync(new URL('../src/tables.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /"Done:\)" and ":\(:\(" do not/);
  });
});

describe('L3: the clean dry-run line says a real run can still fail', () => {
  test('text', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Alpha thing one\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    const r = await cli(['verify', '--ci', '--dry-run'], { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.out, /CI: clean\. \(dry run: no check ran; a real run can still fail\)/);
  });
});

describe('L4: Org-mode and HTML warnings need the real layout', () => {
  const warn = (text) => Number(parseList(text).warning?.match(/^(\d+)/)?.[1] ?? 0);
  test('clean request lines do not warn', () => {
    for (const t of ['* TODO items should sort by due date\n', '* DONE column is missing on the board\n', '- Line breaks show as <br> in the card notes\n', '- Quoted replies render as a raw <blockquote> tag\n', '- Add a <br> tag button\n']) assert.equal(warn(t), 0, t);
  });
  test('the raw layouts still warn', () => {
    const cases = ['** TODO Fix the sort order\n:PROPERTIES:\n:ID: 1\n', '** DONE Plot map is bigger\n', 'SCHEDULED: <2026-12-12 Sat>\n', 'The export is broken<br>and slow<br/>\n<blockquote>earlier note</blockquote>\n', 'Hello,<br>\n<br>\nThanks<br>\n', '<sms protocol="0" body="x" />\n'];
    for (const t of cases) assert.ok(warn(t) >= 1, t);
  });
});

describe('L6: a DONE line whose words say it works is a confirm', () => {
  test('the guide says so', () => {
    assert.match(RULES.replace(/\s+/g, ' '), /A ticked box or an Org "DONE" line whose own words say the thing now works .* is a `confirm`, not a line/);
  });
});
