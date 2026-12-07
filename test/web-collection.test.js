import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const loadCollectionSource = source.slice(source.indexOf('async function loadCollection()'), source.indexOf('\nasync function loadHistory()'));

test('artist collection keeps actions and adds ambient artwork and icon playback', async () => {
  let header = '';
  const root = { querySelector: () => ({}), querySelectorAll: () => [] };
  const context = {
    URLSearchParams,
    activeArtistId: 7, activeArtist: 'Artist', activeAlbumId: 0, activeAlbum: '',
    sessionUser: { is_admin: false },
    document: { querySelector: () => root },
    api: async url => url === '/api/v1/artists/7'
      ? { name: 'Artist', image_url: '/artist.jpg', album_count: 2, featured_count: 1, play_count: 12, albums: [] }
      : { items: [{ id: 1, duration_seconds: 180, cover_url: '/track.jpg' }] },
    groupArtistTracks: items => ({ items, primaryCount: items.length, featuredCount: 0 }),
    groupArtistAlbums: () => ({ albums: [], appearances: [] }),
    artistAlbumMeta: () => '', longDuration: () => '3 мин', escapeHtml: String,
    icon: name => `<svg data-icon="${name}"></svg>`,
    renderTracks: (items, empty, value) => { header = value; },
  };
  vm.createContext(context);
  vm.runInContext(loadCollectionSource + '\nresult = loadCollection();', context);
  await context.result;
  assert.match(header, /class="collection-ambient" style="background-image:url\('\/artist.jpg'\)"/);
  assert.match(header, /class="primary collection-play"><svg data-icon="play"><\/svg> Слушать/);
  assert.match(header, /class="secondary collection-shuffle"/);
  assert.match(header, /class="collection-back"/);
});
