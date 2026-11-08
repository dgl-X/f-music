import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaStallGuard } from '../public/media-stall-guard.js';

const waiting = { key:'remote-track', position:12, active:true, waiting:true };
const tick = (guard, start, end, sample = waiting) => {
  let fired = 0;
  for (let now = start; now <= end; now += 1000) if (guard.check(sample, now)) fired++;
  return fired;
};
test('silent media waiting fires once, while ordinary short buffering does not', () => {
  const guard = new MediaStallGuard();
  assert.equal(tick(guard, 0, 44000), 0);
  assert.equal(tick(guard, 45000, 90000), 1);
});
test('pause, remote Connect ownership and sufficient buffered audio cancel the waiting clock', () => {
  for (const sample of [{ active:false }, { waiting:false }]) {
    const guard = new MediaStallGuard();
    tick(guard, 0, 44000);
    assert.equal(guard.check({ ...waiting, ...sample }, 45000), false);
    assert.equal(tick(guard, 46000, 90000), 0);
  }
});
test('track change and actual position progress each start a fresh waiting budget', () => {
  for (const sample of [{ key:'another-track' }, { position:13 }]) {
    const guard = new MediaStallGuard();
    tick(guard, 0, 44000);
    assert.equal(tick(guard, 45000, 89000, { ...waiting, ...sample }), 0);
  }
});
test('browser suspension does not cause an immediate skip when the tab wakes up', () => {
  const guard = new MediaStallGuard();
  tick(guard, 0, 40000);
  assert.equal(guard.check(waiting, 180000), false);
  assert.equal(tick(guard, 181000, 224000), 0);
});
