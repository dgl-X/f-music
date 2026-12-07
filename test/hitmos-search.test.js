import assert from 'node:assert/strict';
import test from 'node:test';
import { searchHitmos } from '../src/hitmos-search.js';

test('Hitmos decodes split RSC track metadata and keeps upstream links private', async () => {
  const track = JSON.stringify({ id: 42, title: 'Песня "42"', artist: 'Кино', duration: 120, download: 'https://dw1.hitmos.fm/42.mp3' });
  const html = [track.slice(0, 40), track.slice(40), track]
    .map(chunk => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`).join('');
  const result = await searchHitmos('Кино & песня', 10, async (url, options) => {
    assert.equal(url.origin, 'https://rus.hitmos.fm');
    assert.equal(url.searchParams.get('q'), 'Кино & песня');
    assert.equal(options.redirect, 'error');
    return new Response(html);
  });
  assert.deepEqual(result.items, [{ source_id: '42', title: 'Песня "42"', artist: 'Кино', duration_seconds: 120 }]);
});

test('Hitmos bounds the upstream response', async () => {
  await assert.rejects(searchHitmos('Кино', 10, async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))), /too large/);
});

test('Hitmos rejects download URLs outside the expected CDN', async () => {
  const track = JSON.stringify({ id: 42, title: 'Song', artist: 'Band', duration: 120,
    download: 'https://dw1.hitmos.fm.example.invalid/42.mp3' });
  const html = `<script>self.__next_f.push([1,${JSON.stringify(track)}])</script>`;
  assert.deepEqual(await searchHitmos('Band', 10, async () => new Response(html)), { items: [] });
});
