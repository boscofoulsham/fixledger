// Regression tests for the round 1 review (REVIEW-1): one block per finding.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES, SKILL_MD, AGENTS_SNIPPET } from '../src/agent.js';
import { BIN, EXAMPLES, cli, project, spawnCli, tmpDir, write } from './helpers.js';

const json = (r) => JSON.parse(r.out);
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });

describe('H1: "already imported" is decided by content, never by the source label', () => {
  test('a different list under the same --source label is imported and its repeats are counted', async () => {
    const dir = await project();
    await cli(['add', '-', '--source', 'chat'], { cwd: dir, input: '- Remove the debug banner at the top\n- Make the header sticky\n' });
    const r = await cli(['add', '-', '--source', 'chat'], { cwd: dir, input: '- Remove the debug banner at the top\n- Add a footer\n' });
    assert.match(r.out, /FB-001 re-raised \(2nd time\)/);
    assert.match(r.out, /FB-003  added/);
    const list = await items(dir);
    assert.equal(list.length, 3);
    assert.equal(list[0].raised, 2);
  });
  test('a byte-identical paste under a different label is not imported twice the same day', async () => {
    const dir = await project();
    await cli(['add', '-', '--source', 'one'], { cwd: dir, input: '- alpha request\n- beta request\n' });
    const r = await cli(['add', '-', '--source', 'two'], { cwd: dir, input: '- alpha request\n- beta request\n' });
    assert.match(r.out, /Nothing added: this paste is byte-identical to "one"/);
    assert.equal((await items(dir)).length, 2);
    assert.equal((await items(dir))[0].raised, 1);
  });
  test('a paste that differs at all (a heading) is processed, and its repeats are counted', async () => {
    const dir = await project();
    await cli(['add', '-', '--source', 'one'], { cwd: dir, input: '- The alpha page is broken\n- The beta page is broken\n' });
    const r = await cli(['add', '-', '--source', 'two'], { cwd: dir, input: '## Still broken\n- The alpha page is broken\n- The beta page is broken\n' });
    assert.match(r.out, /FB-001 re-raised \(2nd time\)/);
    assert.equal((await items(dir)).length, 2);
    assert.equal((await items(dir))[0].raised, 2);
    // different case or spacing is a different sentence: a candidate, not a repeat
    const c = await cli(['add', '-', '--source', 'three'], { cwd: dir, input: '- The Alpha page is broken\n' });
    assert.match(c.out, /0 re-raised/);
    assert.equal((await items(dir))[0].raised, 2);
  });
  test('--reimport adds the same list again on purpose', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- The alpha page is broken\n' });
    const r = await cli(['add', '-', '--reimport'], { cwd: dir, input: '- The alpha page is broken\n' });
    assert.match(r.out, /re-raised/);
    assert.equal((await items(dir))[0].raised, 2);
  });
  test('stdin pastes get unique default labels, even on the same day', async () => {
    const dir = await project();
    await cli(['add'], { cwd: dir, input: '- first paste item\n' });
    await cli(['add'], { cwd: dir, input: '- second paste item, quite different\n' });
    await cli(['add'], { cwd: dir, input: '- third paste thing\n' });
    const sources = (await items(dir)).map((i) => i.source);
    assert.equal(new Set(sources).size, 3, sources.join(' | '));
    assert.match(sources[0], /^paste \d{4}-\d\d-\d\d$/);
    assert.match(sources[1], /\(2\)$/);
  });
  test('a file name reused for different content is still imported', async () => {
    const dir = await project({ 'fb.txt': '- The first thing is broken\n' });
    await cli(['add', 'fb.txt'], { cwd: dir });
    write(dir, { 'fb.txt': '- The first thing is broken\n- Another thing is broken entirely\n' });
    const r = await cli(['add', 'fb.txt'], { cwd: dir });
    assert.match(r.out, /FB-001 re-raised/);
    assert.equal((await items(dir)).length, 2);
  });
});

