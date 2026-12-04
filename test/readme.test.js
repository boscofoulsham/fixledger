// H5 (REVIEW-8): the README's measured figures are generated from the current code, never copied by hand.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import { regenerate } from './readme-numbers.js';

const text = fs.readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');

describe('README figures are generated and checked', () => {
  test('every generated block equals what the current code and fixtures produce (run `npm run readme` after a change)', () => {
    assert.equal(text, regenerate(text));
  });
  test('no measured figure ("N of M", "(N%)") appears outside a generated block or a code fence', () => {
    const outside = text.replace(/<!-- generated:(\w+) -->[\s\S]*?<!-- \/generated:\1 -->/g, '').replace(/```[\s\S]*?```/g, '');
    const hits = [...outside.matchAll(/\b\d+ of \d+\b|\(\d+(?:\.\d+)?%\)|\b\d+(?:\.\d+)?% (?:of|recall|junk)/g)].map((m) => m[0]);
    assert.deepEqual(hits, []);
  });
  test('the generated tables are well formed (every row has the header\'s number of cells)', () => {
    const block = text.match(/<!-- generated:tables -->\n([\s\S]*?)<!-- \/generated:tables -->/)[1];
    const tables = block.split(/\n\s*\n/).map((t) => t.split('\n').filter((l) => l.startsWith('|')));
    const rows = tables.filter((t) => t.length > 2);
    assert.equal(rows.length, 2);
    for (const t of rows) {
      const cells = (l) => l.split(/(?<!\\)\|/).length - 2;
      for (const l of t) assert.equal(cells(l), cells(t[0]), l);
    }
  });
  test('the input limit is stated in MiB, as the code states it', () => {
    assert.match(text, /5 MiB/);
    assert.ok(!/over 5 MB\b/.test(text));
  });
});
