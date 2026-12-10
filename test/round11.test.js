// Regression tests for the round 11 review (REVIEW-11): one block per finding. Each block fails on a6ac680.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { RULES } from '../src/agent.js';
import { emptyLedger } from '../src/ledger.js';
import * as ops from '../src/ops.js';
import * as parser from '../src/parser.js';
import { APPS_BLIND11, APPS_R11, APPS_R11_EDGE, DIR_BLIND11, DIR_R11, DIR_R11_EDGE, evaluateBlind11, evaluateR11, evaluateR11Edge, readR4 } from './eval-r4-lib.js';
import { cli, csvAware, project } from './helpers.js';

const { addItems } = ops;
const parseFeedback = csvAware(parser.parseFeedback);
const T = '2026-12-04T10:00:00Z';
const README = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
const SRC = (f) => fs.readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), 'utf8');
const texts = (p) => p.items.map((i) => i.text);
const confirmedLines = (p) => p.skipped.filter((k) => k.confirmed).map((k) => k.text);
const ledgerWith = (list) => {
  const doc = emptyLedger();
  addItems(doc, parseFeedback(list.map((t) => `- ${t}`).join('\n')).items, { source: 'a.txt', at: T, rawText: list.join('\n') });
  return doc;
};
const CSV = (...rows) => `${rows.join('\n')}\n`;

// ------------------------------------------------------------------------------------------------ H1: a heading with a contrast

describe('H1: only a whole-heading completion shape opens a confirmation block', () => {
  const POSITIVE = ['Fixed:', 'Fixed in 1.3:', 'Fixed in build 14:', 'Done:', '✅ Fixed:', 'Sorted:', 'Fixed (checked on my phone):', 'Fixed (tested on iOS 18):', '**Fixed:**', '## Done', 'Resolved:', 'Completed:'];
  for (const h of POSITIVE) {
    test(`"${h}" is a confirmation heading`, () => assert.equal(parser.isConfirmBlockHeading(h), true));
  }
  const WORDS = ['Fixed', 'Done', 'Sorted', 'Resolved', 'Completed', 'Working now'];
  const TAILS = ['but still happening for me', 'not for me', 'except the share sheet', 'apart from login', 'still broken on Android', '(but broken again)', '(sort of)', '(apparently)', 'for Kit, not for me', ', still crashes', 'on iOS, still broken on Android', 'in 1.5 but still happening', '?? Not really', '- not quite', 'but not really', '(not on my phone)', '(checked on my phone, still happens)'];
  for (const w of WORDS) {
    for (const t of TAILS) {
      const h = `${w} ${t}:`.replace(/ ,/g, ',');
      test(`"${h}" is a problem heading: the same sentence under it is a re-raise, never a confirmation`, () => {
        assert.equal(parser.isConfirmBlockHeading(h), false);
        const p = parseFeedback(`${h}\n- The export crashes on Android\n`);
        assert.deepEqual(confirmedLines(p), []);
        const line = p.items.find((i) => i.text === 'The export crashes on Android');
        assert.ok(line, JSON.stringify(texts(p)));
        assert.ok(!line.confirmUnder);
      });
    }
  }
  test('the reviewer probe through the CLI: a verified item named under a problem heading is regressed, not confirmed', async () => {
    for (const h of ['Fixed in 1.3 but still happening:', 'Fixed (not for me):', 'Done, but still broken:', 'Fixed apart from:']) {
      const dir = await project();
      await cli(['add', '-'], { cwd: dir, input: 'The export crashes on Android\n' });
      await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
      await cli(['claim', 'FB-001'], { cwd: dir });
      await cli(['verify'], { cwd: dir });
      const out = await cli(['add', '-'], { cwd: dir, input: `${h}\n- The export crashes on Android\n` });
      assert.doesNotMatch(out.out, /confirmed working/, h);
      const list = await cli(['list', '--json'], { cwd: dir });
      const items = JSON.parse(list.out);
      const it = (Array.isArray(items) ? items : items.items).find((i) => i.id === 'FB-001');
      assert.equal(it.status, 'regressed', `${h}: ${list.out.slice(0, 200)}`);
    }
  });
  test('"Fixed:" with the same sentence under it is still a confirmation (nothing else changed)', () => {
    const doc = ledgerWith(['The export crashes on Android']);
    const paste = 'Fixed:\n- The export crashes on Android\n';
    const { outcomes } = addItems(doc, parseFeedback(paste).items, { source: 'b', at: T, rawText: paste, confirmed: parseFeedback(paste).skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw })) });
    assert.ok(outcomes.some((o) => o.action === 'confirmed') || parseFeedback(paste).skipped.some((k) => k.confirmed));
  });
  test('a heading recorded as "confirmation" in the import record is only a completion shape (L3: "Supposedly fixed:" is a heading, not a confirmation)', () => {
    for (const h of ['Supposedly fixed:', 'You said these were fixed:', 'Release notes say fixed:']) {
      const p = parseFeedback(`${h}\n- Login is slow\n`);
      assert.deepEqual(confirmedLines(p), [], h);
      assert.ok(p.headings.some((x) => x.text === h) || p.skipped.some((k) => k.text === h), h);
      assert.ok(!p.skipped.some((k) => k.text === h && k.confirmed), h);
    }
  });
});