describe('H2: two-tier matching, triage, link, new', () => {
  const setup = async () => {
    const dir = await project();
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- The favourite star must save after reload\n- Make the "Add recipe" button bigger on phones\n- Make the header sticky\n' });
    return dir;
  };
  const second = "- Favourite star still doesn't save after reload\n- Make the \"Add recipe\" button smaller on desktop\n- Header is still not sticky\n- Add a footer\n";

  test('a plausible but contradicted repeat is added with "?" and its candidates, not merged', async () => {
    const dir = await setup();
    const r = json(await cli(['add', '-', '--source', 'b2', '--json'], { cwd: dir, input: second }));
    const star = r.outcomes[0];
    assert.equal(star.action, 'needs-triage');
    assert.equal(star.candidates[0].id, 'FB-001');
    assert.ok(star.candidates.length <= 3);
    assert.equal(typeof star.candidates[0].score, 'number');
    assert.equal(r.outcomes.at(-1).action, 'added');
    assert.equal(r.counts['re-raised'], 0);
    const list = await cli(['list'], { cwd: dir });
    assert.match(list.out, /FB-004  open\?/);
  });
  test('triage lists the pending items with candidates and the commands to run', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    const t = await cli(['triage'], { cwd: dir });
    assert.equal(t.code, 0);
    assert.match(t.out, /3 items to triage/);
    assert.match(t.out, /FB-004 {2}Favourite star still doesn't save after reload/);
    assert.match(t.out, /fixledger link FB-004 FB-001/);
    assert.match(t.out, /fixledger new FB-004/);
    const j = json(await cli(['triage', '--json'], { cwd: dir }));
    assert.deepEqual(j.map((x) => x.id), ['FB-004', 'FB-005', 'FB-006']);
  });
  test('link merges the new item into the existing one as a re-raise and keeps the wording as an alias', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    const r = await cli(['link', 'FB-004', 'FB-001'], { cwd: dir });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /FB-004 merged into FB-001: raised 2nd time/);
    const list = await items(dir);
    assert.ok(!list.some((i) => i.id === 'FB-004'));
    const star = list.find((i) => i.id === 'FB-001');
    assert.equal(star.raised, 2);
    assert.deepEqual(star.aliases, ["Favourite star still doesn't save after reload"]);
    assert.equal(star.history.at(-1).event, 're-raised');
    // the id is not reused
    const next = await cli(['add', '-', '--source', 'b3'], { cwd: dir, input: '- a wholly unrelated request about printing\n' });
    assert.match(next.out, /FB-008/);
  });
  test('new clears the flag and keeps the item', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    const r = await cli(['new', 'FB-005'], { cwd: dir });
    assert.match(r.out, /FB-005: kept as a separate item/);
    assert.match((await cli(['list'], { cwd: dir })).out, /FB-005  open {2,}Make/);
    assert.match((await cli(['new', 'FB-005'], { cwd: dir })).err, /not waiting for triage/);
  });
  test('link and new refuse the wrong things', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    assert.match((await cli(['link', 'FB-004'], { cwd: dir })).err, /two ids/);
    assert.match((await cli(['link', 'FB-004', 'FB-004'], { cwd: dir })).err, /itself/);
    assert.match((await cli(['link', 'FB-004', 'FB-005'], { cwd: dir })).err, /itself waiting for triage/);
    assert.match((await cli(['link', 'FB-004', 'FB-099'], { cwd: dir })).err, /no item FB-099/);
    await cli(['check', 'FB-004', '--cmd', 'true'], { cwd: dir });
    assert.match((await cli(['link', 'FB-004', 'FB-001'], { cwd: dir })).err, /has a check; merging it/);
  });
  test('verify --ci fails while anything needs triage, and says so', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    for (const id of ['FB-001', 'FB-002', 'FB-003', 'FB-004', 'FB-005', 'FB-006', 'FB-007']) await cli(['check', id, '--cmd', 'true'], { cwd: dir });
    const r = await cli(['verify', '--ci'], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /needs triage +3 +FB-004 FB-005 FB-006/);
    assert.match(r.out, /3 need triage/);
    for (const id of ['FB-004', 'FB-005', 'FB-006']) await cli(['new', id], { cwd: dir });
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 0);
  });
  test('LEDGER.md and report mention triage items', async () => {
    const dir = await setup();
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: second });
    const md = fs.readFileSync(path.join(dir, '.fixledger/LEDGER.md'), 'utf8');
    assert.match(md, /3 item\(s\) need triage/);
    assert.match(md, /needs triage: possibly a re-raise of FB-001 \(0\.\d+\)/);
    const rep = await cli(['report'], { cwd: dir });
    assert.match(rep.out, /3 need triage/);
    assert.match(rep.out, /FB-004 +open\?/);
  });
  test('the generated agent instructions tell agents to triage before working', () => {
    for (const text of [RULES, SKILL_MD, AGENTS_SNIPPET]) {
      assert.match(text, /fixledger triage/);
      assert.match(text, /FB-031 link FB-007/);
      assert.match(text, /FB-032 new/);
      assert.match(text, /Triage BEFORE you work/);
    }
  });
  test('a re-raise decided by a human (link) of a verified item sets the * marker', async () => {
    const dir = await project({ 'a.txt': 'ok' });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- The favourite star must save after reload\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- Favourite star still doesn't save after reload\n" });
    await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.match((await cli(['list'], { cwd: dir })).out, /FB-001 {2}regressed \(reported\)/);
    await cli(['verify'], { cwd: dir });
    assert.match((await cli(['list'], { cwd: dir })).out, /FB-001 {2}open\*/);
  });
});

