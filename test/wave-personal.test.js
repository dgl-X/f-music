import assert from 'node:assert/strict';
import test from 'node:test';
import { orderWithSimilarTracks } from '../src/wave-personal.js';

test('recommendations favor agreement and vary the first track', () => {
  const a = [1, 0, 0], b = [0.6, 0.8, 0];
  const one = [0.91, 0.005, Math.sqrt(1 - 0.91 ** 2 - 0.005 ** 2)];
  const both = [0.89, 0.42, Math.sqrt(1 - 0.89 ** 2 - 0.42 ** 2)];
  const vectors = new Map([['a', a], ['b', b], ['one', one], ['both', both]]);
  const order = ['one', 'both', 'a', 'b', 'other'];
  const ranked = orderWithSimilarTracks(order, ['a', 'b'], vectors, null, () => 0);
  assert.equal(ranked[0], 'both');
  assert.equal(orderWithSimilarTracks(order, ['a', 'b'], vectors, null, n => n - 1)[0], 'one');
  assert.deepEqual([...ranked].sort(), [...order].sort());
});