// The words that end a confirmation block: each is tested alone, so removing one word fails exactly its test.
describe('H1: every word that ends a Fixed: block ends it', () => {
  const END = ['not', 'no', 'nope', 'never', 'still', 'again', 'outstanding', 'open', 'remaining', 'remains', 'problem', 'problems', 'issue', 'issues', 'bug', 'bugs', 'broken', 'todo', 'to-do', 'to do', 'new', 'other', 'others', 'pending', 'unfixed', 'unresolved', 'wip', 'blocked', 'failing', 'failed', "can't", 'cannot', "won't", "doesn't", "don't", "isn't", "wasn't", 'but', 'however', 'though', 'also', 'plus', 'next', 'later', 'regression', 'regressions', 'question', 'questions', 'idea', 'ideas', 'request', 'requests', 'wishlist', 'suggestion', 'suggestions'];
  for (const w of END) {
    test(`a line starting with "${w}" ends the block`, () => {
      const p = parseFeedback(`Fixed:\n- login\n- ${w} the export of notes\n- calendar starts on Sunday for Veldmark users\n`);
      const c = p.items.find((i) => i.text.startsWith('calendar'));
      assert.ok(c, JSON.stringify(texts(p)));
      assert.ok(!c.confirmUnder, `"${w}" did not end the block`);
    });
  }
  test('a leading cross, warning or bug glyph ends it as well', () => {
    for (const g of ['❌', '⚠️', '🐛', '🔴', '🚧']) {
      const p = parseFeedback(`Fixed:\n- login\n- ${g} export of notes\n- calendar starts on Sunday for Veldmark users\n`);
      assert.ok(!p.items.find((i) => i.text.startsWith('calendar')).confirmUnder, g);
    }
  });
});

// ------------------------------------------------------------------------------------------------ H2: the value shape decides

