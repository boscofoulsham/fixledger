import assert from 'node:assert/strict';
import { formatTime } from '../format.js';

assert.equal(formatTime(1500), '25 min');
assert.equal(formatTime(2400), '40 min');
console.log('cooking times format as minutes');
