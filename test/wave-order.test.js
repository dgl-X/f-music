import test from 'node:test';
import assert from 'node:assert/strict';
import { includeNewWaveTracks } from '../src/wave-order.js';

function makeState(overrides = {}) {
  return {
    current: 'current',
    order: ['played', 'current', 'a', 'b', 'c', 'd', 'e'],
    index: 2,
    past: ['older', 'played'],
    future: [],
    ...overrides,
  };
}

function checkedResult(max, result) {
  assert.ok(Number.isInteger(max) && max > 0, `invalid maxExclusive: ${max}`);
  assert.ok(Number.isInteger(result) && result >= 0 && result < max, `invalid random result ${result} for ${max}`);
  return result;
}

function constantRandom(max) {
  return checkedResult(max, 0);
}

function endRandom(max) {
  return checkedResult(max, max - 1);
}

function preview(state, availableIds, windowSize = 4) {
  const available = new Set(availableIds);
  return [...state.future, ...state.order.slice(state.index)]
    .filter(id => available.has(id))
    .slice(0, windowSize);
}

test('protects the available reserve including future and preserves history', () => {
  const state = makeState({ future: ['f2', 'f1'] });
  const before = structuredClone(state);
  const available = [...state.order, 'f1', 'f2', 'new'];
  const beforePreview = preview(state, available);

  assert.equal(includeNewWaveTracks(state, available, constantRandom), 1);
  assert.deepEqual(preview(state, available), beforePreview);
  assert.deepEqual(state.order, ['played', 'current', 'a', 'b', 'new', 'c', 'd', 'e']);
  assert.deepEqual(state.order.slice(0, state.index), before.order.slice(0, before.index));
  assert.equal(state.index, before.index);
  assert.equal(state.current, before.current);
  assert.deepEqual(state.past, before.past);
  assert.deepEqual(state.future, before.future);
});

test('protects the raw reserve prefix with deleted IDs and future on a long tail', () => {
  const state = makeState({
    order: ['current', 'removed-1', 'a', 'removed-2', 'b', 'c', 'd', 'e'],
    index: 1,
    future: ['future'],
  });
  const available = ['current', 'future', 'a', 'b', 'c', 'd', 'e', 'new'];
  const beforePreview = preview(state, available);

  assert.equal(includeNewWaveTracks(state, available, constantRandom), 1);
  assert.deepEqual(beforePreview, ['future', 'a', 'b', 'c']);
  assert.deepEqual(preview(state, available), beforePreview);
  assert.deepEqual(state.order, ['current', 'removed-1', 'a', 'removed-2', 'b', 'c', 'new', 'd', 'e']);
});

test('deleted IDs do not consume reserve slots', () => {
  const state = makeState({ order: ['current', 'removed', 'a', 'removed-2', 'b'], index: 1 });
  const available = ['current', 'a', 'b', 'new'];

  assert.equal(includeNewWaveTracks(state, available, endRandom), 1);
  assert.deepEqual(state.order, ['current', 'removed', 'a', 'removed-2', 'b', 'new']);
});

test('adds each new available ID once despite input duplicates', () => {
  const state = makeState({ order: ['current'], index: 1 });

  assert.equal(includeNewWaveTracks(state, ['current', 'new', 'new', 'other', 'other'], constantRandom), 2);
  assert.deepEqual(state.order.slice(0, 1), ['current']);
  assert.deepEqual(new Set(state.order.slice(1)), new Set(['new', 'other']));
  assert.equal(state.order.length, 3);
});

test('is idempotent for an unchanged catalog', () => {
  const state = makeState();
  const available = [...state.order, 'new', 'next'];
  let calls = 0;
  const randomInt = max => {
    calls++;
    return endRandom(max);
  };

  assert.equal(includeNewWaveTracks(state, available, randomInt), 2);
  const after = structuredClone(state);
  const callsAfterFirstRun = calls;
  assert.equal(includeNewWaveTracks(state, available, randomInt), 0);
  assert.deepEqual(state, after);
  assert.equal(calls, callsAfterFirstRun);
});

