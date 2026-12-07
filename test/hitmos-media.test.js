import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchHitmosMedia } from '../src/hitmos-media.js';

test('Hitmos uses the corresponding dw CDN without changing file or byte range', async () => {
  const seen = [];
  const result = await fetchHitmosMedia('https://dwc1.hitmos.fm/encoded_track.mp3', { headers: { Range: 'bytes=0-9' } },
    async (url, options) => { seen.push([url.href, options]); return new Response('ID3', { status: 206, headers: { 'content-type': 'audio/mpeg' } }); });
  assert.equal(result.status, 206);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], 'https://dw1.hitmos.fm/encoded_track.mp3');
  assert.equal(seen[0][1].headers.Range, 'bytes=0-9');
  assert.equal(seen[0][1].redirect, 'error');
});

test('Hitmos retries its original CDN after transport failure', async () => {
  const hosts = [];
  const result = await fetchHitmosMedia('https://dwc2.hitmos.fm/song.mp3', {}, async url => {
    hosts.push(url.hostname);
    if (url.hostname === 'dw2.hitmos.fm') throw new Error('connect timeout');
    return new Response('ID3', { headers: { 'content-type': 'audio/mpeg' } });
  });
  assert.equal(await result.text(), 'ID3');
  assert.deepEqual(hosts, ['dw2.hitmos.fm', 'dwc2.hitmos.fm']);
});

test('Hitmos rejects foreign URLs before opening a connection', async () => {
  for (const url of ['https://127.0.0.1/song.mp3', 'https://dw1.hitmos.fm.evil.test/song.mp3', 'http://dw1.hitmos.fm/song.mp3']) {
    await assert.rejects(fetchHitmosMedia(url, {}, () => { throw new Error('must not fetch'); }), /Invalid Hitmos/);
  }
});
