import test from 'node:test';
import assert from 'node:assert/strict';
import {listeningTaste, loadListeningTaste, orderWithListeningTaste, createListeningTaste} from '../src/listening-taste.js';
import {createListeningStatisticsHttp} from '../src/listening-statistics-http.js';
const now=Date.parse('2026-12-27T00:00:00Z');
const sample=(id,elapsed=160000,age=0)=>({track_id:id,duration_seconds:200,elapsed_ms:elapsed,started_at:new Date(now-age*86400000).toISOString()});

test('taste uses measured long listening, not thirty-second qualification or short starts',()=>{
  const rows=[sample('full'),sample('short',30000),sample('unknown',200000),sample('old',200000,31)];rows[2].duration_seconds=null;
  assert.deepEqual(listeningTaste(rows,now).map(row=>row.id),['full']);
});
test('repeat evidence is capped, decays, and does not invent completion from seeking',()=>{
  const result=listeningTaste([sample('repeat'),sample('repeat'),sample('recent'),sample('aged',160000,14),sample('loop',9000000)],now);
  assert.ok(result.find(r=>r.id==='repeat').score>result.find(r=>r.id==='recent').score);
  assert.ok(result.find(r=>r.id==='recent').score>result.find(r=>r.id==='aged').score);
  assert.equal(result.find(r=>r.id==='loop').score,result.find(r=>r.id==='recent').score);
  assert.ok(listeningTaste(Array.from({length:500},()=>sample('repeat')),now)[0].score<=3);
});
test('no data and malformed durations remain neutral; profile bounded to 64 tracks',()=>{
  assert.deepEqual(listeningTaste([],now),[]);
  assert.deepEqual(listeningTaste([{...sample('bad'),started_at:'bad'}],now),[]);
  assert.equal(listeningTaste(Array.from({length:100},(_,i)=>sample(String(i))),now).length,64);
});
test('promotion preserves tracks and variety, and excludes the current track',()=>{
  const order=Array.from({length:40},(_,i)=>String(i));
  const taste=[...order].reverse().map(id=>({id}));
  const result=orderWithListeningTaste(order,taste,'39',()=>0);
  assert.equal(result.length,40);assert.deepEqual([...result].sort(),[...order].sort());
  assert.equal(result[1],'38');const promoted=new Set(taste.filter(row=>row.id!=='39').slice(0,10).map(row=>row.id));assert.deepEqual(result.filter(id=>!promoted.has(id)),order.filter(id=>!promoted.has(id)));
  assert.deepEqual(orderWithListeningTaste(order,[]),order);
});
test('collection and separate personalization consent are both required',async()=>{
  for(const pref of [undefined,{enabled:false,personalization_enabled:true},{enabled:true,personalization_enabled:false}]){
    const db={prepare(sql){assert.match(sql,/SELECT enabled,personalization_enabled/);return{get:async id=>{assert.equal(id,7);return pref;}};}};
    assert.deepEqual(await loadListeningTaste(db,7),[]);
  }
});
test('taste query is account scoped, bounded and excludes explicit dislikes',async()=>{
  const db={prepare(sql){return{get:async()=>({enabled:true,personalization_enabled:true}),all:async id=>{
    assert.equal(id,7);assert.match(sql,/s.user_id=\?/);assert.match(sql,/LIMIT 5000/);assert.match(sql,/track_dislikes/);return[sample('one',180000)];
  }};}};
  assert.equal((await loadListeningTaste(db,7)).length,1);
});
test('HTTP taste settings ignore supplied user IDs and reject malformed changes',async()=>{
  const calls=[],responses=[];
  const taste={personal:async id=>{calls.push(id);return{enabled:false};},configure:async(id,enabled)=>{calls.push([id,enabled]);return{enabled};}};
  let body={user_id:999,enabled:true};
  const controller=createListeningStatisticsHttp({taste,readJson:async()=>body,sendJson:(_r,status,value)=>responses.push({status,value})});
  const run=method=>controller.handle({method},{},new URL('https://music.test/api/statistics/taste'),{id:7});
  await run('GET');assert.deepEqual(calls,[7]);await run('PUT');assert.deepEqual(calls.at(-1),[7,true]);
  body={enabled:'true'};await run('PUT');assert.equal(responses.at(-1).status,400);
});