test('supports an empty library and a new track in empty order with strict randomInt', () => {
  const empty = makeState({ current: null, order: [], index: 0, past: [], future: [] });
  assert.equal(includeNewWaveTracks(empty, [], constantRandom), 0);
  assert.deepEqual(empty.order, []);

  assert.equal(includeNewWaveTracks(empty, ['new'], constantRandom), 1);
  assert.deepEqual(empty.order, ['new']);
});

test('adds after an exhausted tail with strict randomInt and preserves navigation state', () => {
  const exhausted = makeState({ order: ['played', 'current'], index: 2 });
  const before = structuredClone(exhausted);

  assert.equal(includeNewWaveTracks(exhausted, ['played', 'current', 'new'], constantRandom), 1);
  assert.deepEqual(exhausted.order, ['played', 'current', 'new']);
  assert.equal(exhausted.index, before.index);
  assert.equal(exhausted.current, before.current);
  assert.deepEqual(exhausted.past, before.past);
  assert.deepEqual(exhausted.future, before.future);
});

test('preserves a short tail and inserts additions after it with strict randomInt', () => {
  const state = makeState({ order: ['played', 'current', 'a', 'b'], index: 2 });

  assert.equal(includeNewWaveTracks(state, [...state.order, 'new-1', 'new-2'], constantRandom), 2);
  assert.deepEqual(state.order.slice(0, 4), ['played', 'current', 'a', 'b']);
  assert.deepEqual(new Set(state.order.slice(4)), new Set(['new-1', 'new-2']));
});

test('preserves relative order of the unreserved old tail', () => {
  const state = makeState({ order: ['current', 'a', 'b', 'c', 'd', 'e', 'f'], index: 1 });
  const randomValues = [1, 0];
  const randomInt = max => checkedResult(max, randomValues.shift());

  assert.equal(includeNewWaveTracks(state, [...state.order, 'new-1', 'new-2'], randomInt), 2);
  assert.deepEqual(state.order, ['current', 'a', 'b', 'c', 'd', 'new-2', 'e', 'new-1', 'f']);
});

test('uses deterministic random positions without reshuffling old tracks', () => {
  const state = makeState({ order: ['current', 'a', 'b', 'c', 'd', 'e'], index: 1 });

  assert.equal(includeNewWaveTracks(state, [...state.order, 'new'], constantRandom), 1);
  assert.deepEqual(state.order, ['current', 'a', 'b', 'c', 'd', 'new', 'e']);
});

test('large libraries can accept uploads without expanding the order into function arguments', () => {
  const order = Array.from({ length: 150000 }, (_, index) => `track-${index}`);
  const state = makeState({ current: order[0], order, index: 1 });
  assert.equal(includeNewWaveTracks(state, order.concat('new-upload'), max => {
    assert.ok(Number.isSafeInteger(max) && max > 0);
    return max - 1;
  }), 1);
  assert.equal(state.order.length, 150001);
  assert.deepEqual(state.order.slice(0, 5), order.slice(0, 5));
  assert.equal(state.order.at(-1), 'new-upload');
});

test('dislikes stay at the end without removing tracks or rewriting playback history', async () => {
  const {deprioritizeWaveOrder,moveWaveDislikesToTail}=await import('../src/wave-order.js');
  assert.deepEqual(deprioritizeWaveOrder(['bad','a','bad2','b'],['bad','bad2']),['a','b','bad','bad2']);
  const state={current:'now',past:['before'],future:['bad'],order:['now','b','bad2','a'],index:1};
  moveWaveDislikesToTail(state,['bad','bad2']);
  assert.deepEqual(state.order.slice(state.index),['b','a','bad','bad2']);
  assert.deepEqual(state.past,['before']);assert.equal(state.current,'now');
});
