import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import {openDatabase} from '../src/db.js';
import {createWaveService} from '../src/wave-service.js';
import {createConnectService} from '../src/connect-service.js';

const url=process.env.DATABASE_TEST_URL;
assert.ok(url,'DATABASE_TEST_URL required');
const client=new pg.Client({connectionString:url});
let db;
try {
  await client.connect();
  assert.match((await client.query('SELECT current_database() AS name')).rows[0].name,/^fm_wave_test_[a-z0-9_]+$/);
  assert.equal((await client.query("SELECT to_regclass('public.users') AS value")).rows[0].value,null);
  db=await openDatabase(url);
  const user=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('wave-connect','Fixture','fixture') RETURNING id").get();
  const other=await db.prepare("INSERT INTO users(username,display_name,password_hash) VALUES('other','Other','fixture') RETURNING id").get();
  for(let i=0;i<12;i++){
    const id=crypto.randomUUID();
    await db.prepare("INSERT INTO tracks(id,owner_id,title,filename,mime_type,size_bytes,storage_key,sha256) VALUES(?,?,'Fixture','fixture.mp3','audio/mpeg',10,?,?)").run(id,user.id,`originals/${id}`,id);
  }
  const wave=createWaveService({db,connectEnabled:true});
  const connect=createConnectService({db,enabled:true});
  const web='web_fixture_0123456789',android='android_fixture_0123456789',old='old_fixture_0123456789';
  for(const [id,type,supported] of [[web,'web',true],[android,'android',true],[old,'web',false]]) {
    await connect.registerDevice(user.id,{id,name:type,client_type:type,capabilities:{transfer_prepare:true,wave_v1:supported}});
  }
  await connect.setSettings(user.id,true);
  let session=await wave.create(user.id,{source:'all',operation_id:crypto.randomUUID(),device_id:web,playback_epoch:0});
  const transport=()=>({wave_session_id:session.id,track_id:session.current.id,queue:[session.current,...session.next].map(t=>t.id),position_seconds:43,playing:true,shuffle:false,repeat_mode:'off'});
  let current=(await connect.updateState(user.id,web,{...transport(),playback_epoch:0})).state;
  let owner=web,target=android;
  for(let pass=0;pass<2;pass++){
    const snapshot=transport();
    assert.equal((await connect.requestTransfer(user.id,owner,old,snapshot)).status,'invalid');
    const request=await connect.requestTransfer(user.id,owner,target,snapshot);
    assert.equal(request.status,'ok');
    const command=async(device,action)=>{
      const values=await connect.pollCommands(user.id,device);
      assert.equal(values.length,1);assert.equal(values[0].action,action);return values[0];
    };
    await assert.rejects(wave.move(user.id,session.id,{action:'next',revision:session.revision,operation_id:crypto.randomUUID(),device_id:owner,playback_epoch:current.playback_epoch}),e=>e.status===423);
    const prepare=await command(target,'transfer');
    assert.equal(prepare.payload.wave_session_id,session.id);
    const fetched=await wave.get(user.id,session.id);
    assert.equal(fetched.current.id,snapshot.track_id);
    await assert.rejects(wave.get(other.id,session.id),e=>e.status===404);
    const missingMode=await connect.acknowledge(user.id,target,prepare.id,{success:true,result:{state:{...snapshot,wave_session_id:null,playing:false}}});
    assert.equal(missingMode.status,'invalid');
    const prepared=await connect.acknowledge(user.id,target,prepare.id,{success:true,result:{state:{...snapshot,playing:false}}});
    current=prepared.state;
    assert.equal(current.active_device_id,target);assert.equal(current.wave_session_id,session.id);assert.equal(current.playing,false);
    const deactivate=await command(owner,'deactivate');
    await connect.acknowledge(user.id,owner,deactivate.id,{success:true,result:{state:{...snapshot,position_seconds:45,playing:false}}});
    const activate=await command(target,'activate');
    assert.equal(activate.payload.position_seconds,45);
    current=(await connect.acknowledge(user.id,target,activate.id,{success:true,result:{state:{...snapshot,position_seconds:45,playing:true}}})).state;
    assert.equal(current.wave_session_id,session.id);assert.equal(current.playing,true);
    await assert.rejects(wave.move(user.id,session.id,{action:'next',revision:session.revision,operation_id:crypto.randomUUID(),device_id:owner,playback_epoch:current.playback_epoch-1}),e=>e.status===423);
    session=await wave.move(user.id,session.id,{action:'next',revision:session.revision,operation_id:crypto.randomUUID(),device_id:target,playback_epoch:current.playback_epoch});
    const next=await connect.sendCommand(user.id,owner,'next');
    const navigation=await command(target,'next');assert.equal(next.command_id,navigation.id);
    session=await wave.move(user.id,session.id,{action:'next',revision:session.revision,operation_id:crypto.randomUUID(),device_id:target,playback_epoch:current.playback_epoch});
    current=(await connect.acknowledge(user.id,target,navigation.id,{success:true,result:{state:transport()}})).state;
    assert.equal(current.track_id,session.current.id);assert.deepEqual(current.queue,transport().queue);assert.equal(current.wave_session_id,session.id);
    [owner,target]=[target,owner];
  }
  const ordinary=await connect.updateState(user.id,owner,{...transport(),wave_session_id:null,playback_epoch:current.playback_epoch});
  assert.equal(ordinary.state.wave_session_id,null);
  console.log('Wave Connect PostgreSQL: WEB→Android→WEB, cursor identity, position, staged pause/activate, epoch fence, handoff freeze, commands, old clients, ownership and ordinary mode OK');
} finally {if(db)await db.close();await client.end();}
