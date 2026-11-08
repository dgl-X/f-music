import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { guardFederationBody } from '../src/federation-stream.js';

function fixture(timeout = 100) {
  const source = new PassThrough();
  source.statusCode = 206;
  source.headers = { 'content-length':'6' };
  const request = { destroyed:false, destroy() { this.destroyed = true; } };
  const body = guardFederationBody(source, request, timeout);
  return { source, request, body };
}

test('silent body times out after headers and keeps the already delivered prefix', async () => {
  const h = fixture(), chunks = [];
  h.source.write('abc');
  const keepAlive = delay(300);
  await assert.rejects(async () => { for await (const chunk of h.body) chunks.push(chunk); }, error => error.code === 'stream_idle_timeout');
  assert.equal(Buffer.concat(chunks).toString(), 'abc');
  assert.equal(h.source.destroyed, true);
  assert.equal(h.request.destroyed, true);
  await keepAlive;
});

test('timeout before the first byte also releases the source request', async () => {
  const h = fixture();
  const keepAlive = delay(300);
  await assert.rejects(async () => { for await (const chunk of h.body) assert.fail('No data expected'); }, error => error.code === 'stream_idle_timeout');
  assert.equal(h.request.destroyed, true);
  await keepAlive;
});

test('slow progress may take longer than one timeout without losing bytes or metadata', async () => {
  const h = fixture(200), chunks = [];
  const sending = (async () => { for (const value of ['ab','cd','ef']) { h.source.write(value); await delay(90); } h.source.end(); })();
  for await (const chunk of h.body) chunks.push(chunk);
  await sending;
  assert.equal(Buffer.concat(chunks).toString(), 'abcdef');
  assert.equal(h.body.statusCode, 206);
  assert.deepEqual(h.body.headers, { 'content-length':'6' });
});

test('paused pipe consumer does not turn backpressure into a source failure', async () => {
  const h = fixture(80), chunks = [];
  h.body.on('data', chunk => { chunks.push(chunk); h.body.pause(); });
  h.source.write('abc');
  await once(h.body, 'pause');
  await delay(220);
  assert.equal(h.body.destroyed, false);
  assert.equal(h.request.destroyed, false);
  h.body.removeAllListeners('data');
  const finished = (async () => { for await (const chunk of h.body) chunks.push(chunk); })();
  h.source.end('def');
  await finished;
  assert.equal(Buffer.concat(chunks).toString(), 'abcdef');
});

test('consumer cancellation closes the underlying request without a later timeout error', async () => {
  const h = fixture(50);
  h.body.destroy();
  await once(h.body, 'close');
  await delay(100);
  assert.equal(h.source.destroyed, true);
  assert.equal(h.request.destroyed, true);
});

test('a discarded error body can time out without an unhandled stream error', async () => {
  const h = fixture(50);
  const closed = new Promise(resolve => h.body.once('close', resolve));
  h.body.resume();
  await Promise.all([closed, delay(150)]);
  assert.equal(h.body.errored.code, 'stream_idle_timeout');
  assert.equal(h.request.destroyed, true);
});
