import test from 'node:test';
import assert from 'node:assert/strict';
import { guardWaveRenderer, waveSessionId } from '../src/wave-connect.js';
import { normalizeConnectNavigation, createConnectService } from '../src/connect-service.js';
const id = '11111111-1111-4111-8111-111111111111';
function database({enabled=true,active='web_device',epoch=7,pending=false}={}) {
  const calls=[];
  return {calls,prepare(sql){return{async get(){calls.push(sql);
    if(sql.includes('connect_preferences'))return{enabled};
    if(sql.includes('connect_state'))return{active_device_id:active,playback_epoch:epoch};
    if(sql.includes('connect_commands'))return pending?{id:1}:null;
  }}}};
}
test('Wave renderer checks ownership and epoch, freezes during handoff',async()=>{
  for (const body of [{}, {device_id:'other',playback_epoch:7}, {device_id:'web_device',playback_epoch:6}]) {
    await assert.rejects(guardWaveRenderer(database(),1,body,true),e=>e.status===423);
  }
  await guardWaveRenderer(database(),1,{device_id:'web_device',playback_epoch:7},true);
  await assert.rejects(guardWaveRenderer(database({pending:true}),1,{device_id:'web_device',playback_epoch:7},true),e=>e.status===423);
});
test('Connect off and unclaimed player keep standalone Wave compatible',async()=>{
  const db=database();await guardWaveRenderer(db,1,{},false);assert.equal(db.calls.length,0);
  await guardWaveRenderer(database({enabled:false}),1,{},true);
  await guardWaveRenderer(database({active:null}),1,{},true);
});
test('Connect navigation preserves explicit Wave identity and clears it for ordinary playback',()=>{
  assert.equal(waveSessionId('bad'),null);
  assert.equal(normalizeConnectNavigation({wave_session_id:id},['a']).wave_session_id,id);
  assert.equal(normalizeConnectNavigation({wave_session_id:null},['a']).wave_session_id,null);
  assert.equal(normalizeConnectNavigation({wave_session_id:'bad'},['a']).wave_session_id,null);
});
test('Wave transfer refuses an old target or stale cursor before modifying commands',async()=>{
  for (const config of [{supported:false,current:'a'}, {supported:true,current:'b'}, {supported:true,current:'a',missing:true}]) {
    let writes=0;
    const tx={prepare(sql){return{async get(){
      if(sql.startsWith('SELECT id FROM connect_devices'))return{id:'device'};
      if(sql.startsWith('SELECT active_device_id'))return{active_device_id:'source',playback_epoch:1};
      if(sql.startsWith('SELECT capabilities_json'))return{capabilities_json:{wave_v1:config.supported}};
      if(sql.startsWith('SELECT state_json'))return config.missing?null:{state_json:{current:config.current}};
    },async run(){writes++;}}}};
    const connect=createConnectService({db:{transaction:fn=>fn(tx)}});
    const result=await connect.requestTransfer(1,'source','target',{track_id:'a',wave_session_id:id});
    assert.equal(result.status,'invalid');assert.equal(writes,0);
  }
});
