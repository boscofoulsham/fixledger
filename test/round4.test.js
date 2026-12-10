// Regression tests for the round 4 review (REVIEW-4): one block per finding.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RULES } from '../src/agent.js';
import { SCREENSWEEP_CHECK_IDS, runCheck } from '../src/checks.js';
import { compare } from '../src/match.js';
import { isExactConfirmation, parseFeedback as parseRaw } from '../src/parser.js';
import { csvAware } from './helpers.js';
const parseFeedback = csvAware(parseRaw);
import { APPS, APPS_R3 } from './eval-r2-lib.js';
import { APPS_R4, evaluateR4, listCheck, readR4 } from './eval-r4-lib.js';
import { cli, project, tmpDir, write } from './helpers.js';

const fixture = (rel) => fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url));
const json = (r) => JSON.parse(r.out);
const tsv = (name) => fs.readFileSync(fixture(`r4/probes/${name}.tsv`), 'utf8').trim().split('\n').map((l) => l.split('\t'));
const items = async (dir) => json(await cli(['list', '--json'], { cwd: dir }));
const texts = (input) => parseFeedback(input).items.map((i) => i.text);
const R4 = evaluateR4();

// ------------------------------------------------------------------------------------------------ H1

describe('H1: a non-empty line is dropped only if it is blank, punctuation, emoji, a tick or an exact confirmation', () => {
  const probe = fs.readFileSync(fixture('r4/probes/lost-lines.txt'), 'utf8');
  test('the reviewer probe: every request line of lost-lines.txt is kept (the 10 "confirmations" and the rest)', () => {
    const p = parseFeedback(probe);
    assert.deepEqual(p.skipped.map((s) => s.text), ['- FIXED', '- search works now']);
    const wanted = probe.split('\n').filter((l) => l.trim() && !/^- (?:FIXED|search works now)$/.test(l));
    assert.equal(p.items.length, wanted.length);
    for (const l of ['make the Send later toggle work again', 'get push notifications working again', "make the register work again on the iPad, it's blank", 'Make the order card print work again', 'make the share button look good again', 'widget for the home screen 👍', 'dark mode for the map would be amazing 🎉', 'add a share button 🙌', 'export to CSV ✅', 'offline mode for the favourites 👍', 'SEARCH BROKEN AGAIN', 'LOGIN LOOP']) {
      assert.ok(p.items.some((i) => i.text === l), l);
    }
  });

  const kept = [
    'make the Send later toggle work again', 'get X working again', 'bring the sync back to working order', 'Make the order card print work again',
    'widget for the home screen 👍', 'add a share button 🙌', 'export to CSV ✅', 'dark mode for the map would be amazing 🎉', 'offline mode ✔', 'wow 👍', 'a new filter ☑', 'night mode ✓',
    'SEARCH BROKEN AGAIN', 'LOGIN LOOP', 'CRASH ON ROTATE',
    'works again', 'search fixed again', 'login works but logout does not', 'fixed? not for me', 'works for me, please add an undo', 'done, but make the font bigger',
    'works now, can you also add dark mode', 'sorted - still slow though', 'fix the search', 'works great on mobile but crashes on desktop',
    'photos take ages to load', 'half of it works', 'it only works on Chrome', 'search works only after a refresh', 'nothing works', 'does it work?', '404',
  ];
  for (const line of kept) {
    test(`kept: ${line}`, () => {
      for (const around of ['- first real request here\n%\n- second real request here\n- third real request here\n', 'first real request here\nsecond real request here\n%\nthird real request here\nfourth real request here\n']) {
        const p = parseFeedback(around.replace('%', line));
        const hit = p.items.some((i) => i.text.includes(line.slice(0, 20)));
        assert.ok(hit, `${JSON.stringify(around)} skipped: ${JSON.stringify(p.skipped)}`);
      }
    });
  }
  const dropped = ['works', 'Works!', 'Fixed', 'FIXED', 'FIXED, THANKS', 'done', 'sorted', 'login works', 'search works now', 'login fixed, thanks', 'favicon fixed 👍', 'the header is fixed', 'checkout works now ✅', '---', '!!!', '👍', '✓', '🙌🎉', '1.', '•'];
  for (const line of dropped) {
    test(`dropped (blank, punctuation, emoji, tick or exact confirmation): ${line}`, () => {
      const p = parseFeedback(`- first real request here\n${line}\n- second real request here\n- third real request here\n`);
      assert.equal(p.items.length, 3, `kept ${JSON.stringify(p.items.map((i) => i.text))}`);
    });
  }
  test('isExactConfirmation: only works/fixed/done/sorted with an optional subject, now and thanks', () => {
    for (const t of ['works', 'Fixed', 'login works now', 'done', 'sorted, thanks', 'the search is fixed', 'checkout working 👍', 'FIXED']) assert.equal(isExactConfirmation(t), true, t);
    for (const t of ['works again', 'still works', 'fixed but slow', 'please fix', 'make it work', 'works?', 'FIXED AGAIN', 'works 👍 add dark mode', 'a 👍', 'good now', 'looks great', 'half works', 'not fixed']) assert.equal(isExactConfirmation(t), false, t);
  });
  test('a trailing emoji never makes a line a confirmation, and a tick glyph on a request flags it', () => {
    const p = parseFeedback('- add a share button 🙌\n- export to CSV ✅\n- widget for the home screen 👍\n- x request\n');
    assert.equal(p.items.length, 4);
    assert.equal(p.items[0].unsure, undefined);
    assert.match(p.items[1].unsure, /tick/);
    // a short remark with an emoji and no request in it is flagged (it may be a reaction), never dropped
    assert.match(p.items[2].unsure, /emoji/);
  });
  test('a ticked box is dropped only when its text is an exact confirmation', () => {
    assert.deepEqual(texts('- [x] add an undo button\n- [x] the export button\n- [x] login works\n- other request here\n'), ['add an undo button', 'the export button', 'other request here']);
    assert.match(parseFeedback('- [x] add an undo button\n- b\n- c\n').items[0].unsure, /ticked/);
  });
  test('short ALL-CAPS lines are items, and headings only when a list follows', () => {
    assert.deepEqual(texts('SEARCH BROKEN AGAIN\n- other thing\n- third thing\n'), ['SEARCH BROKEN AGAIN', 'other thing', 'third thing']);
    const unsure = parseFeedback('SETTINGS\nthe toggle is stuck here\n- another request\n- third request\n').items;
    assert.equal(unsure[0].text, 'SETTINGS');
    assert.match(unsure[0].unsure, /ALL-CAPS/);
    const heading = parseFeedback('SETTINGS\n- dark toggle is missing\n- font too small\n').items;
    assert.deepEqual(heading.map((i) => [i.text, i.tags]), [['dark toggle is missing', ['settings']], ['font too small', ['settings']]]);
    // a problem word in the title makes it a request even with a list under it
    assert.equal(parseFeedback('SEARCH BROKEN AGAIN\n- on ios\n- on android\n').items[0].text, 'SEARCH BROKEN AGAIN');
    assert.deepEqual(parseFeedback('BUGS\n- a thing is wrong\n- b thing is wrong\n').items.map((i) => i.tags[0]), ['bugs', 'bugs']);
    assert.equal(parseFeedback('BUG IN CHECKOUT\n- total is wrong\n- other one\n').items[0].text, 'BUG IN CHECKOUT');
    assert.ok(parseFeedback('POSTCODE LOOKUP\n').items[0].unsure);
    assert.match(parseFeedback('- a request here\n- another request\n- third request\nPOSTCODE LOOKUP\n- a fourth request\n').items[3]?.text ?? '', /request|POSTCODE/);
  });
  test('chat lines that mention a problem are flagged, not dropped (title with a dash, "so ... goes", closing remarks)', () => {
    for (const l of ['Round 3 - search is broken again', 'so first thing, the sign in screen flashes white for a second before it goes dark', 'let me know if the login is broken again', 'here are my notes, the search still shows nothing']) {
      const p = parseFeedback(`- a real request here\n- another real request\n${l}\n- third real request here\n`);
      assert.ok(p.items.some((i) => i.text === l), `${l}: ${JSON.stringify(p.skipped)}`);
    }
  });
  test('requests lost on every line of every labelled list (r2, r3, r4 and my m1-m8): 0', () => {
    const lost = [];
    const check = (dir, names, kindOk) => {
      for (const n of names) {
        const raw = fs.readFileSync(`${dir}${n}.spec`, 'utf8').replace(/\n$/, '').split('\n');
        const labelled = raw.map((l) => {
          const i = l.lastIndexOf('  ## ');
          return { content: i >= 0 ? l.slice(0, i) : l, label: i >= 0 ? l.slice(i + 5).trim() : '?' };
        });
        const p = parseFeedback(`${labelled.map((l) => (l.label === 'B' ? '' : l.content)).join('\n')}\n`);
        const seen = new Set(p.items.map((i) => i.line));
        const inDetail = new Set(p.items.flatMap((i) => i.detail));
        labelled.forEach((l, idx) => {
          if (!kindOk(l.label.split(':')[0])) return;
          if (!seen.has(idx + 1) && ![...inDetail].some((d) => l.content.includes(d.trim().slice(0, 25)))) lost.push(`${n}:${idx + 1} ${l.content}`);
        });
      }
    };
    const all = (a) => a.flatMap((x) => [1, 2, 3].map((b) => `${x}${b}`));
    check(fixture('r2/'), [...all(APPS), 'm1', 'm2'], (k) => ['N', 'R', 'W'].includes(k));
    check(fixture('r3/'), [...all(APPS_R3), 'm3', 'm4', 'm5', 'm6'], (k) => ['N', 'R', 'W'].includes(k));
    check(fixture('r4/specs/'), [...all(APPS_R4), 'm7', 'm8'], (k) => ['N', 'NS', 'R', 'RS', 'S', 'W'].includes(k));
    assert.deepEqual(lost, []);
  });
  test(`the reviewer's 12 lists: requests lost ${R4.lost.length}, folded into detail ${R4.folded.length}, of ${R4.requestLines} request lines`, () => {
    assert.deepEqual(R4.lost, []);
    assert.deepEqual(R4.folded, []);
    assert.equal(R4.requestLines, 303);
  });
  test('add lists every skipped line with its reason (a request in the list can still be added by hand)', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- login works now\n- real request one\n- real request two\n' });
    assert.match(r.out, /confirmed working \(not an item; matches no item\): "login works now"/);
    assert.match(r.out, /Skipped 1 non-item line/);
    // every other skipped line is listed too, with its reason (round 5 M2: a plain `add` printed only a count)
    const g = await cli(['add', '-', '--source', 'g'], { cwd: dir, input: 'Hi Claude,\n- another request here\n- one more request here\nThanks!\n' });
    assert.match(g.out, /skipped line 1 \(greeting\): Hi Claude,/);
    assert.match(g.out, /skipped line 4 \(sign-off\): Thanks!/);
  });
});