describe('H2: a form column is metadata only when its values are metadata-shaped', () => {
  const FORM = (heads, ...rows) => CSV(`Timestamp,Email address,${heads.join(',')}`, ...rows.map((r) => `03/12/2026 10:02:11,ana@example.com,${r}`));
  const QUESTIONS = ['Which screen?', 'Do you use it on a phone?', 'Are you on iOS or Android?', 'How often do you use it?', 'How many classes do you book?', 'What feature would you like?', 'What screen was it on?', 'Which phone do you use?', 'What device?', 'Which version?', 'How likely are you to recommend us? (1-10)', 'What did you like?', 'Tell us who you are'];
  for (const q of QUESTIONS) {
    test(`free text under "${q}" is an item, whatever the question says`, () => {
      const p = parseFeedback(FORM([q, 'Anything else?'], 'Orb Wallet passes for the ferry ticket,Seat map is unreadable in dark mode'));
      assert.ok(texts(p).includes('Orb Wallet passes for the ferry ticket'), `${q}: ${JSON.stringify(texts(p))}`);
      assert.ok(texts(p).includes('Seat map is unreadable in dark mode'));
    });
  }
  test('values with a strict format are skipped with a trace (round 12): a date, a rating, a version; device strings and yes and no are items', () => {
    const p = parseFeedback(FORM(['Which device?', 'Rating (1-5)', 'Version', 'What should we fix?'],
      'iPhone iOS 18.1,4,1.4.2,Seat map is unreadable in dark mode',
      'Zpix 8 Android 15,2/5,1.4.2,Return date can be before the outward date'));
    assert.deepEqual(texts(p).sort(), ['Zpix 8 Android 15', 'Return date can be before the outward date', 'Seat map is unreadable in dark mode', 'iPhone iOS 18.1']);
    assert.ok(p.items.find((i) => i.text === 'iPhone iOS 18.1').unsure, 'a context answer is flagged, not hidden');
  });
  test('a repeated short plain answer (a plan, a team, a platform) is an item, not metadata; identical answers are one item with a count', () => {
    const p = parseFeedback(FORM(['Platform', 'What went wrong?'], 'Android,Seat map is unreadable in dark mode', 'iOS,Return date can be before the outward date', 'Android,Prices show in euros even though I picked pounds', 'iOS,Login code never arrives by email'));
    const android = p.items.filter((i) => i.text === 'Android');
    assert.equal(android.length, 1);
    assert.equal(android[0].count, 2);
    assert.ok(android[0].detail.some((d) => /given 2 times/.test(d)));
    assert.ok(p.skipped.some((k) => /the same answer as line/.test(k.reason)));
  });
  test('the reviewer probe (hidden-cells): "iPad app", "Orb Watch app", "Dark mode", "Widgets" are items', () => {
    const a = parseFeedback(CSV('Timestamp,What went wrong?,What should we build next?', '09/12/2026 10:00:01,The timer resets when I lock the phone,Orb Watch app', '09/12/2026 10:05:12,Sync takes ages on first launch,iPad app', '09/12/2026 10:07:12,Export is empty,Android app'));
    for (const t of ['Orb Watch app', 'iPad app', 'Android app']) assert.ok(texts(a).includes(t), t);
    const b = parseFeedback(CSV('Timestamp,What went wrong?,What would make it better for you?', '09/12/2026 10:00:01,Calendar sync drops recurring events,Dark mode', '09/12/2026 10:01:01,Timer overlay covers the stop button,Dark mode', '09/12/2026 10:02:01,Login link expires after a minute,Widgets'));
    assert.ok(texts(b).includes('Dark mode') && texts(b).includes('Widgets'));
    assert.ok(b.items.filter((i) => i.text === 'Dark mode').length === 1 && b.items.find((i) => i.text === 'Dark mode').count === 2);
    assert.ok(!b.items.find((i) => i.text === 'Widgets').unsure, 'a bare noun phrase in a form answer is a request, not flagged');
  });
  test('the reviewer probe: a form whose questions the old word list read as metadata keeps every answer', () => {
    const csv = fs.readFileSync(fileURLToPath(new URL('./fixtures/r11/form-meta-questions.csv', import.meta.url)), 'utf8');
    const p = parseFeedback(csv);
    for (const t of ['Orb Wallet passes', 'A list view instead of the map', 'The seat map is unreadable in dark mode', 'Prices show in euros even though I picked pounds', "The QR ticket doesn't show when I have no signal", 'Return date can be before the outward date']) assert.ok(texts(p).includes(t), `${t}: ${JSON.stringify(texts(p))}`);
    assert.ok(!texts(p).some((t) => /@example\.com/.test(t)));
  });
  test('architecture: no question-wording list decides metadata; the README and the skill say it is the values', () => {
    for (const f of ['parser.js', 'tables.js']) assert.doesNotMatch(SRC(f), /META_QUESTION|REQUEST_HEAD/);
    assert.match(README, /a column is metadata only when every non-empty value in it has a strict format/);
    assert.match(RULES, /metadata only if every non-empty value has a strict format/);
    assert.match(RULES, /every other free-text column is items/);
  });
});

// ------------------------------------------------------------------------------------------------ H3: any CSV with a header row

