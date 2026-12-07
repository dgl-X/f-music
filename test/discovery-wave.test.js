import assert from 'node:assert/strict';
import test from 'node:test';
import { createDiscoveryWave } from '../src/discovery-wave.js';

function database({ enabled = true, seed = 'Seed', imported = false, states = new Map(), dislikes = new Map() } = {}) {
  return { prepare(sql) {
    if (sql.startsWith('SELECT recording_key,source_id FROM discovery_dislikes')) return { all:async userId => [...(dislikes.get(userId)?.values() || [])] };
    if (sql.startsWith('INSERT INTO discovery_dislikes')) return { run:async (userId,key,id) => { if (!dislikes.has(userId)) dislikes.set(userId,new Map()); dislikes.get(userId).set(key,{recording_key:key,source_id:id}); } };
    if (sql.startsWith('DELETE FROM discovery_dislikes')) return { run:async (userId,key) => dislikes.get(userId)?.delete(key) };
    if (sql.startsWith('SELECT batch_number,seen_json FROM discovery_state')) return { get:async userId => states.get(userId) };
    if (sql.startsWith('INSERT INTO discovery_state')) return { run:async (userId,batch,seen) => states.set(userId,{batch_number:batch,seen_json:JSON.parse(seen)}) };
    if (sql.includes('app_settings')) return { get:async () => ({ value:String(enabled) }) };
    if (sql.includes('track_likes l JOIN')) return { all:async () => [{ artist:seed,title:'Known' }] };
    if (sql.includes('FROM track_sources')) return { get:async () => imported ? { found:1 } : null };
    throw new Error('Unexpected query');
  }};
}

const deezer = async url => {
  assert.equal(url.origin,'https://api.deezer.com');
  const data = {
    '/search/artist':[{ id:2,name:'Seed' }],
    '/artist/2/related':[{ id:3,name:'Neighbor' }],
    '/artist/3/top':[{ id:4,title:'Track (Remix)',duration:200 }],
  }[url.pathname];
  assert.ok(data);
  return Response.json({ data });
};

const match = { source_id:'321', title:'Track (Remix)', artist:'Guest feat. Neighbor', duration_seconds:200 };
const hitmos = { search:async () => ({ items:[
  { ...match, source_id:'1', duration_seconds:37 },
  { ...match, source_id:'2', title:'Track (Live)' },
  match,
] }) };

test('external wave returns only verified Hitmos tracks and rejects fragments and other versions', async () => {
  const service = createDiscoveryWave({ probe:async () => true, db:database(), hitmos, request:deezer });
  const items = await service.batch(3,[], '/api/v1');
  assert.equal(items[0].stream_url,'/api/v1/hitmos/stream?source_id=321');
  assert.equal(items[0].artist,match.artist);
  assert.equal(items.length,1);
  assert.equal(items[0].discovery_external,true);
});

test('a previously played external result or an imported recording is skipped', async () => {
  for (const [imported,excluded] of [[true,[]],[false,['hitmos:321']]]) {
    const service = createDiscoveryWave({ probe:async () => true, db:database({ imported }), hitmos, request:deezer });
    assert.equal((await service.batch(3,excluded,'/api/v1')).length,0);
  }
});

test('disabled Hitmos bypasses providers and provider failure returns an empty batch', async () => {
  let requests = 0;
  const request = async () => { requests++; throw new Error('Unavailable'); };
  assert.equal((await createDiscoveryWave({ probe:async () => true, db:database({ enabled:false }), hitmos, request })
    .batch(3,[], '/api/v1')).length,0);
  assert.equal(requests,0);
  assert.equal((await createDiscoveryWave({ probe:async () => true, db:database(), hitmos, request })
    .batch(3,[], '/api/v1')).length,0);
  assert.equal(requests,1);
});

test('next batch advances past the initial search window without replaying excluded external tracks', async () => {
  const related = Array.from({length:5},(_,index) => ({ id:10+index,name:'Neighbor' }));
  const request = async url => {
    if (url.pathname.endsWith('/related')) return Response.json({ data:related });
    const artist = /^\/artist\/(\d+)\/top$/.exec(url.pathname);
    if (artist) return Response.json({ data:Array.from({length:12},(_,index) => ({
      id:Number(artist[1])*100+index, title:`Song ${Number(artist[1])*100+index}`, duration:200,
    })) });
    return deezer(url);
  };
  const service = createDiscoveryWave({ probe:async () => true, db:database(), request, hitmos:{ search:async query => {
    const id = query.match(/Song (\d+)$/)?.[1];
    const items = ['1000','1001','1010'].includes(id) ? [{ ...match, source_id:id,title:`Song ${id}` }] : [];
    return { items };
  }} });
  const initial = (await service.batch(3,[], '/api/v1')).filter(item => item.discovery_external);
  assert.deepEqual(initial.map(item => item.id),['hitmos:1000','hitmos:1001']);
  const next = (await service.batch(3,initial.map(item => item.id), '/api/v1',1)).filter(item => item.discovery_external);
  assert.deepEqual(next.map(item => item.id),['hitmos:1010']);
});

test('unreachable audio is excluded even when catalog metadata matches', async () => {
  const service = createDiscoveryWave({ db:database(),hitmos,request:deezer,probe:async () => false });
  assert.deepEqual(await service.batch(3,[], '/api/v1'),[]);
});


test('external discoveries remember offered recordings across clients and service restarts', async () => {
  const states = new Map();
  let sourceId = '321';
  const changingHitmos = { search:async () => ({items:[{...match,source_id:sourceId}]}) };
  const options = { db:database({states}), hitmos:changingHitmos, request:deezer, probe:async () => true };
  assert.equal((await createDiscoveryWave(options).batch(3,[], '/api/v1',0)).length,1);
  sourceId = '777';
  // New service, different source ID and empty device history must still exclude the recording.
  assert.equal((await createDiscoveryWave(options).batch(3,[], '/api/v1',0)).length,0);
  assert.equal((await createDiscoveryWave(options).batch(4,[], '/api/v1',0)).length,1);
  assert.ok(states.get(3).batch_number >= 2);
});


test('dislike is permanent across cursor history reset, user-scoped, and reversible',async()=>{
  const dislikes=new Map();const db=database({dislikes});
  const service=createDiscoveryWave({db,hitmos,request:deezer,probe:async()=>true});
  const body={source_id:'321',artist:'Neighbor',title:'Track (Remix)'};
  assert.equal(await service.dislike(3,body),true);
  assert.equal((await service.batch(3,[],'/api/v1')).length,0);
  assert.equal((await service.batch(4,[],'/api/v1')).length,1);
  assert.equal(await service.dislike(3,body,false),true);
  assert.equal((await service.batch(3,[],'/api/v1')).length,1);
  assert.equal(await service.dislike(3,{...body,source_id:'bad'}),false);
});