// ------------------------------------------------------------------------------------------------ H2

describe('H2: numbered, lettered and roman sections', () => {
  const gm = `1. Orders page
   a. orders from yesterday still show as "today"
   b. the pickup time column is cut off on the iPad
   c. sort by pickup time, not order time
2. The total on the order card ignores the discount
   - happens only for the 10% staff discount
   - fine for loyalty
3. Product list
   a. Sourdough shows twice
   b. Allergen icons are missing on rye
4. Printing the daily bake sheet cuts off the last column
9. Login
   i. the session times out after 5 minutes, we're kneading dough, give us an hour
   ii. password reset email goes to spam
   iii. the reset link expires too fast
   iv. remember me does not remember
10. The weekly report shows revenue in USD
`;
  test('a label with children is a tag; each lettered or roman request is its own item', () => {
    const p = parseFeedback(gm);
    const want = [
      ['orders from yesterday', 'orders-page', 0], ['the pickup time column', 'orders-page', 0], ['sort by pickup time', 'orders-page', 0],
      ['The total on the order card', '', 2], ['Sourdough shows twice', 'product-list', 0], ['Allergen icons', 'product-list', 0],
      ['Printing the daily bake sheet', '', 0], ['the session times out', 'login', 0], ['password reset email', 'login', 0],
      ['the reset link expires', 'login', 0], ['remember me does not', 'login', 0], ['The weekly report', '', 0],
    ];
    assert.equal(p.items.length, want.length);
    want.forEach(([prefix, tags, detail], i) => {
      assert.ok(p.items[i].text.startsWith(prefix), `${i}: ${p.items[i].text}`);
      assert.equal(p.items[i].tags.join(), tags, p.items[i].text);
      assert.equal(p.items[i].detail.length, detail, p.items[i].text);
    });
    assert.equal(p.items.filter((i) => i.unsure).length, 0);
  });
  test('ii. iii. iv. v. vi. are markers (also in capitals and with a bracket)', () => {
    assert.deepEqual(texts('i. one thing\nii. two things\niii. three things\niv. four things\nv. five things\nvi. six things\nIX. nine things\nii) bracketed\n(iii) wrapped'), [
      'one thing', 'two things', 'three things', 'four things', 'five things', 'six things', 'nine things', 'bracketed', 'wrapped',
    ]);
  });
  test('a request with sub-bullets stays one item with detail; a short verbless line with short sub-items is flagged', () => {
    const a = parseFeedback('- Fix the login page\n  - on mobile\n  - on desktop\n- other request\n').items;
    assert.deepEqual([a[0].text, a[0].detail, a[0].unsure], ['Fix the login page', ['on mobile', 'on desktop'], undefined]);
    const b = parseFeedback('- Login screen shows a blank page\n  - happens on ios\n  - after reset\n- Other request is broken\n').items;
    assert.equal(b[0].text, 'Login screen shows a blank page');
    assert.equal(b[0].detail.length, 2);
    // round 5: sub-items that read as detail keep the parent an ordinary item with detail; nothing becomes a tag
    assert.equal(b[0].unsure, undefined);
    assert.deepEqual(b[0].tags, []);
  });
  test('a bullet whose sub-items all read as requests stays an item (flagged) and so do its sub-items; the tag ends with it', () => {
    const p = parseFeedback('- Settings\n  - the toggle is missing here\n  - font is far too small\n- Search is slow on large lists\n').items;
    assert.deepEqual(p.map((i) => [i.text.slice(0, 18), i.tags.join()]), [['Settings', ''], ['the toggle is miss', 'settings'], ['font is far too sm', 'settings'], ['Search is slow on ', '']]);
    assert.match(p[0].unsure, /section title/);
    assert.match(p[1].unsure, /sub-item of "Settings": detail of it, or a separate request/);
    assert.equal(p[3].unsure, undefined);
  });
  test('remove refuses an item with detail lines, shows them, and --force keeps them in "removed"', async () => {
    const dir = await project({ 'gm.txt': gm.replace('2. The total on the order card ignores the discount', '2. Totals').replace('3. Product list', '3. Pricing').replace('   a. Sourdough shows twice\n   b. Allergen icons are missing on rye\n', '') });
    await cli(['add', 'gm.txt'], { cwd: dir });
    const item = (await items(dir)).find((i) => i.detail.length > 0);
    assert.ok(item, 'an item with detail');
    const refuse = await cli(['remove', item.id], { cwd: dir });
    assert.equal(refuse.code, 2);
    assert.match(refuse.err, /has 2 detail lines/);
    assert.match(refuse.err, /happens only for the 10% staff discount/);
    assert.match(refuse.err, /--force/);
    assert.ok((await items(dir)).some((i) => i.id === item.id));
    const dry = await cli(['remove', item.id, '--dry-run'], { cwd: dir });
    assert.equal(dry.code, 2);
    const forced = await cli(['remove', item.id, '--force', '--reason', 'title'], { cwd: dir });
    assert.equal(forced.code, 0, forced.err);
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, '.fixledger', 'ledger.json'), 'utf8'));
    assert.deepEqual(ledger.removed.at(-1).detail, ['happens only for the 10% staff discount', 'fine for loyalty']);
  });
  test('--decide "remove" refuses an item with detail lines unless it says "remove force"', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Login loop\n  - happens on ios\n  - after reset\n- other request\n' });
    fs.writeFileSync(path.join(dir, 'd.txt'), 'FB-001 remove\n');
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.txt:1/);
    assert.match(r.err, /nothing was changed/);
    fs.writeFileSync(path.join(dir, 'd.txt'), 'FB-001 remove force\n');
    assert.equal((await cli(['triage', '--decide', 'd.txt'], { cwd: dir })).code, 0);
    assert.equal((await items(dir)).length, 1);
  });
  test('the reviewer repro on gm1.txt: add, show, remove', async () => {
    const dir = await project();
    const { text } = readR4('gm1');
    fs.writeFileSync(path.join(dir, 'gm1.txt'), text);
    const add = await cli(['add', 'gm1.txt'], { cwd: dir });
    assert.doesNotMatch(add.out, /added {6}Orders page/);
    const all = await items(dir);
    assert.ok(all.some((i) => i.text.startsWith('orders from yesterday') && i.tags.includes('orders-page')));
    assert.equal(all.filter((i) => /^(Orders page|Product list|Login)$/.test(i.text)).length, 0);
  });
  test('SKILL.md tells the agent about sections and --force', () => {
    assert.match(RULES, /numbered\s+section/);
    assert.match(RULES, /--force/);
  });
});