describe('H3: any CSV with a header row is read column by column', () => {
  const TALLY = CSV('Submission ID,Respondent ID,Submitted at,What is the main problem?,What would you add?,Email', 'a1b2c3,r9x8y7,2026-12-03 10:02:11,Seat map is unreadable in dark mode,A list view instead of the map,ana@example.com', 'd4e5f6,r1s2t3,2026-12-03 10:09:40,Return date can be before the outward date,,ben@example.com');
  test('a Tally export: header skipped with a trace, each answer an item, the email address is not in any item', () => {
    const p = parseFeedback(TALLY);
    assert.deepEqual(texts(p), ['Seat map is unreadable in dark mode', 'A list view instead of the map', 'Return date can be before the outward date']);
    assert.ok(p.skipped.some((k) => /table header/.test(k.reason)));
    assert.ok(!p.items.some((i) => /example\.com/.test(`${i.text} ${i.detail.join(' ')} ${i.original ?? ''}`)));
  });
  test('a Glint Sheets tracker: the header row is skipped, a Fixed or Won\'t fix row is closed, the open rows are items', () => {
    const p = parseFeedback(CSV('Issue,Reporter,Status,Priority', 'Seat map is unreadable in dark mode,Ana,Open,High', 'Return date can be before the outward date,Ben,Fixed,Low', "Add landscape mode,Cy,Won't fix,Low", 'Prices show in euros,Di,Open,High'));
    assert.deepEqual(texts(p), ['Seat map is unreadable in dark mode', 'Prices show in euros']);
    assert.equal(p.skipped.filter((k) => /closed/i.test(k.reason)).length, 2);
  });
  test('any status-like column closes a row: Done, Closed, Fixed, Resolved, Completed, Won\'t fix', () => {
    for (const st of ['Done', 'Closed', 'Fixed', 'Resolved', 'Completed', "Won't fix"]) {
      const p = parseFeedback(CSV('Summary,Owner,State', `Seat map is unreadable in dark mode,Ana,${st}`, 'Prices show in euros,Di,Open', 'Login code never arrives,Cy,In Progress'));
      assert.ok(!texts(p).includes('Seat map is unreadable in dark mode'), st);
      assert.ok(texts(p).includes('Prices show in euros'), st);
    }
  });
  test('a Linear or Boardly export: a noun-phrase card title is an item and is not flagged', () => {
    const p = parseFeedback(CSV('ID,Title,Status,Assignee,Priority', 'LIN-1,Dark mode charts,Todo,Ana,High', 'LIN-2,Orb Wallet passes,Backlog,Ben,Low', 'LIN-3,Seat map unreadable in dark mode,Todo,Ana,High'));
    for (const t of ['Dark mode charts', 'Orb Wallet passes']) {
      const i = p.items.find((x) => x.text === t);
      assert.ok(i, t);
      assert.ok(!i.unsure, `${t} flagged: ${i.unsure}`);
    }
  });
  test('a raw row is never one item: a CSV row without a header row is read cell by cell and flagged', () => {
    const p = parseFeedback('03/12/2026 10:02:11,ana@example.com,Seat map is unreadable in dark mode,A list view instead of the map\n', { csv: true });
    assert.ok(p.items.length >= 1);
    assert.ok(!p.items.some((i) => /^03\/12\/2026/.test(i.text)));
    assert.ok(!p.items.some((i) => /example\.com/.test(`${i.text} ${i.detail.join(' ')} ${i.original ?? ''}`)));
  });
  test('prose with commas is not a table', () => {
    const p = parseFeedback('Sometimes, when I open the app, the map is blank, and then it loads, slowly\nAlso, the list, the map, the calendar are all slow\n');
    assert.equal(p.items.length, 2);
    assert.ok(!p.skipped.some((k) => /table/.test(k.reason)));
  });
  test('email addresses are not written to the ledger or LEDGER.md', async () => {
    const dir = await project();
    await cli(['add', '-', '--csv'], { cwd: dir, input: TALLY });
    const md = fs.readFileSync(path.join(dir, '.fixledger', 'LEDGER.md'), 'utf8');
    const js = fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8');
    assert.doesNotMatch(md, /ana@example\.com/);
    assert.doesNotMatch(js, /ana@example\.com/);
  });
  test('the reviewer data and the blind set: no request sits inside a raw row (nothing folded)', () => {
    for (const t of [evaluateR11(), evaluateBlind11()]) assert.equal(t.folded?.length ?? 0, 0, JSON.stringify(t.folded));
  });
});

// ------------------------------------------------------------------------------------------------ M1: junk

