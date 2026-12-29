import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import {openDatabase} from '../src/db.js';
import {createRecognitionHttpController} from '../src/recognition-http.js';
import {createRecognitionService} from '../src/recognition-service.js';
const url=process.env.DATABASE_TEST_URL;assert.ok(url,'DATABASE_TEST_URL required');
const client=new pg.Client({connectionString:url});let db;
const folder=await fs.mkdtemp(path.join(os.tmpdir(),'fm-recognition-'));
try{
 await client.connect();assert.match((await client.query('SELECT current_database() name')).rows[0].name,/^fm_recognition_test_[a-z0-9_]+$/);
 assert.equal((await client.query("SELECT to_regclass('public.users') value")).rows[0].value,null);
 db=await openDatabase(url);
 const user=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('recognition','Fixture','not-a-login') RETURNING id").get();
 const controller=createRecognitionHttpController({db,recognition:{settings:async()=>({enabled:false}),processNext:async()=>false},readJson:async req=>req.body,sendJson(res,status,body){res.status=status;res.body=body;},runSoon:()=>{}});
 async function request(method,route,body={},admin=true){const res={};await controller.handle({method,body},res,new URL('https://music.test/api/recognition'+route),{is_admin:admin});return res;}
 async function add(status,cover=false){
  const id=crypto.randomUUID();await db.prepare("INSERT INTO tracks(id,owner_id,title,artist,filename,mime_type,size_bytes,storage_key,sha256,cover_key,duration_seconds) VALUES(?,?,'Original','Original','fixture.mp3','audio/mpeg',10,?,?,?,200)").run(id,user.id,id+'.mp3',id,cover?'cover.jpg':null);
  await fs.writeFile(path.join(folder,id+'.mp3'),'fixture');
  return await db.prepare('INSERT INTO recognition_jobs(track_id,status) VALUES(?,?) RETURNING *').get(id,status);
 }
 const jobs=[];
 for(const [status,cover] of [['ignored',false],['ignored',true],['applied',false],['applied',true],['review',false],['failed',false],['queued',false]])jobs.push(await add(status,cover));
 let list=await request('GET','');assert.equal(list.body.items.length,4);assert.ok(list.body.items.every(item=>item.status!=='ignored'));
 const ids=list.body.items.map(item=>Number(item.id));
 assert.equal((await request('POST','/bulk',{ids,action:'ignore'},false)).status,403);
 assert.equal((await request('POST','/bulk',{ids,action:'ignore'})).body.updated,4);
 assert.deepEqual((await request('GET','')).body.items,[]);
 assert.equal(Number((await db.prepare('SELECT count(*) count FROM tracks').get()).count),7);
 await request('POST','/retry-all');assert.deepEqual((await request('GET','')).body.items,[]);
 await request('POST',`/${jobs[0].id}/retry`);assert.equal((await request('GET','')).body.items.length,1);
 await request('POST',`/${jobs[0].id}/ignore`);
 await fs.writeFile(path.join(folder,'fixture.mp3'),'fixture');
 for(const fail of [false,true]){
  const job=await add('queued');
  const service=createRecognitionService({db,storageDir:folder,uploadDir:folder,extractCover:async()=>null,defaultEnabled:true,defaultClientKey:'fixture',logError:()=>{},
   execute:async()=>JSON.stringify({duration:200,fingerprint:'fixture'}),fetchImpl:async()=>{
    await request('POST',`/${job.id}/ignore`);
    if(fail)throw Error('provider failed');
    return{ok:true,json:async()=>({status:'ok',results:[{score:1,recordings:[{title:'Changed',duration:200,artists:[{name:'Changed'}]}]}]})};
   }});
  await service.processNext();
  assert.equal((await db.prepare('SELECT status FROM recognition_jobs WHERE id=?').get(job.id)).status,'ignored');
  assert.equal((await db.prepare('SELECT title FROM tracks WHERE id=?').get(job.track_id)).title,'Original');
 }
 console.log('Recognition SQL OK: bulk dismiss, no-cover, persistence, retry-all, permissions, files retained and late provider success/error');
}finally{await db?.close();await client.end();await fs.rm(folder,{recursive:true,force:true});}
