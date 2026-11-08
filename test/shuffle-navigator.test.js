import test from 'node:test';
import assert from 'node:assert/strict';
import { ShuffleNavigator, nextPlayableIndex } from '../public/shuffle-navigator.js';

test('Connect round trip preserves next track and actual previous history', () => {
  const ids=['a','b','c','d'],source=new ShuffleNavigator(()=>0.25);
  source.reset(4,0);const current=source.next(4,0);
  const snapshot=source.snapshot(ids,current),target=new ShuffleNavigator(()=>0.9);
  target.restore(ids,ids[current],snapshot);
  assert.deepEqual(target.order,source.order);
  assert.equal(target.peekNext(4,current,()=>true,false),source.peekNext(4,current,()=>true,false));
  assert.equal(target.previous(4,current),0);
});

test('Connect navigation filters unavailable IDs without reordering remaining tracks', () => {
  const target=new ShuffleNavigator();
  target.restore(['a','c','d'],'c',{shuffle_order:['d','a','missing','c'],playback_history:['a','missing']});
  assert.deepEqual(target.order,[2,0,1]);
  assert.equal(target.next(3,1,()=>true,false),-1);
  assert.equal(target.previous(3,1),0);
});

test('shuffle previous returns the track that actually played before', () => {
  const navigator = new ShuffleNavigator(() => 0.25);
  navigator.reset(5, 2);
  const first = navigator.next(5, 2);
  const second = navigator.next(5, first);
  assert.notEqual(first, 2);
  assert.notEqual(second, first);
  assert.equal(navigator.previous(5, second), first);
  assert.equal(navigator.previous(5, first), 2);
  assert.equal(navigator.next(5, 2), first);
});

test('shuffle skips failed tracks and does not invent previous history', () => {
  const navigator = new ShuffleNavigator(() => 0);
  navigator.reset(4, 0);
  const next = navigator.next(4, 0, index => index !== 1);
  assert.notEqual(next, 1);
  assert.equal(navigator.previous(4, next), 0);
  assert.equal(navigator.previous(4, 0), -1);
});

test('shuffle preview shows two upcoming tracks without changing the order', () => {
  const navigator = new ShuffleNavigator(() => 0.25);
  navigator.reset(5, 2);
  const before = [...navigator.order];
  const upcoming = navigator.peekUpcoming(5, 2, index => index !== 3, 2, false);
  assert.equal(upcoming.length, 2);
  assert.deepEqual(navigator.order, before);
  assert.equal(navigator.next(5, 2, index => index !== 3), upcoming[0]);
  assert.equal(navigator.next(5, upcoming[0], index => index !== 3), upcoming[1]);
});

test('sequential queue skips every unavailable track without rebuilding', () => {
  const unavailable = new Set([2, 3, 4]);
  assert.equal(nextPlayableIndex(6, 1, 1, index => !unavailable.has(index), false), 5);
  assert.equal(nextPlayableIndex(6, 5, -1, index => !unavailable.has(index), false), 1);
});

test('automatic end does not wrap but manual next may wrap', () => {
  assert.equal(nextPlayableIndex(4, 3, 1, () => true, false), -1);
  assert.equal(nextPlayableIndex(4, 3, 1, () => true, true), 0);
});

test('queue stops when no other track is playable', () => {
  assert.equal(nextPlayableIndex(4, 1, 1, () => false, true), -1);
});

test('Connect queue without shuffle order generates one instead of restoring sequential playback', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const navigator = new ShuffleNavigator(() => 0);
  navigator.restore(ids, 'a', {playback_history: ['e']});
  assert.notDeepEqual(navigator.order, [0, 1, 2, 3, 4]);
  assert.equal(navigator.order[0], 0);
  assert.deepEqual([...navigator.order].sort(), [0, 1, 2, 3, 4]);
  const next = navigator.next(5, 0, () => true, false);
  assert.notEqual(next, 1);
  assert.equal(navigator.previous(5, next), 0);
});

test('Connect queue with empty or entirely obsolete shuffle order generates a fresh permutation', () => {
  for (const shuffle_order of [[], ['removed']]) {
    const navigator = new ShuffleNavigator(() => 0);
    navigator.restore(['a', 'b', 'c', 'd'], 'b', {shuffle_order});
    assert.equal(navigator.order[0], 1);
    assert.deepEqual([...navigator.order].sort(), [0, 1, 2, 3]);
  }
});
