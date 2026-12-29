import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import {openDatabase} from '../src/db.js';
import {createWaveService} from '../src/wave-service.js';
import {createWavePilotCache} from '../src/wave-personal.js';
const url=process.env.DATABASE_TEST_URL;
assert.ok(url,'DATABASE_TEST_URL required');
const client=new pg.Client({connectionString:url});let db,cache;
const folder=await fs.mkdtemp(path.join(os.tmpdir(),'fm-wave-index-'));
try{
  await client.connect();
  assert.match((await client.query('SELECT current_database() name')).rows[0].name,/^fm_wave_test_[a-z0-9_]+$/);
  assert.equal((await client.query("SELECT to_regclass('public.users') value")).rows[0].value,null);
  db=await openDatabase(url);
  const user=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('index-test','Fixture','not-a-login') RETURNING id").get();
  const ids=[];
  for(let i=0;i<30;i++){
    const id=crypto.randomUUID();ids.push(id);
    await db.prepare("INSERT INTO tracks(id,owner_id,title,filename,mime_type,size_bytes,storage_key,sha256) VALUES(?,?,'Fixture','fixture.mp3','audio/mpeg',10,?,?)").run(id,user.id,'originals/'+id,id);
  }
  await db.prepare('INSERT INTO track_likes(user_id,track_id) VALUES(?,?)').run(user.id,ids[0]);
  const file=path.join(folder,'index.json'),vector=[1,...Array(199).fill(0)];
  await fs.writeFile(file,JSON.stringify({userId:user.id,revision:'one',vectors:{[ids[0]]:vector}}));
  cache=createWavePilotCache(file,{intervalMs:0});await cache.refresh();
  const wave=createWaveService({db,pilotCache:cache,randomInt:()=>0});
  let session=await wave.create(user.id,{source:'all',operation_id:crypto.randomUUID()});
  const announced=session.next.map(t=>t.id);
  await fs.writeFile(file+'.tmp',JSON.stringify({userId:user.id,revision:'two',vectors:Object.fromEntries(ids.map(id=>[id,vector]))}));
  await fs.rename(file+'.tmp',file);await cache.refresh();
  const moved=await wave.move(user.id,session.id,{action:'next',revision:session.revision,operation_id:crypto.randomUUID()});
  assert.equal(moved.current.id,announced[0]);assert.deepEqual(moved.next.slice(0,3).map(t=>t.id),announced.slice(1));
  const row=await db.prepare('SELECT state_json FROM wave_sessions WHERE id=?').get(session.id);
  assert.equal(JSON.parse(row.state_json.profileKey)[0],'two');
  assert.equal(row.state_json.order.length,30);assert.equal(new Set(row.state_json.order).size,30);
  assert.deepEqual(row.state_json.past,[session.current.id]);
  console.log('Wave index integration OK: live reload, profile revision, current/history, four-track reserve and no duplicate tracks');
}finally{cache?.close();await db?.close();await client.end();await fs.rm(folder,{recursive:true,force:true});}