describe('M2: remove', () => {
  test('--dry-run shows what would go and changes nothing', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- real request one\n- real request two\n' });
    const before = fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8');
    const r = await cli(['remove', 'FB-002', '--dry-run'], { cwd: dir });
    assert.match(r.out, /would remove FB-002 {2}real request two/);
    assert.match(r.out, /dry run: nothing changed/);
    assert.equal(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'), before);
  });
  test('removes, records the reason, never reuses the id, and rejects unknown ids before changing anything', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- real request one\n- real request two\n- real request three, different\n' });
    assert.match((await cli(['remove', 'FB-001', 'FB-099'], { cwd: dir })).err, /no item FB-099/);
    assert.equal((await items(dir)).length, 3);
    const r = await cli(['remove', 'FB-001', 'FB-003', '--reason', 'parse junk'], { cwd: dir });
    assert.match(r.out, /removed FB-001/);
    assert.deepEqual((await items(dir)).map((i) => i.id), ['FB-002']);
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));
    assert.deepEqual(doc.removed.map((x) => [x.id, x.reason]), [['FB-001', 'parse junk'], ['FB-003', 'parse junk']]);
    assert.match((await cli(['add', '-', '--source', 'x'], { cwd: dir, input: '- brand new thing about billing\n' })).out, /FB-004/);
    assert.match((await cli(['remove'], { cwd: dir })).err, /at least one item id/);
  });
});

describe('M5: only a human clears the re-raise marker', () => {
  const marked = async () => {
    const dir = await project({ 'a.txt': 'ok' });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- Make the header sticky\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '## Still broken\n- Make the header sticky\n' });
    await cli(['verify'], { cwd: dir }); // its check still passes, so the user and the check disagree: open*
    return dir;
  };
  test('re-attaching the identical check is refused, and --force keeps the marker', async () => {
    const dir = await marked();
    const same = await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    assert.equal(same.code, 2);
    assert.match(same.err, /--force/);
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok', '--force'], { cwd: dir });
    assert.match((await cli(['list'], { cwd: dir })).out, /open\*/);
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 1);
  });
  test('--confirm clears it and says it is for a human', async () => {
    const dir = await marked();
    assert.match((await cli(['check', '--help'], { cwd: dir })).out, /for a HUMAN/);
    await cli(['check', 'FB-001', '--confirm'], { cwd: dir });
    assert.doesNotMatch((await cli(['list'], { cwd: dir })).out, /\*/);
  });
  test('agent instructions say never to run --confirm', () => {
    assert.match(RULES, /never run `--confirm`/);
  });
});

