import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWavePilotCache, parseWavePilot} from '../src/wave-personal.js';
import {mergeIndex, trackFingerprint, MODEL_SHA256, ANALYSIS_VERSION} from '../scripts/audio-features/index-format.mjs';
const vector=()=>[1,...Array(199).fill(0)];
const track={id:'a',sha256:'source',source_key:'originals/a',duration_seconds:200};
const payload=()=>({model_sha256:MODEL_SHA256,analysis_version:ANALYSIS_VERSION,updates:[{id:'a',fingerprint:trackFingerprint(track),vector:vector()}]});

test('index publication merges only unchanged available sources and preserves old vectors',()=>{
  const old={userId:1,vectors:{old:vector()}};
  const result=mergeIndex(old,payload(),[track,{...track,id:'old'}]);
  assert.deepEqual(Object.keys(result.index.vectors).sort(),['a','old']);
  assert.deepEqual(result.applied,['a']);assert.equal(result.index.source_hashes.a,trackFingerprint(track));
  assert.ok(result.index.revision);assert.deepEqual(old,{userId:1,vectors:{old:vector()}});
  assert.deepEqual(mergeIndex(old,payload(),[{...track,sha256:'changed'}]).applied,[]);
  assert.deepEqual(mergeIndex(old,payload(),[]).applied,[]);
});
test('model changes, malformed vectors and oversized batches cannot corrupt the index',()=>{
  for(const change of [{model_sha256:'other'},{analysis_version:'other'},{updates:Array(9).fill(payload().updates[0])},
    {updates:[{...payload().updates[0],vector:Array(200).fill(0)}]},
    {updates:[{...payload().updates[0],vector:[NaN,...Array(199).fill(0)]}]}]){
    assert.throws(()=>mergeIndex({userId:1,vectors:{}},{...payload(),...change},[track]));
  }
  assert.throws(()=>mergeIndex({model_sha256:'other',vectors:{}},payload(),[track]));
  assert.throws(()=>mergeIndex({analysis_version:'other',vectors:{}},payload(),[track]));
});
test('legacy adoption is explicit and fingerprints existing immutable track IDs once',()=>{
  const old={userId:1,vectors:{a:vector()}};
  const base={...payload(),updates:[]};
  assert.equal(mergeIndex(old,base,[track]).index.source_hashes.a,undefined);
  assert.equal(mergeIndex(old,{...base,seed_legacy:true},[track]).index.source_hashes.a,trackFingerprint(track));
});
test('hot reload observes atomic replacement, retains last good on corruption or missing file',async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'fm-index-')),file=path.join(folder,'index.json');let clock=0;
  const content=revision=>JSON.stringify({userId:1,revision,vectors:{a:vector()}});
  let cache;
  try{
    await fs.writeFile(file,content('one'));
    cache=createWavePilotCache(file,{now:()=>clock,intervalMs:10,warn:()=>{}});
    await cache.refresh();assert.equal(cache.get().revision,'one');
    await fs.writeFile(file+'.tmp',content('two'));await fs.rename(file+'.tmp',file);clock=20;
    await cache.refresh();assert.equal(cache.get().revision,'two');
    await fs.writeFile(file,'partial');clock=40;await cache.refresh();assert.equal(cache.get().revision,'two');
    await fs.unlink(file);clock=60;await cache.refresh();assert.equal(cache.get().revision,'two');
    await fs.writeFile(file,content('three'));clock=80;await cache.refresh();assert.equal(cache.get().revision,'three');
  }finally{cache?.close();await fs.rm(folder,{recursive:true,force:true});}
});
test('unconfigured index remains optional and invalid vectors cannot skew cosine',async()=>{
  const cache=createWavePilotCache(undefined);assert.equal(cache.get(),null);await cache.refresh();
  assert.throws(()=>parseWavePilot(JSON.stringify({userId:1,vectors:{a:Array(200).fill(2)}})));
});