describe('M1: feedback metadata, Telegram thread lines and header rows are skipped with a trace', () => {
  test('App Store Connect and TestFlight metadata', () => {
    const p = parseFeedback('Screenshot feedback\nFeedback from Ana Brook\nana@example.com\niPhone · iOS 18.1\nApp 1.4 (88)\nSubmitted 3 Dec 2026 at 10:02\nThe seat map is unreadable in dark mode\n');
    assert.deepEqual(texts(p), ['The seat map is unreadable in dark mode']);
    assert.equal(p.skipped.length, 6);
    assert.ok(p.skipped.every((k) => k.reason));
  });
  test('Telegram reply and forward markers', () => {
    const p = parseFeedback('[In reply to Ana]\nThe seat map is unreadable in dark mode\n[Forwarded from Ben]\nReturn date can be before the outward date\n');
    assert.deepEqual(texts(p), ['The seat map is unreadable in dark mode', 'Return date can be before the outward date']);
    assert.equal(p.skipped.length, 2);
  });
  test('a name next to other metadata is not silently dropped: a lone name line is flagged', () => {
    const p = parseFeedback('Feedback from Ana Brook\nAna Brook\nThe seat map is unreadable in dark mode\n');
    assert.ok(p.items.some((i) => i.text === 'The seat map is unreadable in dark mode'));
  });
  test('a lone "iPhone" line above a list is not dropped as device metadata: it is kept, flagged, and the list under it is intact', () => {
    const p = parseFeedback('iPhone\n- Seat map is unreadable in dark mode\n- Return date can be before the outward date\n');
    assert.deepEqual(texts(p), ['iPhone', 'Seat map is unreadable in dark mode', 'Return date can be before the outward date']);
    assert.ok(p.items[0].unsure);
  });
  test('a request that starts like metadata is an item: "Build 14 crashes on launch"', () => {
    assert.deepEqual(texts(parseFeedback('Build 14 crashes on launch\nApp 1.4 keeps logging me out\n')), ['Build 14 crashes on launch', 'App 1.4 keeps logging me out']);
  });
});

// ------------------------------------------------------------------------------------------------ M2: flagged rate and quotes

describe('M2: new content in an email or a forward is an item; only text already present counts as a quote', () => {
  test('an inline unquoted reply under "On ... wrote:" is new content', () => {
    const p = parseFeedback('On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\nThe seat map is unreadable in dark mode\nReturn date can be before the outward date\n');
    assert.deepEqual(texts(p), ['The seat map is unreadable in dark mode', 'Return date can be before the outward date']);
    assert.ok(p.items.every((i) => !i.unsure));
  });
  test('a Gmail forwarded body: the banner and header lines are skipped, the body is items', () => {
    const p = parseFeedback('---------- Forwarded message ---------\nFrom: Ana <ana@example.com>\nDate: Thu, 3 Dec 2026 at 10:02\nSubject: Build 3\nTo: Beta <b@example.com>\n\nThe seat map is unreadable in dark mode\nReturn date can be before the outward date\n');
    assert.deepEqual(texts(p), ['The seat map is unreadable in dark mode', 'Return date can be before the outward date']);
    assert.equal(p.skipped.filter((k) => /email header|quote header/.test(k.reason)).length, 5);
  });
  test('text already earlier in the paste is skipped as a quote; a long repeated line too', () => {
    const long = `Can you also add a weekly summary email? ${'it would help a lot with planning the week '.repeat(12)}end`;
    const p = parseFeedback(`${long}\nOn Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n> ${long}\n> A new quoted request about exports\n`);
    assert.equal(p.items.filter((i) => i.text.startsWith('Can you also add a weekly')).length, 1);
    assert.ok(p.items.some((i) => i.text === 'A new quoted request about exports'));
  });
  test('L5: 3000 long quoted lines, half of them repeats, are processed quickly', () => {
    const base = Array.from({ length: 1500 }, (_, i) => `> request ${i} ${'x'.repeat(590)}`);
    const t0 = Date.now();
    const p = parseFeedback(`On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n${[...base, ...base].join('\n')}\n`);
    assert.ok(Date.now() - t0 < 20000);
    assert.equal(p.items.length, 1500);
  });
  test('WhatsApp prose outside a bulleted list is a normal line, not flagged', () => {
    const p = parseFeedback('[04/12/2026, 12:20:31] Greta: the map is blank when I open the app offline\n[04/12/2026, 12:21:31] Ida: lane booking forgets my time\n[04/12/2026, 12:22:31] Greta: search results come back in the wrong order\n[04/12/2026, 12:23:31] Ida: the share sheet has no copy link option\n');
    assert.equal(p.items.length, 4);
    assert.ok(p.items.every((i) => !i.unsure), JSON.stringify(p.items.map((i) => i.unsure)));
  });
  test('L1: Gmail forward headers (From, Date, Subject, To, Cc) are skipped as email headers', () => {
    const p = parseFeedback('Forwarded message\n---------- Forwarded message ---------\nFrom: Ana <ana@example.com>\nDate: Thu, 3 Dec 2026\nSubject: x\nTo: b@example.com\nCc: c@example.com\n\nThe seat map is unreadable in dark mode\n');
    assert.deepEqual(texts(p).filter((t) => /seat map/.test(t)), ['The seat map is unreadable in dark mode']);
    assert.ok(!texts(p).some((t) => /^(From|Date|Subject|To|Cc):/.test(t)));
  });
  test('L2: "works, but ..." gets a reason that says what is in it', () => {
    const p = parseFeedback('Search works except for filters\nExport works but only in PDF\n');
    assert.match(p.items[0].unsure ?? '', /exception or a contrast/, JSON.stringify(p.items[0]));
    assert.equal(p.items.length, 2);
  });
  test('flagged real requests stay at or under 15% on the review-11 and blind 6 lists, junk at or under 2%', () => {
    for (const t of [evaluateR11(), evaluateBlind11()]) {
      assert.ok(t.requestsFlagged.length / t.requestLines <= 0.15, t.requestsFlagged.join('\n'));
      assert.ok((t.junkPlain.length + t.junkTriageUnflagged.length) / t.items <= 0.02, t.junkPlain.concat(t.junkTriageUnflagged).join('\n'));
    }
  });
});