// ------------------------------------------------------------------------------------------------ H3

describe('H3: texts that differ in direction or degree never merge automatically', () => {
  const over = tsv('overcorrection-pairs');
  test('16 over-correction pairs from the reviewer: none automatic, each labelled possible over-correction/opposite', () => {
    assert.equal(over.length, 16);
    // the real call is compare(new text, earlier wording): the "too X" marker counts on the new side only (round 5 L2)
    for (const [a, b] of over) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.ok(c.blockers.some((x) => /^possible (?:over-correction\/)?opposite/.test(x)), `${a} | ${b}: ${c.blockers}`);
      assert.equal(compare(a, b).auto, false);
    }
    assert.ok(over.slice(0, 14).every(([a, b]) => compare(b, a).blockers.some((x) => /over-correction/.test(x))));
  });
  test('41 opposite pairs from the reviewer: none automatic', () => {
    const rows = tsv('opposite-pairs');
    assert.equal(rows.length, 41);
    for (const [a, b] of rows) assert.equal(compare(a, b).auto, false, `${a} | ${b}`);
  });
  test('across comparative forms and degrees', () => {
    for (const [a, b] of [
      ['Make the text bigger', 'The text is too small now'],
      ['Make the text smaller', 'The text is too big now'],
      ['Make the app faster', 'The app is too fast now'],
      ['Slow down the animation', 'The animation is too slow'],
      ['Show fewer notifications', 'Too few notifications now'],
      ['Show more results per page', 'Too many results per page now'],
      ['Make the border thicker', 'The border is too thick now'],
      ['Change Gig to Concert everywhere', 'Change Concert back to Gig everywhere'],
      ['Remove the dark mode toggle', 'Put the dark mode toggle back'],
      ['Revert the header to the old logo', 'Change the header logo'],
      ['The banner should disappear quickly', 'The banner disappears quickly'],
      ['Tabs should keep their order', 'Tabs keep their order'],
    ]) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.ok(c.blockers.length > 0, `${a} | ${b}`);
    }
  });
  test('true repeats: the same sentence merges; the same words and direction are unblocked candidates', () => {
    assert.equal(compare('- Make the font bigger on the projector', 'Make the font bigger on the projector').auto, true);
    assert.equal(compare('make the font bigger on the projector!', 'Make the font bigger on the projector').auto, false);
    for (const [a, b] of [
      ['Make the font bigger on the projector', 'Make the font larger on the projector'],
      ['Make the font bigger on the projector', 'Make the font bigger on the projector please'],
      ['Bring back the old menu', 'Bring back the old menu please'],
      ['Ticking a name scrolls back to the top', 'Ticking a name scrolls back to the top again'],
    ]) {
      const c = compare(b, a);
      assert.equal(c.auto, false, `${a} | ${b}`);
      assert.deepEqual(c.blockers, [], `${a} | ${b}`);
      assert.ok(c.score >= 0.75, `${a} | ${b}: ${c.score}`);
    }
  });
  test('the reviewer repro: a verified "bigger" item is not re-raised by "too big now"', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Make the font bigger on the projector\n- other request one\n' });
    await cli(['check', 'FB-001', '--cmd', 'true'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- The font on the projector is too big now\n- another request two\n' });
    assert.doesNotMatch(r.out, /FB-001 re-raised/);
    const list = await items(dir);
    assert.equal(list.find((i) => i.id === 'FB-001').status, 'verified');
    assert.equal(list.find((i) => i.id === 'FB-001').raised, 1);
    const t = await cli(['triage', '--format', 'compact'], { cwd: dir });
    assert.match(t.out, /possible over-correction\/opposite \("too big"\)/);
    assert.match(t.out, /FB-001/);
  });
  test('triage hints point at supersede for an over-correction candidate', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Make the logo larger in the header\n- other request one\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- The logo in the header is too large now\n- another request two\n' });
    const t = await cli(['triage'], { cwd: dir });
    assert.match(t.out, /asks for the opposite of FB-001/);
  });
  test('the agent instructions name the label', () => {
    assert.match(RULES, /possible over-correction\/opposite/);
  });
  test(`on the reviewer's 12 lists: false automatic merges ${R4.autoWrong.length}, automatic ${R4.autoCorrect}`, () => {
    assert.deepEqual(R4.autoWrong, []);
    assert.equal(R4.autoCorrect, 0); // automatic merging is exact identity only since round 5
  });
});

