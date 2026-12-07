import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { openDatabase } from '../src/db.js';
import { createWaveService } from '../src/wave-service.js';

const url = process.env.DATABASE_TEST_URL;
assert.ok(url, 'DATABASE_TEST_URL is required');
const client = new pg.Client({ connectionString: url });
let db;
try {
  await client.connect();
  const name = (await client.query('SELECT current_database() AS name')).rows[0].name;
  assert.match(name, /^fm_wave_test_[a-z0-9_]+$/, 'Dedicated disposable database required');
  assert.equal((await client.query("SELECT to_regclass('public.users') AS value")).rows[0].value, null);
  db = await openDatabase(url);
  const first = await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('wave-one','Fixture one','fixture') RETURNING id").get();
  const second = await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('wave-two','Fixture two','fixture') RETURNING id").get();
  const ids = Array.from({ length: 240 }, () => crypto.randomUUID());
  for (const [index, id] of ids.entries()) {
    await db.prepare(`INSERT INTO tracks(id,owner_id,title,artist,filename,mime_type,size_bytes,storage_key,sha256)
      VALUES(?,?,?,'Fixture artist','fixture.mp3','audio/mpeg',1000,?,?)`)
      .run(id, index % 2 ? first.id : second.id, `Fixture ${index}`, `originals/${id}.mp3`, id);
  }
  const wave = createWaveService({ db });
  const create = { source: 'all', operation_id: crypto.randomUUID() };
  let state = await wave.create(first.id, create);
  assert.deepEqual(JSON.parse(JSON.stringify(await wave.create(first.id, create))), JSON.parse(JSON.stringify(state)));
  assert.ok(state.current);
  assert.equal(state.next.length, 4);
  assert.equal('order' in state, false);
  assert.equal('storage_key' in state.current, false);
  await assert.rejects(wave.get(second.id, state.id), error => error.status === 404);
  await assert.rejects(wave.create(first.id, { ...create, source: 'liked' }), error => error.status === 400);
  const seen = new Set([state.current.id]);
  for (let index = 1; index < ids.length; index++) {
    const before = state;
    const command = { action: 'next', revision: state.revision, operation_id: crypto.randomUUID() };
    state = await wave.move(first.id, state.id, command);
    assert.deepEqual(JSON.parse(JSON.stringify(await wave.move(first.id, state.id, command))), JSON.parse(JSON.stringify(state)));
    assert.ok(!seen.has(state.current.id), 'Each track occurs once in a cycle');
    seen.add(state.current.id);
    assert.ok(state.next.length <= 4);
    if (index === 1) {
      const previous = await wave.move(first.id, state.id, { action: 'previous', revision: state.revision, operation_id: crypto.randomUUID() });
      assert.equal(previous.current.id, before.current.id);
      state = await wave.move(first.id, state.id, { action: 'next', revision: previous.revision, operation_id: crypto.randomUUID() });
      assert.equal(state.current.id, [...seen][1]);
    }
  }
  const boundary = state.current.id;
  state = await wave.move(first.id, state.id, { action: 'next', revision: state.revision, operation_id: crypto.randomUUID() });
  assert.notEqual(state.current.id, boundary);
  const competing = await Promise.allSettled([1, 2].map(() => wave.move(first.id, state.id, {
    action: 'next', revision: state.revision, operation_id: crypto.randomUUID(),
  })));
  assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(competing.find(result => result.status === 'rejected').reason.status, 409);
  state = await wave.get(first.id, state.id);
  await db.prepare('DELETE FROM tracks WHERE id=?').run(state.current.id);
  state = await wave.move(first.id, state.id, { action: 'next', revision: state.revision, operation_id: crypto.randomUUID() });
  assert.ok(state.current);
  // A new upload joins this cycle while the advertised four tracks keep their order.
  let growing = await wave.create(first.id, { source: 'all', operation_id: crypto.randomUUID() });
  const advertised = growing.next.map(track => track.id);
  const firstGrowingId = growing.current.id;
  const additions = Array.from({ length: 12 }, () => crypto.randomUUID());
  for (const id of additions) {
    await db.prepare(`INSERT INTO tracks(id,owner_id,title,filename,mime_type,size_bytes,storage_key,sha256)
      VALUES(?,?,'New upload','fixture.mp3','audio/mpeg',1000,?,?)`)
      .run(id, first.id, `originals/${id}.mp3`, id);
  }
  const uploadedMove = { action: 'next', revision: growing.revision, operation_id: crypto.randomUUID() };
  growing = await wave.move(first.id, growing.id, uploadedMove);
  assert.equal(growing.current.id, advertised[0]);
  assert.deepEqual(growing.next.slice(0, 3).map(track => track.id), advertised.slice(1));
  assert.deepEqual(JSON.parse(JSON.stringify(await wave.move(first.id, growing.id, uploadedMove))), JSON.parse(JSON.stringify(growing)));
  const growingState = (await db.prepare('SELECT state_json FROM wave_sessions WHERE id=?').get(growing.id)).state_json;
  assert.equal(growingState.order.length, ids.length - 1 + additions.length);
  assert.equal(growingState.index, 2);
  assert.equal(new Set(growingState.order).size, growingState.order.length);
  const heard = new Set([firstGrowingId, growing.current.id]);
  for (let index = growingState.index; index < growingState.order.length; index++) {
    growing = await wave.move(first.id, growing.id, { action: 'next', revision: growing.revision, operation_id: crypto.randomUUID() });
    assert.ok(!heard.has(growing.current.id), 'A new upload must not restart the existing cycle');
    heard.add(growing.current.id);
  }
  for (const id of additions) assert.ok(heard.has(id), 'New uploads must be heard during the current cycle');
  console.log('Wave uploads: protected prefetch, exact retry, retained cursor and new tracks in the current cycle OK');
  await db.close();
  db = await openDatabase(url);
  assert.equal((await createWaveService({ db }).get(first.id, state.id)).current.id, state.current.id);
  console.log('Wave PostgreSQL integration passed: 240 tracks, shared library, bounded DTO, full cycle, history, idempotency, ownership, concurrent moves, deletion and reconnect');
} finally {
  if (db) await db.close();
  await client.end();
}
