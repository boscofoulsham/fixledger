// Round 13 contract: `add` reads a plain list or a named-column table, and nothing else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, describe } from 'node:test';
import { parseList, parseTable } from '../src/parser.js';
import { cli, project } from './helpers.js';

const texts = (p) => p.items.map((i) => i.text);
const json = (r) => JSON.parse(r.out);
const ledger = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.fixledger/ledger.json'), 'utf8'));

describe('plain list: one request per line', () => {
  test('markers and checkboxes are taken off, blank lines ignored, text kept as typed', () => {
    const p = parseList('- one thing\n* two thing\n• three thing\n1. four thing\n2) five thing\n\n[ ] six thing\n[x] seven thing\neight thing\n');
    assert.deepEqual(texts(p), ['one thing', 'two thing', 'three thing', 'four thing', 'five thing', 'six thing', 'seven thing', 'eight thing']);
  });
  test('## headings are the place of the lines under them; a deeper heading nests', () => {
    const p = parseList('## Home screen\n- The title is wrong\n### Header\n- The logo is blurry\n## Settings\n- Dark mode is missing\n');
    assert.deepEqual(p.items.map((i) => i.tags), [['home-screen'], ['home-screen', 'header'], ['settings']]);
    assert.deepEqual(p.headings.map((h) => h.text), ['## Home screen', '### Header', '## Settings']);
  });
  test('every non-blank, non-heading line is an item: no chat, quote, confirmation or header reading', () => {
    const lines = ['> the keyboard covers the notes field', 'Fixed:', 'Works now, thanks', 'Dana: login does nothing', 'From: dana@example.com', 'Hi team,', 'Thanks!', 'Done', 'Sorted'];
    const p = parseList(lines.map((l) => `${l}\n`).join(''));
    assert.equal(p.items.length, lines.length);
    assert.deepEqual(p.skipped, []);
  });
  test('REVIEW-13 H1, H3: the same complaint as a quote and as a plain line gives two items, never a skipped one', () => {
    const p = parseList('> The keyboard covers the notes field\nThe keyboard covers the notes field\n## What I liked\nThe keyboard covers the notes field\n');
    assert.equal(p.items.length, 3);
    assert.deepEqual(p.skipped, []);
  });
  test('a line with no letter or digit is skipped with a reason and kept in the trace', () => {
    const p = parseList('---\n- a real request\n***\n-\n');
    assert.deepEqual(texts(p), ['a real request']);
    assert.equal(p.skipped.length, 3);
    assert.ok(p.skipped.every((s) => /no text/.test(s.reason)));
  });
  test('a pasted chat or e-mail is still added, with one warning', () => {
    const p = parseList('[07.12.26 19:04] Pip: the pause button does nothing\nOn Mon, 7 Dec 2026, Ana wrote:\n> export crashes\n');
    assert.equal(p.items.length, 3);
    assert.match(p.warning, /3 lines look like a pasted chat or email/);
    assert.equal(parseList('The pause button does nothing\n').warning, undefined);
  });
  test('an e-mail address in a line is masked in the item text', () => {
    assert.deepEqual(texts(parseList('- ask ana.lee@example.com about the invoice export\n')), ['ask a***@example.com about the invoice export']);
  });
  test('add: a repeated identical line in one list is merged, a different one is not', async () => {
    const dir = await project();
    const r = json(await cli(['add', '-', '--json'], { cwd: dir, input: 'Login does nothing\nLogin does nothing\nLogin does nothing.\n' }));
    assert.equal(r.counts.added + r.counts['needs-triage'], 2);
    assert.equal(ledger(dir).items.length, 2);
  });
  test('add prints the chat warning and still exits 0', async () => {
    const dir = await project();
    const r = await cli(['add', '-'], { cwd: dir, input: '[09:58] Pip: the pause button does nothing\n' });
    assert.equal(r.code, 0);
    assert.match(r.out, /Warning: 1 line looks like a pasted chat or email/);
    assert.match(r.out, /init --agent/);
  });
});