// ------------------------------------------------------------------------------------------------ M1

describe('M1: chat formats', () => {
  const kind = (line, around = '- real request one\n- real request two\n- real request three') => {
    const p = parseFeedback(`${around}\n${line}\n- real request four\n`);
    const hit = p.items.find((i) => i.line === 4);
    return hit ? (hit.unsure ? 'flagged' : 'item') : 'skipped';
  };
  const skipped = [
    'Tom Okafor  9:58 AM', 'Priya Shah  10:03 AM', 'Tom Okafor  2:30 PM', 'Priya Shah [9:58 AM]', 'Rafael Okonkwo    Yesterday 17:05', 'Tessa Marlow    Mon 09:12', 'Rafael Okonkwo    9/12 11:40', 'Ana Ruiz (She/Her)  10:15',
    '[28/11/2026, 08:15:00] Ana Ruiz: <Media omitted>', '<Media omitted>', '‎image omitted', '[28/11/2026, 08:24:00] Marc Vidal: This message was deleted', 'This message was deleted',
    'You deleted this message', '02/12/2026, 07:39 - Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.',
    '[02/12/2026, 07:39:11] Messages and calls are end-to-end encrypted. No one outside of this chat can read them.',
    'also', 'Also', '[28/11/2026, 09:02:13] Ana Ruiz: also', 'hola! some from me', '[28/11/2026, 08:20:45] Marc Vidal: hola! some from me', 'Danke!', 'cheers', 'cheers!', 'Gracias', 'merci', 'thx',
    '3 replies', '1 reply', ':+1: 2', ':white_check_mark: 1', '👍 2', 'Reply', 'Edited', 'Forwarded', '[Image]', 'Begin conversation',
    '[28/11/2026, 09:09:30] Ana Ruiz: 👍', 'yeah', 'mm', 'what else, um',
  ];
  for (const l of skipped) {
    test(`skipped: ${l}`, () => {
      assert.equal(kind(l), 'skipped');
    });
  }
  test('chat prefixes are stripped from item text, and requests behind them are kept', () => {
    assert.deepEqual(texts('[28/11/2026, 08:14:11] Ana Ruiz: favourites list forgets my beaches after I close the app\n02/12/2026, 08:43 - Marc Vidal: the swell chart labels overlap\n[28/11/2026, 08:20] Ana Ruiz: - dark mode please\n[00:00:09] so the sign in screen flashes white\n'), [
      'favourites list forgets my beaches after I close the app', 'the swell chart labels overlap', 'dark mode please', 'so the sign in screen flashes white',
    ]);
    assert.deepEqual(texts('the app crashes on rotate (edited)\nmore text here\n'), ['the app crashes on rotate', 'more text here']);
  });
  test('L3: the same message pasted again with a new timestamp is recognised without triage', async () => {
    const dir = await project();
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '[28/11/2026, 08:14:11] Ana Ruiz: favourites list forgets my beaches after I close the app\n[28/11/2026, 08:14:20] Ana Ruiz: another request here\n' });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '[02/12/2026, 07:41:55] Ana Ruiz: favourites list forgets my beaches after I close the app\n[02/12/2026, 07:42:20] Ana Ruiz: third request here\n' });
    assert.match(r.out, /FB-001 re-raised/);
  });
  test('email quoted lines (">") are kept, flagged, never merged automatically; only a quote that repeats an earlier line of the paste is skipped (round 10)', async () => {
    const p = parseFeedback('- real request here\n> Hi Hannah, build 3 is up. Changed "Concert" back to "Gig".\n- another real one\n> - Week starts on Monday now\n- third one here\n');
    const q = p.items.filter((i) => /quoted/.test(i.unsure ?? ''));
    assert.equal(q.length, 2);
    assert.equal(q[1].text, 'Week starts on Monday now');
    const run = parseFeedback('- real request here\n- another real one\n- third one here\n> Hi Hannah, build 3 is up.\n>> - Week starts on Monday now\n>\n> - real request here\n');
    assert.equal(run.items.filter((i) => /quoted/.test(i.unsure ?? '')).length, 2);
    assert.equal(run.skipped.filter((k) => /^quoted email content \(the same text is earlier/.test(k.reason)).length, 1);
    const dir = await project();
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- Week starts on Monday now\n- other request\n' });
    const r = await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- fresh request one\n- fresh request two\n- fresh request three\n> - Week starts on Monday now\n- fresh four\n' });
    assert.doesNotMatch(r.out, /FB-001 re-raised/);
    assert.match(r.out, /quoted email text, the same as FB-001: skipped/);
  });
  test('a chat header must be a name and a time: other lines with a time are items', () => {
    assert.equal(kind('Timer 5:00'), 'flagged'); // no request or problem in it: flagged since round 7
    assert.equal(kind('reminder fires at 9:00 AM'), 'item');
    assert.equal(kind('Priya  9:58 AM'), 'flagged');
  });
  test('confirmations in chat are flagged when they are not exact', () => {
    for (const l of ['postage is in the total now, nice', 'promo codes work in lowercase now', 'map is quicker', 'crash on rotate is gone', 'thanks for removing the stars, much cleaner', 'sourdough appears once now', 'tide times right now 👌', '"Late" works', 'disclaimer is there 👍']) {
      assert.equal(kind(`- ${l}`), 'flagged', l);
    }
    assert.equal(kind('- the beach photos take ages to load'), 'item');
  });
  test(`unflagged chat on the reviewer's lists: ${R4.junkPlain.length + R4.junkTriageUnflagged.length} of ${R4.items} items (limit 1%)`, () => {
    assert.ok(R4.junkPlain.length + R4.junkTriageUnflagged.length <= Math.floor(R4.items * 0.01), [...R4.junkPlain, ...R4.junkTriageUnflagged].join('\n'));
    assert.deepEqual(R4.junkAutoMerged, []);
    assert.ok(R4.requestsFlagged.length <= Math.ceil(R4.requestLines * 0.02), R4.requestsFlagged.join('\n'));
  });
  test('Teams paste (m7) and voice-note transcript (m8), my own lists in new formats: no request lost, chat flagged or skipped', () => {
    const a = listCheck('m7');
    const b = listCheck('m8');
    assert.deepEqual([a.lost, b.lost], [[], []]);
    assert.equal(a.requests + b.requests, 22);
    assert.deepEqual(a.junkPlain, []);
    assert.ok(b.junkPlain.length <= 1, b.junkPlain.join('\n'));
  });
  test('filler headings are not tags ("couple more from me:", "two more:")', () => {
    const p = parseFeedback('- real request one\ncouple more from me:\n1. font picker is far too long\n2. back card needs a preview\ntwo more:\n- a thing to do\n- another to do\n').items;
    assert.ok(p.every((i) => i.tags.length === 0), JSON.stringify(p.map((i) => i.tags)));
    assert.equal(p.length, 5);
  });
});