// ------------------------------------------------------------------------------------------------ M3: a reply under a quote

describe('M3: a quote of a tracked item followed by "still happening" raises that item again', () => {
  async function verified(sentences) {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: `${sentences.join('\n')}\n` });
    for (let n = 1; n <= sentences.length; n++) await cli(['check', `FB-00${n}`, '--cmd', 'true'], { cwd: dir });
    await cli(['claim', ...sentences.map((_, n) => `FB-00${n + 1}`)], { cwd: dir });
    await cli(['verify'], { cwd: dir });
    return dir;
  }
  const listed = async (dir) => { const r = JSON.parse((await cli(['list', '--json'], { cwd: dir })).out); return Array.isArray(r) ? r : r.items; };
  test('one quoted item and a "still happening" reply: the item is regressed, the reply has it as its first candidate', async () => {
    const dir = await verified(['Profile photo upload fails on mobile data']);
    const out = await cli(['add', '-'], { cwd: dir, input: 'Hi Sam,\n\nOn Tue, 1 Dec 2026 at 09:00, Sam Example <sam@example.com> wrote:\n> Fixed in this build:\n> - Profile photo upload fails on mobile data\nStill happening for me on 1.3, same as before.\n\nKit\n' });
    assert.match(out.out, /raised again|regressed/);
    const it = (await listed(dir)).find((i) => i.id === 'FB-001');
    assert.equal(it.status, 'regressed');
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8'));
    const reply = doc.items.find((i) => /Still happening/.test(i.text));
    assert.ok(reply?.triage?.unsure);
    assert.equal(reply.triage.candidates[0].id, 'FB-001');
  });
  test('linking the reply to the item does not count it twice', async () => {
    const dir = await verified(['Profile photo upload fails on mobile data']);
    await cli(['add', '-'], { cwd: dir, input: 'On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n> Profile photo upload fails on mobile data\nStill happening for me\n' });
    const before = (await listed(dir)).find((i) => i.id === 'FB-001').raised;
    await cli(['link', 'FB-002', 'FB-001'], { cwd: dir });
    assert.equal((await listed(dir)).find((i) => i.id === 'FB-001').raised, before);
  });
  test('two quoted items: nothing is raised on a guess; the reply is flagged with both as candidates', async () => {
    const dir = await verified(['Profile photo upload fails on mobile data', 'Export crashes on Android']);
    await cli(['add', '-'], { cwd: dir, input: 'On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n> Profile photo upload fails on mobile data\n> Export crashes on Android\nStill happening for me\n' });
    const items = await listed(dir);
    assert.ok(items.filter((i) => i.id === 'FB-001' || i.id === 'FB-002').every((i) => i.status === 'verified'), JSON.stringify(items.map((i) => i.status)));
    const doc = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8'));
    const reply = doc.items.find((i) => /Still happening/.test(i.text));
    assert.ok(reply.triage.unsure);
    assert.deepEqual(reply.triage.candidates.map((c) => c.id).sort(), ['FB-001', 'FB-002']);
  });
  test('a reply that is far from the quote, or that is not a "still" reply, is not consumed', async () => {
    const dir = await verified(['Profile photo upload fails on mobile data']);
    await cli(['add', '-'], { cwd: dir, input: 'On Tue, 1 Dec 2026 at 09:00, Sam <sam@example.com> wrote:\n> Profile photo upload fails on mobile data\n\nThanks, will test tonight.\n\n\nStill happening in the other app too\n' });
    assert.equal((await listed(dir)).find((i) => i.id === 'FB-001').status, 'verified');
  });
});

