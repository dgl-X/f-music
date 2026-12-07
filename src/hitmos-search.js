const MAX_PAGE_BYTES = 2 * 1024 * 1024;

export function parseHitmosSearch(html, limit, onMedia = () => {}) {
  const chunks = [];
  for (const [, encoded] of html.matchAll(/self\.__next_f\.push\(\[1,\s*("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { chunks.push(JSON.parse(encoded)); } catch { /* Ignore malformed chunks. */ }
  }
  const items = new Map();
  for (const [, id, title, artist, duration, download] of chunks.join('').matchAll(
    /\{"id":(\d+),"title":("(?:[^"\\]|\\.)*"),"artist":("(?:[^"\\]|\\.)*"),"duration":(\d+),(?:"play":"[^"]*",)?"download":("(?:[^"\\]|\\.)*")/g,
  )) {
    try {
      const track = { source_id: id, title: JSON.parse(title).slice(0, 500), artist: JSON.parse(artist).slice(0, 500), duration_seconds: Number(duration) };
      const url = new URL(JSON.parse(download));
      if (!/^https:\/\/dwc?[1-9]\d?\.hitmos\.fm$/.test(url.origin) || url.username || url.password ||
          !/^\/[A-Za-z0-9_+=%-]+\.mp3$/.test(url.pathname)) continue;
      items.set(id, track);
      onMedia(id, { track: { ...track, album: '', genre: '' }, mediaUrl: url });
    } catch { continue; }
    if (items.size >= limit) break;
  }
  return [...items.values()];
}

export async function searchHitmos(query, limit, fetchPage = fetch, onMedia, signal = AbortSignal.timeout(8000)) {
  const q = (query || '').trim().slice(0, 120);
  if (q.length < 2) return { items: [] };
  const url = new URL('https://rus.hitmos.fm/search');
  url.searchParams.set('q', q);
  const response = await fetchPage(url, { redirect: 'error', signal });
  if (!response.ok || !response.body) throw new Error('Hitmos unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_PAGE_BYTES) throw new Error('Hitmos response too large');
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return { items: parseHitmosSearch(html + decoder.decode(), Math.max(1, Math.min(50, Math.trunc(Number(limit)) || 30)), onMedia) };
}

export function createHitmosCatalog() {
  const results = new Map();
  return {
    search(query, limit, signal) {
      return searchHitmos(query, limit, fetch, (id, media) => {
        results.delete(id);
        results.set(id, { ...media, expires: Date.now() + 30 * 60_000 });
        if (results.size > 2000) results.delete(results.keys().next().value);
      }, signal);
    },
    resolve(id) {
      const result = results.get(id);
      if (result && result.expires > Date.now()) return result;
      results.delete(id);
      throw Object.assign(new Error('Повтори поиск Hitmos, чтобы обновить ссылку'), { code: 'openvk_track_unavailable' });
    },
  };
}
