import assert from 'node:assert/strict';
import test from 'node:test';

import { pickRandomMemoryId, pickUnseenMemoryId } from '../src/utils/memory-shuffle.ts';

test('pickRandomMemoryId independently picks from all candidates', () => {
  assert.equal(pickRandomMemoryId(['a', 'b', 'c', 'd'], null, () => 0.6), 'c');
});

test('pickRandomMemoryId avoids only an immediate repeat', () => {
  assert.equal(pickRandomMemoryId(['a', 'b', 'c'], 'b', () => 0.99), 'c');
  assert.equal(pickRandomMemoryId(['a'], 'a', () => 0.5), 'a');
});

test('a memory cycle includes the first card and never repeats at the boundary', () => {
  const seen = new Set();
  const ids = ['a', 'b', 'c'];
  const next = (previous) => pickUnseenMemoryId(ids, previous, seen, () => 0);
  assert.equal(next('c'), 'a');
  assert.equal(next('a'), 'b');
  assert.equal(next('b'), 'a');
  assert.equal(next('a'), 'b');
  assert.equal(next('b'), 'c');
});

test('changing recommendation eligibility never reintroduces a hidden record', () => {
  const seen = new Set(['a', 'b']);
  assert.equal(pickUnseenMemoryId(['b', 'c'], 'a', seen), 'c');
  assert.equal(pickUnseenMemoryId(['b'], 'c', seen), 'b');
  assert.equal(pickUnseenMemoryId([], 'b', seen), null);
});
