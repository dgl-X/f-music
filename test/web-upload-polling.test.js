import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const poll = source.slice(source.indexOf('async function waitForUpload('), source.indexOf('\nconst audioFilePattern='));

test('WEB upload polls a completed upload without an optional owner predicate', async () => {
  let calls = 0;
  const context = vm.createContext({ api: async () => { calls++; return { status: 'ready', track_id: 'track' }; } });
  vm.runInContext(poll, context);
  const result = await context.waitForUpload('upload');
  assert.equal(result.track_id, 'track');
  assert.equal(calls, 1);
});

test('WEB upload cancellation does not issue another state request', async () => {
  const context = vm.createContext({ api: async () => assert.fail('cancelled owner must not poll') });
  vm.runInContext(poll, context);
  assert.equal(await context.waitForUpload('upload', null, () => false), null);
});
