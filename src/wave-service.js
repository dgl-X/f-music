import crypto from 'node:crypto';
import { createCatalogService } from './catalog-service.js';
import { featureEnabled } from './media-feature-settings.js';
import { includeNewWaveTracks, deprioritizeWaveOrder, moveWaveDislikesToTail } from './wave-order.js';
import { createWavePilotCache, orderWithSimilarTracks } from './wave-personal.js';
import { loadListeningTaste, orderWithListeningTaste } from './listening-taste.js';
import { guardWaveRenderer } from './wave-connect.js';

const WINDOW_SIZE = 4;
const HISTORY_LIMIT = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const failure = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

export function validateWaveCommand(body, creating = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure('wave_invalid_command', 'Некорректная команда очереди');
  if (!UUID.test(body.operation_id || '')) throw failure('wave_invalid_operation', 'Нужен UUID команды');
  if (creating) {
    if (body.source !== 'all') throw failure('wave_invalid_source', 'Неизвестный источник музыки');
  } else if (!['next', 'previous'].includes(body.action) || !Number.isSafeInteger(body.revision) || body.revision < 0) {
    throw failure('wave_invalid_command', 'Некорректная команда очереди');
  }
}

/** The full order stays on the server. Only the current track and a bounded preview leave it. */
export function createWaveService({ db, randomInt = crypto.randomInt, connectEnabled = false,
  pilotCache = createWavePilotCache(process.env.FM_WAVE_PILOT_FILE) }) {

  function shuffled(ids, current = null) {
    const order = [...ids];
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (order.length > 1 && order[0] === current) order.push(order.shift());
    return order;
  }

  async function profile(tx, userId) {
    const pilot = pilotCache.get();
    if (!await featureEnabled(tx, 'wave_recommendations')) return { anchors: [], taste: [], indexRevision: null };
    const taste = await loadListeningTaste(tx, userId);
    const likes = pilot ? await tx.prepare('SELECT track_id FROM track_likes WHERE user_id=? ORDER BY created_at DESC,track_id').all(userId) : [];
    const anchors = [...new Set([...likes.map(row => row.track_id).filter(id => pilot.embeddings.has(id)).slice(0, taste.length ? 8 : undefined), ...taste.slice(0, 4).map(row => row.id)])]
      .filter(id => pilot?.embeddings.has(id));
    return { anchors, taste, indexRevision: pilot?.revision || null, embeddings: pilot?.embeddings };
  }

  const profileKey = profile => JSON.stringify([profile.indexRevision, profile.anchors, profile.taste.map(row => [row.id, row.long_listens])]);

  async function disliked(tx,userId) {
    return (await tx.prepare('SELECT track_id FROM track_dislikes WHERE user_id=? ORDER BY track_id').all(userId)).map(row=>row.track_id);
  }

  function cycleOrder(ids, likes, current = null, dislikes = []) {
    const order = shuffled(ids, current);
    const similar = likes.anchors.length ? orderWithSimilarTracks(order, likes.anchors, likes.embeddings, current, randomInt) : order;
    return deprioritizeWaveOrder(orderWithListeningTaste(similar, likes.taste, current, randomInt), dislikes);
  }

  function refreshRemaining(state, allowed, likes) {
    const key = profileKey(likes);
    if (state.profileKey === key) return;
    state.profileKey = key;
    const remaining = state.order.slice(state.index);
    let reserve = Math.max(0, WINDOW_SIZE - state.future.filter(id => allowed.has(id)).length);
    let boundary = 0;
    while (reserve && boundary < remaining.length) {
      if (allowed.has(remaining[boundary++])) reserve--;
    }
    state.order = state.order.slice(0, state.index + boundary)
      .concat(cycleOrder(remaining.slice(boundary), likes, state.current));
  }

  async function candidates(tx, userId, source) {
    const rows = await tx.prepare(`SELECT tracks.id FROM tracks WHERE TRUE ${source === 'liked'
      ? 'AND EXISTS(SELECT 1 FROM track_likes WHERE track_id=tracks.id AND user_id=?)' : ''} ORDER BY tracks.id`)
      .all(...(source === 'liked' ? [userId] : []));
    return rows.map(row => row.id);
  }

  async function snapshot(tx, row, available, apiPrefix) {
    const state = row.state_json;
    const allowed = new Set(available);
    const next = [...state.future, ...state.order.slice(state.index)].filter(id => allowed.has(id)).slice(0, WINDOW_SIZE);
    const ids = [...new Set([state.current, ...next].filter(Boolean))];
    const catalog = createCatalogService({ db: tx, apiPrefix });
    const resolved = ids.length ? await catalog.listTracks({
      userId: row.user_id, searchParams: new URLSearchParams({ limit: String(ids.length) }), trackIds: ids,
    }) : { items: [] };
    const tracks = new Map(resolved.items.map(track => [track.id, track]));
    return {
      id: row.id, source: row.source, revision: row.revision,
      current: tracks.get(state.current) || null,
      next: next.map(id => tracks.get(id)).filter(Boolean),
      has_previous: state.past.length > 0,
      has_next: available.length > 0,
    };
  }

  async function remembered(tx, row, body, action) {
    const old = await tx.prepare('SELECT action,expected_revision,result_json FROM wave_operations WHERE session_id=? AND operation_id=?')
      .get(row.id, body.operation_id);
    if (!old) return null;
    if (old.action !== action || old.expected_revision !== (body.revision ?? 0)) {
      throw failure('wave_operation_conflict', 'UUID уже использован другой командой', 409);
    }
    return old.result_json;
  }

  async function remember(tx, row, body, action, result) {
    await tx.prepare(`INSERT INTO wave_operations(session_id,operation_id,action,expected_revision,result_json)
      VALUES(?,?,?,?,?::jsonb)`).run(row.id, body.operation_id, action, body.revision ?? 0, JSON.stringify(result));
    return result;
  }

  async function create(userId, body, apiPrefix = '/api/v1') {
    validateWaveCommand(body, true);
    return db.transaction(async tx => {
      await guardWaveRenderer(tx, userId, body, connectEnabled);
      await tx.prepare("DELETE FROM wave_sessions WHERE user_id=? AND updated_at<CURRENT_TIMESTAMP-INTERVAL '30 days'").run(userId);
      const ids = await candidates(tx, userId, body.source);
      const likes = await profile(tx, userId);
      const order = cycleOrder(ids, likes, null, await disliked(tx,userId));
      const state = { current: order[0] || null, order, index: order.length ? 1 : 0, past: [], future: [], profileKey: profileKey(likes) };
      await tx.prepare(`INSERT INTO wave_sessions(id,user_id,source,state_json) VALUES(?,?,?,?::jsonb) ON CONFLICT(id) DO NOTHING`)
        .run(body.operation_id, userId, body.source, JSON.stringify(state));
      const row = await tx.prepare('SELECT * FROM wave_sessions WHERE id=? AND user_id=? FOR UPDATE').get(body.operation_id, userId);
      if (!row) throw failure('wave_not_found', 'Сессия не найдена', 404);
      if (row.source !== body.source) throw failure('wave_operation_conflict', 'UUID уже использован с другим источником', 409);
      const previous = await remembered(tx, row, body, 'create');
      if (previous) return previous;
      return remember(tx, row, body, 'create', await snapshot(tx, row, ids, apiPrefix));
    });
  }

  async function get(userId, id, apiPrefix = '/api/v1') {
    if (!UUID.test(id)) throw failure('wave_not_found', 'Сессия не найдена', 404);
    const row = await db.prepare('SELECT * FROM wave_sessions WHERE id=? AND user_id=?').get(id, userId);
    if (!row) throw failure('wave_not_found', 'Сессия не найдена', 404);
    return snapshot(db, row, await candidates(db, userId, row.source), apiPrefix);
  }

  async function move(userId, id, body, apiPrefix = '/api/v1') {
    validateWaveCommand(body);
    if (!UUID.test(id)) throw failure('wave_not_found', 'Сессия не найдена', 404);
    return db.transaction(async tx => {
      await guardWaveRenderer(tx, userId, body, connectEnabled);
      const row = await tx.prepare('SELECT * FROM wave_sessions WHERE id=? AND user_id=? FOR UPDATE').get(id, userId);
      if (!row) throw failure('wave_not_found', 'Сессия не найдена', 404);
      const previous = await remembered(tx, row, body, body.action);
      if (previous) return previous;
      const ids = await candidates(tx, userId, row.source);
      if (row.revision !== body.revision) {
        const error = failure('wave_stale_revision', 'Очередь уже изменилась', 409);
        error.session = await snapshot(tx, row, ids, apiPrefix);
        throw error;
      }
      const state = row.state_json;
      includeNewWaveTracks(state, ids, randomInt, WINDOW_SIZE);
      const allowed = new Set(ids);
      const current = state.current;
      let selected = null;
      if (body.action === 'previous') {
        // History remains playable even after removing a like.
        const existing = new Set(await candidates(tx, userId, 'all'));
        while (state.past.length && !selected) {
          const id = state.past.pop();
          if (existing.has(id)) selected = id;
        }
        if (selected && current) state.future.unshift(current);
      } else {
        const likes = await profile(tx, userId);
        refreshRemaining(state, allowed, likes);
        const dislikes = await disliked(tx,userId);
        moveWaveDislikesToTail(state,dislikes);
        while (state.future.length && !selected) {
          const id = state.future.shift();
          if (allowed.has(id)) selected = id;
        }
        while (state.index < state.order.length && !selected) {
          const id = state.order[state.index++];
          if (allowed.has(id)) selected = id;
        }
        if (!selected && ids.length) {
          state.order = cycleOrder(ids, likes, current, dislikes);
          state.index = 1;
          selected = state.order[0];
        }
        if (selected && current) state.past.push(current);
      }
      if (selected) state.current = selected;
      else if (body.action === 'next') state.current = null;
      state.past = state.past.slice(-HISTORY_LIMIT);
      state.future = state.future.slice(0, HISTORY_LIMIT);
      row.revision++;
      await tx.prepare('UPDATE wave_sessions SET state_json=?::jsonb,revision=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?')
        .run(JSON.stringify(state), row.revision, id, userId);
      if (row.revision % 64 === 0) {
        await tx.prepare("DELETE FROM wave_operations WHERE session_id=? AND action<>'create' AND expected_revision<?")
          .run(id, row.revision - 256);
      }
      return remember(tx, row, body, body.action, await snapshot(tx, row, ids, apiPrefix));
    });
  }

  return { create, get, move };
}
