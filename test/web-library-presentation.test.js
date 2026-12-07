import test from 'node:test';
import assert from 'node:assert/strict';
import { coverTone, pagerText, trackBadges, viewTitle } from '../public/library-presentation.js';

test('view titles describe the active section and playlist', () => {
  assert.equal(viewTitle('tracks'), 'Все треки');
  assert.equal(viewTitle('history'), 'Недавно слушали');
  assert.equal(viewTitle('playlist', 'Дорожные'), 'Дорожные');
  assert.equal(viewTitle('playlist'), 'Плейлист');
});

test('cover tones are stable and use the restrained palette', () => {
  const track = { artist: 'Scorpions', album: 'Love at First Sting' };
  assert.equal(coverTone(track), coverTone({ ...track }));
  for (const title of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
    assert.ok(coverTone({ title }) >= 1 && coverTone({ title }) <= 5);
  }
});

test('track badges keep federation and availability out of the artist line', () => {
  assert.deepEqual(trackBadges({ artist: 'Artist', year: 1984, play_count: 20 }), []);
  assert.deepEqual(trackBadges({ remote: true, source_label: 'Second node', availability: 'offline' }), ['Second node', 'Временно недоступна']);
  assert.deepEqual(trackBadges({ remote: true, availability: 'revoked' }), ['Другая нода', 'Доступ отозван']);
});

test('pager text omits implementation-oriented page arithmetic', () => {
  assert.equal(pagerText({ total: 2350, offset: 0, limit: 50, items: Array(50).fill({}) }), '1–50 из 2 350');
  assert.equal(pagerText({ total: 0, offset: 0, items: [] }), '0–0 из 0');
});