// ------------------------------------------------------------------------------------------------ M2 and L8

describe('M2: screensweep check ids', () => {
  const report = (issues, screens) => JSON.stringify({ tool: 'screensweep', reportVersion: 1, screens, issues });
  const screens = [{ screen: '/', path: '/', state: 'light/small/default-text' }, { screen: '/', path: '/', state: 'dark/large/default-text' }];
  const run = (dir, check) => runCheck({ type: 'screensweep', route: '/', ...check }, { root: dir });
  test('content is a known id, and passes once the issue is fixed (the reviewer repro)', async () => {
    assert.ok(SCREENSWEEP_CHECK_IDS.includes('content'));
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([], screens) });
    const r = await run(dir, { noIssue: 'content' });
    assert.equal(r.outcome, 'pass');
    assert.doesNotMatch(r.detail, /WARNING/);
  });
  test('an id fixledger does not know fails with the valid ids unless the report has it or --allow-unknown-id is given (L7)', async () => {
    const dir = tmpDir();
    write(dir, { '.screensweep/report.json': report([], screens) });
    const r = await run(dir, { noIssue: 'brand-new-check' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /Valid ids: .*overflow/);
    const allowed = await run(dir, { noIssue: 'brand-new-check', allowUnknownId: true });
    assert.equal(allowed.outcome, 'pass');
    assert.match(allowed.detail, /WARNING/);
    write(dir, { '.screensweep/report.json': report([{ check: 'brand-new-check', path: '/', state: 'light/small/default-text', message: 'x' }], screens) });
    assert.equal((await run(dir, { noIssue: 'brand-new-check' })).outcome, 'fail');
    // an id seen in the report is known: no warning
    write(dir, { '.screensweep/report.json': report([{ check: 'brand-new-check', path: '/other', state: 's', message: 'x' }], screens) });
    const seen = await run(dir, { noIssue: 'brand-new-check' });
    assert.equal(seen.outcome, 'pass');
    assert.doesNotMatch(seen.detail, /WARNING/);
  });
  test('the list covers every id of the screensweep repo next to this one (skipped when it is not there)', (t) => {
    const cfg = '/home/claude/repos/screensweep/src/config.js';
    if (!fs.existsSync(cfg)) return t.skip('screensweep repo not present');
    const src = fs.readFileSync(cfg, 'utf8');
    const ids = [...src.slice(src.indexOf('export const CHECK_IDS'), src.indexOf('];', src.indexOf('export const CHECK_IDS'))).matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
    assert.ok(ids.length >= 12);
    assert.deepEqual(ids.filter((i) => !SCREENSWEEP_CHECK_IDS.includes(i)), []);
  });
  test('L8: "content" is reported once per route, so a state in the check does not filter it', async () => {
    const dir = tmpDir();
    const issue = { check: 'content', path: '/', state: 'dark/large/default-text', message: 'dark mode text differs' };
    write(dir, { '.screensweep/report.json': report([issue], screens) });
    const r = await run(dir, { noIssue: 'content', state: 'dark/small' });
    assert.equal(r.outcome, 'fail');
    assert.match(r.detail, /once per route/);
    // other ids keep filtering by state
    write(dir, { '.screensweep/report.json': report([{ ...issue, check: 'overflow' }], screens) });
    assert.equal((await run(dir, { noIssue: 'overflow', state: 'light/small' })).outcome, 'pass');
  });
});