describe('M7: verify --ci fails when nothing is proven', () => {
  test('an open item without a check fails CI; --allow-unchecked lets it through', async () => {
    const dir = await project({ 'a.txt': 'ok' });
    await cli(['add', '-'], { cwd: dir, input: '- a request nobody has checked\n- The second request is still open\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'ok'], { cwd: dir });
    const r = await cli(['verify', '--ci'], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /1 open without a check/);
    assert.match(r.out, /1 open item has no check yet/);
    const ok = await cli(['verify', '--ci', '--allow-unchecked'], { cwd: dir });
    assert.equal(ok.code, 0);
    assert.match(ok.out, /CI: clean/);
  });
  test('an empty ledger or only verified items is clean', async () => {
    const dir = await project();
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 0);
  });
  test('wontfix items without a check do not fail CI', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- a request we decline\n' });
    await cli(['wontfix', 'FB-001', '--reason', 'no'], { cwd: dir });
    assert.equal((await cli(['verify', '--ci'], { cwd: dir })).code, 0);
  });
});

describe('L1: a closed pipe is not an error', () => {
  test('fixledger list | head -1 exits cleanly with no stack trace', async () => {
    const dir = await project();
    const text = Array.from({ length: 300 }, (_, i) => `- request number ${i} about subsystem${i} behaviour`).join('\n');
    await cli(['add', '-'], { cwd: dir, input: `${text}\n` });
    const out = await new Promise((resolve) => {
      const child = spawn('sh', ['-c', `"${process.execPath}" "${BIN}" list | head -1`], { cwd: dir });
      let err = '';
      let o = '';
      child.stdout.on('data', (d) => (o += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => resolve({ code, err, o }));
    });
    assert.equal(out.code, 0);
    assert.equal(out.err, '');
    assert.match(out.o, /^FB-001/);
  });
});

describe('L2: agent instructions carry what an agent needs', () => {
  test('npx form, piping a pasted list, finding ids, literal vs regex, --source', () => {
    assert.match(RULES, /npx fixledger/);
    assert.doesNotMatch(RULES, /printf/);
    assert.match(RULES, /NEVER pass the pasted\s+text through a shell/);
    assert.match(RULES, /\.fixledger\/inbox\/<date>-<n>\.txt/);
    assert.match(RULES, /cat <<'FIXLEDGER_EOF' \| fixledger add -/);
    assert.match(RULES, /fixledger confirm FB-007/);
    assert.match(RULES, /triage --more/);
    assert.doesNotMatch(RULES, /user 20\d\d-\d\d-\d\d/);
    assert.match(RULES, /fixledger list.*--status open,failing,regressed/);
    assert.match(RULES, /fixledger show FB-007/);
    assert.match(RULES, /literal text; add `--regex` for a pattern/);
    assert.match(RULES, /--try/);
  });
  test('init --agent writes them', async () => {
    const dir = await project();
    await cli(['init', '--agent'], { cwd: dir });
    const skill = fs.readFileSync(path.join(dir, '.claude/skills/fixledger/SKILL.md'), 'utf8');
    assert.match(skill, /fixledger triage/);
    assert.match(skill, /npx fixledger/);
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /Triage BEFORE/);
  });
});

describe('L3: check --try prints the normalised id', () => {
  test('1 -> FB-001', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- some request\n' });
    const r = await cli(['check', '1', '--cmd', 'true', '--try'], { cwd: dir });
    assert.match(r.out, /^FB-001: PASS/);
    assert.equal(json(await cli(['check', 'fb-1', '--cmd', 'true', '--try', '--json'], { cwd: dir })).id, 'FB-001');
    assert.match((await cli(['check', '9', '--cmd', 'true', '--try'], { cwd: dir })).err, /no item FB-009/);
    assert.match((await cli(['check', '1', '--grep', 'a', '--try'], { cwd: dir })).err, /--contains/);
  });
});

