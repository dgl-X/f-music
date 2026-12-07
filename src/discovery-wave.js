import { fetchHitmosMedia } from './hitmos-media.js';
import { featureEnabled } from './media-feature-settings.js';

const fold = value => value.normalize('NFKC').toLowerCase().replaceAll('ё','е')
  .replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function matches(candidate, artist, track) {
  const credits = candidate.artist.split(/\s+(?:feat\.?|ft\.?|and|&|и)\s+|,\s*/i);
  return fold(candidate.title) === fold(track.title) &&
    credits.some(credit => fold(credit) === fold(artist)) &&
    Math.abs(candidate.duration_seconds - track.duration) <= 5;
}

export function createDiscoveryWave({ db, hitmos, request = fetch, probe = async sourceId => {
  const { mediaUrl } = hitmos.resolve(sourceId);
  const response = await fetchHitmosMedia(mediaUrl, { redirect:'error', headers:{ Range:'bytes=0-4095' }, signal:AbortSignal.timeout(4000) });
  const valid = [200,206].includes(response.status) && /^audio\/mpeg(?:;|$)/i.test(response.headers.get('content-type') || '');
  await response.body?.cancel();
  return valid;
} }) {
  const active = new Set();
  const artistCache = new Map();
  const recordingKey = (artist, title) => 'recording:' + fold(artist) + ':' + fold(title);
  async function saveState(userId, batchNumber, seen) {
    await db.prepare(`INSERT INTO discovery_state(user_id,batch_number,seen_json,updated_at) VALUES(?,?,?::jsonb,CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET batch_number=excluded.batch_number,seen_json=excluded.seen_json,updated_at=CURRENT_TIMESTAMP`)
      .run(userId, batchNumber, JSON.stringify([...seen].slice(-1000)));
  }
  async function deezer(path, query, signal) {
    const url = new URL(path, 'https://api.deezer.com/');
    url.search = new URLSearchParams(query);
    const response = await request(url, { signal, redirect:'error' });
    if (!response.ok) return [];
    const body = await response.json();
    return Array.isArray(body.data) ? body.data : [];
  }

  async function candidates(seed, signal) {
    const key = fold(seed.artist);
    const cacheKey = JSON.stringify([key,fold(seed.title)]);
    const cached = artistCache.get(cacheKey);
    if (cached?.expires > Date.now()) return cached.tracks;
    const artists = await deezer('search/artist', { q:seed.artist, limit:'25' }, signal);
    const exact = artists.filter(artist => typeof artist.name === 'string' && fold(artist.name) === key);
    let artist = exact.length === 1 ? exact[0] : null;
    if (exact.length > 1) {
      const tracks = await deezer('search', { q:`${seed.artist} ${seed.title}`, limit:'15' }, signal);
      const verified = exact.filter(item => tracks.some(track =>
        track.artist?.id === item.id && typeof track.title === 'string' && fold(track.title) === fold(seed.title)));
      if (verified.length === 1) [artist] = verified;
    }
    if (!Number.isSafeInteger(artist?.id)) return [];
    const related = await deezer(`artist/${artist.id}/related`, { limit:'8' }, signal);
    const tracks = (await Promise.allSettled(related.slice(0, 8).filter(item =>
      Number.isSafeInteger(item.id) && typeof item.name === 'string').map(async item => {
      const top = await deezer(`artist/${item.id}/top`, { limit:'12' }, signal);
      return top.slice(0, 12).filter(track => typeof track.title === 'string' && Number(track.duration) > 0)
        .map(track => ({ ...track, artist:item.name }));
    }))).flatMap(result => result.status === 'fulfilled' ? result.value : []);
    if (tracks.length) {
      if (artistCache.size >= 200) artistCache.delete(artistCache.keys().next().value);
      artistCache.set(cacheKey, { tracks, expires:Date.now() + 60 * 60_000 });
    }
    return tracks;
  }

  async function batch(userId, excluded, apiPrefix, batchNumber = 0) {
    if (active.has(userId) || !await featureEnabled(db,'hitmos') || active.has(userId)) return [];
    active.add(userId);
    try {
      const state = await db.prepare('SELECT batch_number,seen_json FROM discovery_state WHERE user_id=?').get(userId);
      const dislikes = await db.prepare('SELECT recording_key,source_id FROM discovery_dislikes WHERE user_id=?').all(userId);
      const stored = Array.isArray(state?.seen_json) ? state.seen_json : [];
      const seen = new Set([...stored.filter(id => typeof id === 'string'), ...excluded]);
      const blocked = new Set(dislikes.flatMap(item => [item.recording_key, `hitmos:${item.source_id}`]));
      const ignored = key => seen.has(key) || blocked.has(key);
      batchNumber = Math.max(batchNumber, Number(state?.batch_number) || 0) % 100000;
      await saveState(userId, batchNumber + 1, seen);
      const seeds = await db.prepare(`SELECT artist,title FROM (
        SELECT DISTINCT ON (lower(t.artist)) t.artist,t.title,l.created_at
        FROM track_likes l JOIN tracks t ON t.id=l.track_id
        WHERE l.user_id=? AND t.artist<>'' AND t.artist<>'Неизвестный исполнитель'
        ORDER BY lower(t.artist),l.created_at DESC
      ) recent ORDER BY created_at DESC LIMIT 24`).all(userId);
      const signal = AbortSignal.timeout(6500);
      const seedGroups = Math.max(1, Math.ceil(seeds.length / 3));
      const seedOffset = batchNumber % seedGroups * 3;
      const lists = await Promise.allSettled(seeds.slice(seedOffset,seedOffset+3).map(seed => candidates(seed,signal)));
      const ranked = new Map();
      for (const list of lists) {
        if (list.status !== 'fulfilled') continue;
        for (const [index,track] of list.value.entries()) {
          if (!Number.isSafeInteger(track.id)) continue;
          const entry = ranked.get(track.id) ?? { track, score:0 };
          entry.score += 1 / Math.log2(index + 2);
          ranked.set(track.id,entry);
        }
      }
      const external = [];
      const recordings = new Set();
      const ordered = [...ranked.values()].sort((a,b) => b.score-a.score).filter(({track}) => {
        const key = recordingKey(track.artist, track.title);
        if (ignored(key) || recordings.has(key)) return false;
        recordings.add(key); return true;
      });
      const start = Math.floor(batchNumber / seedGroups) * 8 % Math.max(1,ordered.length);
      const window = [...ordered.slice(start), ...ordered.slice(0,start)].slice(0,8);
      const checked = await Promise.allSettled(window.map(async ({track}) => {
        if (signal.aborted) return null;
        for (const query of [`${track.artist} ${track.title}`,track.title]) {
          if (signal.aborted) break;
          const found = await hitmos.search(query,15,signal);
          const match = found.items.find(item =>
            !ignored(`hitmos:${item.source_id}`) && matches(item,track.artist,track));
          if (match && !ignored(recordingKey(match.artist,match.title)) && await probe(match.source_id).catch(() => false)) return { hit:match, artist:track.artist };
        }
        return null;
      }));
      for (const result of checked) {
        const hit = result.status === 'fulfilled' && result.value?.hit;
        if (!hit || ignored(recordingKey(hit.artist,hit.title)) || external.some(item => item.source_id === hit.source_id)) continue;
        const exists = await db.prepare(`SELECT 1 FROM tracks WHERE lower(title)=lower(?) AND lower(artist) IN (lower(?),lower(?))
          UNION ALL SELECT 1 FROM track_sources WHERE source='hitmos' AND source_id=? LIMIT 1`)
          .get(hit.title,hit.artist,result.value.artist,hit.source_id);
        if (!exists) {
          seen.add(recordingKey(result.value.artist, hit.title));
          seen.add(recordingKey(hit.artist, hit.title));
          seen.add(`hitmos:${hit.source_id}`);
          external.push({
            ...hit, id:`hitmos:${hit.source_id}`, external_preview:true, discovery_external:true,
            liked:false, stream_url:`${apiPrefix}/hitmos/stream?source_id=${encodeURIComponent(hit.source_id)}`,
          });
        }
        if (external.length === 2) break;
      }
      await saveState(userId, batchNumber + 1, seen);
      return external;
    } finally {
      active.delete(userId);
    }
  }

  async function dislike(userId, body, enabled = true) {
    if (!/^\d{1,15}$/.test(String(body?.source_id || '')) ||
        typeof body?.artist !== 'string' || typeof body?.title !== 'string' ||
        !body.artist.trim() || !body.title.trim() || body.artist.length > 500 || body.title.length > 500) return false;
    const key = recordingKey(body.artist,body.title);
    if (enabled) await db.prepare(`INSERT INTO discovery_dislikes(user_id,recording_key,source_id) VALUES(?,?,?)
      ON CONFLICT(user_id,recording_key) DO UPDATE SET source_id=excluded.source_id`).run(userId,key,String(body.source_id));
    else await db.prepare('DELETE FROM discovery_dislikes WHERE user_id=? AND recording_key=?').run(userId,key);
    return true;
  }

  return { batch, dislike };
}
