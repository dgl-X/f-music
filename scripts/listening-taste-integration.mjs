import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';
import {openDatabase} from '../src/db.js';
import {createListeningTaste,loadListeningTaste} from '../src/listening-taste.js';
import {createListeningEvents} from '../src/listening-events.js';
import {createWaveService} from '../src/wave-service.js';
const url=process.env.DATABASE_TEST_URL;
assert.ok(url,'DATABASE_TEST_URL required');
const admin=new pg.Client({connectionString:url});let db;
try {
  await admin.connect();
  assert.match((await admin.query('SELECT current_database() name')).rows[0].name,/^fm_wave_test_[a-z0-9_]+$/);
  assert.equal((await admin.query("SELECT to_regclass('public.users') value")).rows[0].value,null);
  // Exercise an existing schema upgrade as well as the new preference default.
  await admin.query(fs.readFileSync(new URL('../test/fixtures/db-v0.1.36.sql',import.meta.url),'utf8'));
  db=await openDatabase(url);
  const user=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('taste','Fixture','not-a-login') RETURNING id").get();
  const other=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('other','Fixture','not-a-login') RETURNING id").get();
  const events=createListeningEvents({db}),taste=createListeningTaste({db}),wave=createWaveService({db,randomInt:()=>0});
  await events.configure(user.id,true);
  assert.equal((await events.settings(user.id)).personalization_enabled,false);
  for(let i=0;i<20;i++){
    const id=crypto.randomUUID();
    await db.prepare("INSERT INTO tracks(id,owner_id,title,filename,mime_type,size_bytes,storage_key,sha256,duration_seconds) VALUES(?,?,'Fixture','fixture.mp3','audio/mpeg',10,?,?,200)").run(id,user.id,`originals/${id}`,id);
  }
  const create=()=>wave.create(user.id,{source:'all',operation_id:crypto.randomUUID()});
  const baseline=await create();
  const state=(await db.prepare('SELECT state_json FROM wave_sessions WHERE id=?').get(baseline.id)).state_json;
  const target=state.order.at(-1);
  for(let i=0;i<2;i++)await db.prepare(`INSERT INTO listening_sessions(user_id,playback_id,auth_session_id,generation,track_id,client_type,threshold_ms,elapsed_ms,qualified,started_at)
    VALUES(?,?,99,1,?,'android',30000,180000,TRUE,CURRENT_TIMESTAMP-INTERVAL '1 day')`).run(user.id,crypto.randomUUID(),target);
  assert.deepEqual(await loadListeningTaste(db,user.id),[]);
  await taste.configure(user.id,true);
  assert.equal((await taste.personal(user.id)).tracks[0].long_listens,2);
  assert.deepEqual(await loadListeningTaste(db,other.id),[]);
  const personalized=await create();
  assert.equal(personalized.next[0].id,target);
  assert.equal(personalized.current.id,baseline.current.id);
  await db.prepare("INSERT INTO app_settings(key,value) VALUES('wave_recommendations_enabled','false')").run();
  assert.equal((await taste.personal(user.id)).recommendations_enabled,false);
  const disabled=await create();
  assert.deepEqual((await db.prepare('SELECT state_json FROM wave_sessions WHERE id=?').get(disabled.id)).state_json.order,state.order);
  await db.prepare("DELETE FROM app_settings WHERE key='wave_recommendations_enabled'").run();
  // Existing queued lookahead survives turning personalization off.
  await taste.configure(user.id,false);
  const command={action:'next',revision:personalized.revision,operation_id:crypto.randomUUID()};
  const moved=await wave.move(user.id,personalized.id,command);
  assert.equal(moved.current.id,target);
  assert.deepEqual(JSON.parse(JSON.stringify(await wave.move(user.id,personalized.id,command))),JSON.parse(JSON.stringify(moved)));
  await taste.configure(user.id,true);
  await db.prepare('INSERT INTO track_dislikes(user_id,track_id) VALUES(?,?)').run(user.id,target);
  assert.deepEqual(await loadListeningTaste(db,user.id),[]);
  await db.prepare('DELETE FROM track_dislikes WHERE user_id=?').run(user.id);
  await events.configure(user.id,false);assert.deepEqual(await loadListeningTaste(db,user.id),[]);
  await events.configure(user.id,true);await events.clear(user.id);
  assert.deepEqual(await loadListeningTaste(db,user.id),[]);
  console.log('Taste integration OK: schema upgrade, opt-in, account isolation, promotion, reserve, retry, dislikes and clear');
} finally {await db?.close();await admin.end();}