describe('L4: hand-edited ledgers give a clear error, not a crash', () => {
  const bad = [
    [{ history: 'notarray' }, /"history" must be an array/],
    [{ detail: 'str' }, /"detail" must be an array of strings/],
    [{ tags: [1] }, /"tags" must be an array of strings/],
    [{ raised: 'x' }, /"raised" must be/],
    [{ check: [] }, /"check" must be an object/],
  ];
  for (const [patch, re] of bad) {
    test(JSON.stringify(patch), async () => {
      const dir = await project();
      await cli(['add', '-'], { cwd: dir, input: '- some request\n' });
      const p = path.join(dir, '.fixledger/ledger.json');
      const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
      Object.assign(doc.items[0], patch);
      fs.writeFileSync(p, JSON.stringify(doc));
      for (const args of [['show', '1'], ['claim', '1'], ['list'], ['verify']]) {
        const r = await cli(args, { cwd: dir });
        assert.equal(r.code, 2, `${args[0]}: ${r.err}`);
        assert.match(r.err, re);
      }
    });
  }
  test('"builds": {} is rejected', async () => {
    const dir = await project();
    const p = path.join(dir, '.fixledger/ledger.json');
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    doc.builds = {};
    fs.writeFileSync(p, JSON.stringify(doc));
    const r = await cli(['list'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /"builds" must be an array/);
  });
});

describe('L6: demo takes no --dry-run', () => {
  test('rejected as an unknown option', async () => {
    const r = await cli(['demo', '--dry-run']);
    assert.equal(r.code, 2);
    assert.match(r.err, /dry-run/);
    assert.doesNotMatch((await cli(['demo', '--help'])).out, /dry-run/);
  });
});

describe('L10: exit codes are documented', () => {
  test('README and --help list 129, 130 and 143', () => {
    const readme = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
    for (const code of ['129', '130', '143']) assert.match(readme, new RegExp(code));
    return cli(['--help']).then((h) => assert.match(h.out, /129\/130\/143/));
  });
});

describe('L11: commands that change the ledger refuse one outside the current repository', () => {
  test('a stray ledger above a git repo is not written to', async () => {
    const home = tmpDir();
    write(home, { 'x.txt': '- a request\n' });
    await cli(['init'], { cwd: home });
    const repo = path.join(home, 'newrepo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    write(repo, { 'x.txt': '- another request\n' });
    const before = fs.readFileSync(path.join(home, '.fixledger/ledger.json'), 'utf8');
    for (const args of [['add', 'x.txt'], ['claim', '1'], ['check', '1', '--cmd', 'true'], ['wontfix', '1', '--reason', 'r'], ['reopen', '1'], ['remove', '1'], ['link', '1', '2'], ['new', '1']]) {
      const r = await cli(args, { cwd: repo });
      assert.equal(r.code, 2, `${args[0]}: ${r.out}${r.err}`);
      assert.match(r.err, /outside the current git repository/);
    }
    assert.equal(fs.readFileSync(path.join(home, '.fixledger/ledger.json'), 'utf8'), before);
    // reading is still allowed, and --allow-outside opts in
    assert.equal((await cli(['list'], { cwd: repo })).code, 0);
    assert.equal((await cli(['add', 'x.txt', '--allow-outside'], { cwd: repo })).code, 0);
  });
  test('a ledger inside the repo, from a subdirectory, works', async () => {
    const repo = tmpDir();
    git(repo, 'init', '-q');
    await cli(['init'], { cwd: repo });
    fs.mkdirSync(path.join(repo, 'sub'));
    assert.equal((await cli(['add', '-'], { cwd: path.join(repo, 'sub'), input: '- a request\n' })).code, 0);
  });
});

describe('L13: examples/run-demo.sh runs the repository copy', () => {
  test('even when another fixledger is first on PATH', async () => {
    const fake = tmpDir();
    write(fake, { 'fixledger': '#!/bin/sh\necho WRONG-COPY\nexit 9\n' });
    fs.chmodSync(path.join(fake, 'fixledger'), 0o755);
    const r = await spawnCli(['--version'], {});
    const script = path.join(EXAMPLES, 'run-demo.sh');
    const out = await new Promise((resolve) => {
      const child = spawn('sh', [script, '--help'], { env: { ...process.env, PATH: `${fake}:${process.env.PATH}` } });
      let o = '';
      child.stdout.on('data', (d) => (o += d));
      child.on('close', (code) => resolve({ code, o }));
    });
    assert.equal(out.code, 0, out.o);
    assert.doesNotMatch(out.o, /WRONG-COPY/);
    assert.match(out.o, /Usage: fixledger demo/);
    assert.equal(r.code, 0);
  });
});