describe('table: the request column is named, nothing is guessed', () => {
  const csv = 'Date,Name,Problem,Status\n2026-12-01,Dana,Booking slots show in the wrong time zone,Open\n2026-12-02,Lee,The waitlist toggle is greyed out,Done\n2026-12-03,Sam,,Open\n';
  test('only the named column is read; other columns are not items', () => {
    const p = parseTable(csv, { columns: ['problem'] });
    assert.deepEqual(texts(p), ['Booking slots show in the wrong time zone', 'The waitlist toggle is greyed out']);
    assert.ok(p.skipped.some((s) => /table header/.test(s.reason)));
    assert.ok(p.skipped.some((s) => /empty cell in column "Problem"/.test(s.reason)), JSON.stringify(p.skipped));
  });
  test('--column is repeatable and an unknown column lists the real ones', () => {
    const p = parseTable('A,B\nfirst,second\n', { columns: ['a', 'b'] });
    assert.deepEqual(texts(p), ['first', 'second']);
    assert.throws(() => parseTable('A,B\nx,y\n', { columns: ['Nope'] }), /A.*B/);
    assert.throws(() => parseTable('A,B\nx,y\n', { columns: [] }), /A.*B/);
  });
  test('a quoted cell with line breaks is one item', () => {
    const p = parseTable('Feedback\n"first line\nsecond line, with a comma"\nplain\n', { columns: ['Feedback'] });
    assert.deepEqual(texts(p), ['first line second line, with a comma', 'plain']);
  });
  test('REVIEW-13 H4: tab rows with a trailing empty cell are a table when asked', () => {
    const p = parseTable('Summary\tOwner\tNote\nLogin is slow\tDana\t\nExport crashes\tLee\t\n', { sep: '\t', columns: ['Summary'] });
    assert.deepEqual(texts(p), ['Login is slow', 'Export crashes']);
  });
  test('status column: a whole-cell closed word closes the row; anything longer keeps it, flagged', () => {
    const t = 'Title,Status\nA is broken,Open\nB is broken,Done\nC is broken,Closed 2026-12-01\nD is broken,Done - not for me\nE is broken,Won\'t fix\n';
    const p = parseTable(t, { columns: ['Title'], statusColumn: 'Status' });
    // the whole cell must be a closed word: a date after it keeps the row an item, flagged
    assert.deepEqual(texts(p), ['A is broken', 'C is broken', 'D is broken']);
    assert.ok(p.items[1].unsure && p.items[2].unsure, 'the half-closed statuses are flagged');
    assert.equal(p.skipped.filter((s) => s.closed).length, 2);
  });
  test('REVIEW-13 H5: prose with commas is read line by line, with no hint and no lost first line', async () => {
    const dir = await project();
    const r = await cli(['add', '-', '--json'], { cwd: dir, input: 'Search is slow, filters reset, and why is export greyed out?\nPins drift when I zoom\n' });
    const out = json(r);
    assert.equal(out.counts.added, 2);
    assert.doesNotMatch(r.out + r.err, /looks like a CSV|--csv/);
  });
  test('cli: a .csv file needs --column and names the headers when it is missing', async () => {
    const dir = await project({ 'f.csv': csv });
    const bad = await cli(['add', 'f.csv'], { cwd: dir });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /"Date", "Name", "Problem", "Status"/);
    assert.equal(ledger(dir).items.length, 0);
    const ok = json(await cli(['add', 'f.csv', '--column', 'Problem', '--status-column', 'Status', '--json'], { cwd: dir }));
    assert.equal(ok.counts.added, 1);
    assert.equal(ok.closedInTracker.length, 1);
  });
  test('cli: --csv on stdin works, and --column or --status-column without a table is an error', async () => {
    const dir = await project();
    const ok = json(await cli(['add', '--csv', '--column', 'Problem', '--json'], { cwd: dir, input: csv }));
    assert.equal(ok.counts.added, 2);
    for (const flags of [['--column', 'Problem'], ['--status-column', 'Status']]) {
      const r = await cli(['add', '-', ...flags], { cwd: dir, input: 'a request\n' });
      assert.equal(r.code, 2, flags.join(' '));
    }
  });
  test('cli: --owner is gone', async () => {
    const dir = await project();
    assert.equal((await cli(['add', '-', '--owner', 'Dana'], { cwd: dir, input: 'x y z\n' })).code, 2);
  });
});
