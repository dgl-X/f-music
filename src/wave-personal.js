import { randomInt as cryptoRandomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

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

export function loadWavePilot(path) {
  if (!path) return null;
  try {
    const { userId, vectors } = JSON.parse(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('invalid account ID');
    const embeddings = new Map(Object.entries(vectors));
    for (const vector of embeddings.values()) {
      if (!Array.isArray(vector) || vector.length !== 200 || !vector.every(Number.isFinite)) {
        throw new Error('invalid embedding');
      }
    }
    return { userId, embeddings };
  } catch (error) {
    console.warn('Wave personalization disabled:', error.message);
    return null;
  }
}
