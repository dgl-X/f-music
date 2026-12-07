import test from 'node:test';
import assert from 'node:assert/strict';
import {createWaveHttpController} from '../src/wave-http.js';
import {validateWaveCommand} from '../src/wave-service.js';
const id='11111111-1111-4111-8111-111111111111';

test('Wave validates UUID, scope, revision and action before any mutation',()=>{
  for(const body of [null,[],{}, {operation_id:'x',source:'all'},{operation_id:id,source:'remote'}]){
    assert.throws(()=>validateWaveCommand(body,true),error=>error.status===400);
  }
  for(const body of [{operation_id:id,action:'next',revision:-1},{operation_id:id,action:'bad',revision:0},{operation_id:id,action:'next',revision:1.5}])assert.throws(()=>validateWaveCommand(body));
  assert.doesNotThrow(()=>validateWaveCommand({operation_id:id,source:'all'},true));
  assert.throws(()=>validateWaveCommand({operation_id:id,source:'liked'},true));
});
test('Wave HTTP scopes commands to the authenticated account and limits request bodies',async()=>{
  const calls=[],responses=[];
  const controller=createWaveHttpController({wave:{create:async(...args)=>{calls.push(args);return{id};}},readJson:async(_req,limit)=>{assert.equal(limit,4096);return{operation_id:id,source:'all'};},sendJson:(_res,status,body)=>responses.push({status,body})});
  assert.equal(await controller.handle({method:'POST'},{},new URL('http://music.test/api/wave/sessions'),{id:42},'/api/v1'),true);
  assert.equal(calls[0][0],42);assert.equal(calls[0][2],'/api/v1');assert.equal(responses[0].status,201);
  assert.equal(await controller.handle({method:'GET'},{},new URL('http://music.test/api/tracks'),{id:42}),false);
});
test('Wave HTTP returns conflict snapshot and propagates unexpected database failures',async()=>{
  const snapshot={id,revision:7};let fail=Object.assign(new Error('changed'),{code:'wave_stale_revision',status:409,session:snapshot});let response;
  const controller=createWaveHttpController({wave:{move:async()=>{throw fail;}},readJson:async()=>({}),sendJson:(_res,status,body)=>{response={status,body};}});
  await controller.handle({method:'POST'},{},new URL(`http://music.test/api/wave/sessions/${id}/move`),{id:1});
  assert.equal(response.status,409);assert.deepEqual(response.body.session,snapshot);
  fail=new Error('database unavailable');
  await assert.rejects(controller.handle({method:'POST'},{},new URL(`http://music.test/api/wave/sessions/${id}/move`),{id:1}),/database unavailable/);
});
