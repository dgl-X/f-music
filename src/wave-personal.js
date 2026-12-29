import { randomInt as cryptoRandomInt } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const PROFILE_LIMIT = 12;
const RECOMMENDATION_LIMIT = 24;

const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);

export function orderWithSimilarTracks(order, likedIds, embeddings, current, randomInt = cryptoRandomInt) {
  const anchors = likedIds.filter(id => embeddings.has(id))
    .map(id => embeddings.get(id));
  const distinct = [];
  for (const anchor of anchors) {
    if (distinct.some(other => dot(anchor, other) >= 0.995)) continue;
    distinct.push(anchor);
    if (distinct.length === PROFILE_LIMIT) break;
  }
  if (!anchors.length) return order;

  const liked = new Set(likedIds);
  const scored = [];
  for (const id of order) {
    const vector = embeddings.get(id);
    if (!vector || liked.has(id) || id === current) continue;
    const [best, second = 0] = distinct.map(anchor => dot(vector, anchor)).sort((a, b) => b - a);
    const score = best + Math.max(0, second - 0.8) * 0.5;
    scored.push({ id, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const pool = scored.slice(0, RECOMMENDATION_LIMIT * 4);
  const promoted = [];
  while (pool.length && promoted.length < RECOMMENDATION_LIMIT) {
    // Favor the best remaining matches while varying even the first track.
    const window = Math.min(16, pool.length);
    const index = Math.min(randomInt(window), randomInt(window));
    promoted.push(pool.splice(index, 1)[0].id);
  }
  const promotedIds = new Set(promoted);
  const ordinary = order.filter(id => !promotedIds.has(id));
  for (const [index, id] of promoted.entries()) {
    ordinary.splice(Math.min(index * 3, ordinary.length), 0, id);
  }
  return ordinary;
}

export function parseWavePilot(text) {
  const { userId, vectors, revision } = JSON.parse(text);
  if (!Number.isSafeInteger(userId) || userId < 1 || !vectors || Array.isArray(vectors)) throw new Error('invalid index');
  const embeddings = new Map(Object.entries(vectors));
  for (const vector of embeddings.values()) {
    if (!Array.isArray(vector) || vector.length !== 200 || !vector.every(Number.isFinite)) throw new Error('invalid embedding');
    const norm = vector.reduce((sum, value) => sum + value * value, 0);
    if (norm < 0.998 || norm > 1.002) throw new Error('unnormalized embedding');
  }
  return { userId, embeddings, revision: typeof revision === 'string' ? revision : createHash('sha256').update(text).digest('hex') };
}
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
export function loadWavePilot(path) {
  if (!path) return null;
  try {
    if (statSync(path).size > MAX_INDEX_BYTES) throw new Error('index too large');
    return parseWavePilot(readFileSync(path, 'utf8'));
  } catch (error) {
    console.warn('Wave personalization disabled:', error.message);
    return null;
  }
}

/** A bad/missing replacement never discards the last valid index. No playback mutation. */
export function createWavePilotCache(path, { intervalMs = 5000, now = Date.now, warn = console.warn } = {}) {
  let current = loadWavePilot(path), signature = null, checkedAt = -Infinity, pending = null;
  async function refresh() {
    if (!path || pending || now() - checkedAt < intervalMs) return pending;
    checkedAt = now();
    pending = (async () => {
      try {
        const info = await stat(path), nextSignature = [info.ino, info.size, info.mtimeMs].join(':');
        if (nextSignature === signature) return;
        if (info.size > MAX_INDEX_BYTES) throw new Error('index too large');
        const candidate = parseWavePilot(await readFile(path, 'utf8'));
        current = candidate; signature = nextSignature;
      } catch { warn('Wave index refresh failed; retaining last valid index'); }
    })();
    try { await pending; } finally { pending = null; }
  }
  const timer = path ? setInterval(() => { void refresh(); }, Math.max(100, intervalMs)) : null;
  timer?.unref();
  return { get() { void refresh(); return current; }, refresh, close() { if (timer) clearInterval(timer); } };
}