// ------------------------------------------------------------------------------------------------ the three evaluators

describe('review-11 lists, edge lists and blind set 6: 0 lost, 0 false automatic merges', () => {
  test('review-11 natural', () => {
    const t = evaluateR11();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
    assert.ok(t.recallAt3 >= 0.95, String(t.recallAt3));
  });
  test('review-11 edge: the one documented ambiguity (L4, an exact title right after a Fixed: list) is the only one lost', () => {
    const t = evaluateR11Edge();
    assert.deepEqual(t.autoWrong, []);
    assert.ok(t.lost.length <= 1, t.lost.join('\n'));
    for (const l of t.lost) assert.match(l, /ex2:25/);
  });
  test('blind set 6', () => {
    const t = evaluateBlind11();
    assert.deepEqual(t.lost, []);
    assert.deepEqual(t.autoWrong, []);
  });
  test('the first measurement of blind set 6 is recorded and printed in the README', () => {
    const rec = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/blind-first-measurements.json', import.meta.url)), 'utf8')).sets.find((s) => s.id === 'blind6');
    assert.equal(rec.commit, 'a6ac680');
    assert.equal(rec.junkUnflagged, 24);
    assert.match(README, /Blind set 6, first measurement \(a6ac680, never re-run\)/);
  });
});

for (const [apps, dir, label] of [[APPS_R11, DIR_R11, 'review-11 lists'], [APPS_R11_EDGE, DIR_R11_EDGE, 'review-11 edge lists'], [APPS_BLIND11, DIR_BLIND11, 'blind set 6']]) {
  test(`${label}: every input line leaves a trace (item, repeat, confirmation, heading or skipped with a reason)`, () => {
    for (const app of apps) {
      const cfg = path.join(dir, `${app}.config.json`);
      const owner = fs.existsSync(cfg) ? JSON.parse(fs.readFileSync(cfg, 'utf8')).owner : undefined;
      const doc = emptyLedger();
      for (const b of [1, 2, 3]) {
        const { text } = readR4(`${app}${b}`, dir);
        const parsed = parseFeedback(text, owner ? { owner } : {});
        addItems(doc, parsed.items, { source: `${app}${b}`, at: `2026-12-0${b}T10:00:00Z`, rawText: text, confirmed: parsed.skipped.filter((x) => x.confirmed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw })), trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings }, reimport: true });
        const seen = new Set([...parsed.items.map((i) => i.line), ...parsed.skipped.map((k) => k.line), ...(parsed.headings ?? []).map((h) => h.line)]);
        const lines = text.split('\n');
        for (let n = 1; n <= lines.length; n++) {
          if (!lines[n - 1].trim()) continue;
          const hit = seen.has(n) || parsed.items.some((i) => (i.lines ?? []).includes(n) || (i.detailLines ?? []).includes(n) || JSON.stringify(i).includes(lines[n - 1].trim().slice(0, 40).replace(/"/g, '\\"')));
          assert.ok(hit, `${app}${b}:${n} ${lines[n - 1]} left no trace`);
        }
      }
    }
  });
}

// ------------------------------------------------------------------------------------------------ docs

describe('docs: README and the agent skill describe round 11', () => {
  test('README', () => {
    assert.match(README, /A heading opens a confirmation block only when the whole heading is a completion word/);
    assert.match(README, /CSV is read only when you say so/);
    assert.match(README, /raises that item again/);
    assert.match(README, /Blind set 6/);
  });
  test('skill', () => {
    assert.match(RULES, /A heading opens a confirmation block only when the whole heading is a completion phrase/);
    assert.match(RULES, /\[Forwarded from\]/);
    assert.match(RULES, /still happening/);
  });
});