// ------------------------------------------------------------------------------------------------ LOW

describe('L1 to L7', () => {
  test('L1: linking a verified item says the check has not run, not "too weak"', async () => {
    const dir = await project({ 'a.txt': 'x' });
    await cli(['add', '-', '--source', 'b1'], { cwd: dir, input: '- the star saves after reload\n- other request\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'x'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    await cli(['verify', '--build', 'b1'], { cwd: dir });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: "- the star doesn't save after reload\n- third request here\n" });
    const r = await cli(['link', 'FB-003', 'FB-001'], { cwd: dir });
    assert.match(r.out, /reported broken; the next "fixledger verify" will run its check/);
    assert.doesNotMatch(r.out, /too weak/);
  });
  test('L2: two runs of verify on one day are two builds, with their own record', async () => {
    const dir = await project({ 'a.txt': 'x' });
    await cli(['add', '-'], { cwd: dir, input: '- first request\n- second request\n' });
    await cli(['check', 'FB-001', '--grep', 'a.txt', '--contains', 'x'], { cwd: dir });
    await cli(['claim', 'FB-001'], { cwd: dir });
    const env = { FIXLEDGER_NOW: '2026-12-03T10:00:00Z' };
    await cli(['verify'], { cwd: dir, env });
    write(dir, { 'a.txt': 'y' });
    await cli(['verify'], { cwd: dir, env });
    write(dir, { 'a.txt': 'x' });
    await cli(['verify'], { cwd: dir, env });
    const builds = json(await cli(['report', '--json'], { cwd: dir })).builds;
    assert.deepEqual(builds.map((b) => b.label), ['2026-12-03', '2026-12-03-2', '2026-12-03-3']);
    assert.deepEqual(builds.map((b) => b.newlyRegressed ?? []), [[], ['FB-001'], []]);
    // an explicit label still overwrites
    await cli(['verify', '--build', 'nightly'], { cwd: dir, env });
    await cli(['verify', '--build', 'nightly'], { cwd: dir, env });
    assert.equal(json(await cli(['report', '--json'], { cwd: dir })).builds.filter((b) => b.label === 'nightly').length, 1);
  });
  test('L4: --decide refuses two decisions for one item, naming both lines', async () => {
    const dir = await project();
    await cli(['add', '-'], { cwd: dir, input: '- Sort the order list newest first\n- other request\n' });
    await cli(['add', '-', '--source', 'b2'], { cwd: dir, input: '- Sort the order list oldest first\n- third request here\n- fourth request here\n' });
    const pending = json(await cli(['triage', '--json'], { cwd: dir })).map((p) => p.id);
    fs.writeFileSync(path.join(dir, 'd.txt'), `${pending[0]} new\n${pending[0]} link FB-001\n`);
    const r = await cli(['triage', '--decide', 'd.txt'], { cwd: dir });
    assert.equal(r.code, 2);
    assert.match(r.err, /d\.txt:2: .* already has a decision on line 1/);
    assert.equal((await items(dir)).find((i) => i.id === 'FB-001').raised, 1);
  });
  test('L5: a repeat inside the same list gets the earlier item as a candidate', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- photo upload fails for HEIC files from my iPhone\n- crop tool does not let me rotate\n- the stamp preview is blurry on retina\n- address autocomplete only works for Veldmark postcodes\n- cannot save an address to my address book\n- checkout total does not include postage\n- +1 to the HEIC thing\n' });
    assert.match(r.out, /\? FB-007 {2}added, needs triage {2}\+1 to the HEIC thing\n {6}maybe FB-001 .*earlier in this list/);
    assert.equal((await cli(['link', 'FB-007', 'FB-001'], { cwd: dir })).code, 0);
  });
  test('L5 does not add noise: items of one list sharing only common words get no candidates', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '- alpha item\n- beta item\n- gamma item\n- delta item\n' });
    assert.doesNotMatch(r.out, /needs triage/);
  });
  test('L7: "back to" and "revert" on one side only is labelled', () => {
    const c = compare('change Gig to Concert everywhere', 'change Concert back to Gig everywhere');
    assert.equal(c.auto, false);
    assert.ok(c.blockers.some((b) => /possible opposite \("back to"/.test(b)), c.blockers.join(';'));
    assert.ok(compare('Revert the menu to how it was', 'Change the menu layout').blockers.some((b) => /possible opposite/.test(b)));
  });
});
