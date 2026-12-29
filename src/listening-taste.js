import { randomInt as cryptoRandomInt } from 'node:crypto';
import { featureEnabled } from './media-feature-settings.js';

/** Positive-only first experiment. A short session is not evidence of dislike. */
export function listeningTaste(rows, now = Date.now()) {
  const tracks = new Map();
  for (const row of rows) {
    const duration = Number(row.duration_seconds) * 1000;
    const elapsed = Number(row.elapsed_ms);
    const age = Math.max(0, now - new Date(row.started_at).getTime());
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(elapsed) ||
      !Number.isFinite(age) || age > 30 * 86400000 || elapsed < duration * 0.8) continue;
    const value = tracks.get(row.track_id) || { id: row.track_id, title: row.title || '', artist: row.artist || '', long_listens: 0, evidence: 0 };
    value.long_listens++;
    // One session contributes at most one vote, regardless of seeks or loops.
    value.evidence += 2 ** (-age / (14 * 86400000));
    tracks.set(row.track_id, value);
  }
  return [...tracks.values()].map(row => ({ ...row,
    score: Math.min(3, Math.log2(1 + row.evidence)),
  })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 64);
}

export async function loadListeningTaste(db, userId) {
  const preference = await db.prepare('SELECT enabled,personalization_enabled FROM listening_preferences WHERE user_id=?').get(userId);
  if (!preference?.enabled || !preference.personalization_enabled) return [];
  const rows = await db.prepare(`SELECT s.track_id,s.elapsed_ms,s.started_at,t.duration_seconds,t.title,t.artist
    FROM listening_sessions s JOIN tracks t ON t.id=s.track_id
    WHERE s.user_id=? AND s.started_at>=CURRENT_TIMESTAMP-INTERVAL '30 days'
      AND s.elapsed_ms>0 AND NOT EXISTS(SELECT 1 FROM track_dislikes d WHERE d.user_id=s.user_id AND d.track_id=s.track_id)
    ORDER BY s.started_at DESC,s.playback_id LIMIT 5000`).all(userId);
  return listeningTaste(rows);
}

/** Promote at most a quarter of the queue, preserving variety and every track. */
export function orderWithListeningTaste(order, taste, current = null, randomInt = cryptoRandomInt) {
  const allowed = new Set(order);
  const count = Math.min(16, Math.floor(order.length / 4));
  const pool = taste.filter(row => row.id !== current && allowed.has(row.id));
  const promoted = [];
  while (pool.length && promoted.length < count) {
    const index = randomInt(Math.min(4, pool.length));
    promoted.push(pool.splice(index, 1)[0].id);
  }
  const selected = new Set(promoted);
  const result = order.filter(id => !selected.has(id));
  for (const [index, id] of promoted.entries()) result.splice(Math.min(index * 4 + 1, result.length), 0, id);
  return result;
}

export function createListeningTaste({ db }) {
  async function personal(userId) {
    const pref = await db.prepare('SELECT enabled,personalization_enabled FROM listening_preferences WHERE user_id=?').get(userId);
    const tracks = await loadListeningTaste(db, userId);
    return { enabled: Boolean(pref?.personalization_enabled), collecting: Boolean(pref?.enabled),
      recommendations_enabled: await featureEnabled(db, 'wave_recommendations'),
      basis: 'long_listens_v1', window_days: 30, tracks };
  }
  async function configure(userId, enabled) {
    await db.prepare(`INSERT INTO listening_preferences(user_id,personalization_enabled) VALUES(?,?)
      ON CONFLICT(user_id) DO UPDATE SET personalization_enabled=excluded.personalization_enabled`).run(userId, enabled);
    return personal(userId);
  }
  return { personal, configure };
}
