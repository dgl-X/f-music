// Run only inside a disposable network namespace: two routable-class IPs on lo,
// no external interfaces/routes, and a temporary trusted certificate for both IPs.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../src/db.js';
import { loadFederationIdentity } from '../src/federation-identity.js';
import { signFederationRequest } from '../src/federation-signatures.js';
import { encodeRemoteReference } from '../src/federation-catalog.js';
import { federationReplicaPaths } from '../src/federation-import.js';

if(process.env.FM_DISPOSABLE_NETWORK_TEST!=='isolated')throw new Error('Disposable network namespace required');
assert.ok(Object.keys(os.networkInterfaces()).every(name=>name==='lo'),'Only loopback is allowed in the test namespace');
const urls=[process.env.FEDERATION_SOURCE_DATABASE_URL,process.env.FEDERATION_TARGET_DATABASE_URL];
for(const url of urls)if(!url||!/(test|ci)/i.test(new URL(url).pathname))throw new Error('Two separate empty test databases required');
assert.notEqual(urls[0],urls[1]);
const hosts=[process.env.FEDERATION_NETWORK_HOST_A,process.env.FEDERATION_NETWORK_HOST_B];
if(hosts.some(host=>!host))throw new Error('Two isolated network IPs required');
assert.notEqual(hosts[0],hosts[1]);
const tls={key:fs.readFileSync(process.env.FEDERATION_NETWORK_TLS_KEY),cert:fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS)};
const root=fs.mkdtempSync(path.join(os.tmpdir(),'f-music-network-test-'));
const applicationRoots=[process.env.FEDERATION_NETWORK_SOURCE_ROOT,process.env.FEDERATION_NETWORK_TARGET_ROOT]
  .map(value=>path.resolve(value||path.join(import.meta.dirname,'..')));
const nodes=hosts.map((host,index)=>({host,endpoint:`https://${host}:18443`,port:18195+index,
  storage:path.join(root,String(index)),url:urls[index],applicationRoot:applicationRoots[index],
  children:[],proxy:null,logs:'',mediaRequests:[]}));
const password=crypto.randomBytes(24).toString('base64url');
async function waitFor(check,label,timeout=30000){
  const until=Date.now()+timeout;
  while(Date.now()<until){if(await check())return;await delay(150);}
  throw new Error(`Timed out: ${label}`);
}
function startProcess(node,worker=false){
  const child=spawn(process.execPath,['src/server.js',...(worker?['--worker']:[])],{
    cwd:node.applicationRoot,env:{...process.env,DATABASE_URL:node.url,
      MUSIC_HOST:'127.0.0.1',MUSIC_PORT:String(node.port),MUSIC_STORAGE_DIR:node.storage,
      MUSIC_DATA_DIR:path.join(node.storage,'data'),MUSIC_RECOGNITION_ENABLED:'false'},
    stdio:['ignore','pipe','pipe'],
  });
  child.stdout.on('data',chunk=>{node.logs=(node.logs+chunk).slice(-16000);});
  child.stderr.on('data',chunk=>{node.logs=(node.logs+chunk).slice(-16000);});
  node.children.push(child);return child;
}
async function startProxy(node){
  node.proxy=https.createServer(tls,(req,res)=>{
    const requestUrl=new URL(req.url,node.endpoint);
    if(requestUrl.pathname.endsWith('/stream'))node.mediaRequests.push({path:requestUrl.pathname,range:requestUrl.searchParams.get('range')});
    const upstream=http.request({hostname:'127.0.0.1',port:node.port,path:req.url,method:req.method,
      headers:{...req.headers,'x-forwarded-host':new URL(node.endpoint).host,'x-forwarded-proto':'https'}},reply=>{
      res.writeHead(reply.statusCode,reply.headers);
      reply.on('error',()=>res.destroy());
      const silent=node.stallNext===requestUrl.pathname&&reply.statusCode===200;
      if((node.interruptNext===requestUrl.pathname||silent)&&reply.statusCode===200){
        node.interruptNext=null;
        node.stallNext=null;
        reply.once('data',chunk=>{
          res.write(chunk.subarray(0,8192));
          if(silent){reply.pause();return;}
          // Flush a real prefix over TLS, then truncate the declared HTTP body.
          const timer=setTimeout(()=>res.destroy(),100);timer.unref();
          reply.destroy();
        });
      }else reply.pipe(res);
    });
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    res.on('close',()=>upstream.destroy());req.pipe(upstream);
  });
  await new Promise((resolve,reject)=>{node.proxy.once('error',reject);node.proxy.listen(18443,node.host,resolve);});
}
async function stopProxy(node){
  if(!node.proxy)return;
  node.proxy.closeAllConnections();await new Promise(resolve=>node.proxy.close(resolve));node.proxy=null;
}
async function api(node,route,method='GET',body,timeoutMs=20000){
  const response=await fetch(`http://127.0.0.1:${node.port}/api/v1${route}`,{method,
    headers:{Origin:`http://127.0.0.1:${node.port}`,...(node.cookie?{Cookie:node.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(timeoutMs)});
  const bytes=Buffer.from(await response.arrayBuffer());
  let data;try{data=JSON.parse(bytes.toString());}catch{}
  return{status:response.status,data,bytes,cookie:response.headers.get('set-cookie')?.split(';',1)[0]};
}
async function settings(node,policy='all'){
  const reply=await api(node,'/admin/federation','PUT',{enabled:true,initialize:true,export_policy:policy,endpoints:[{url:node.endpoint,scope:'public'}]});
  assert.equal(reply.status,200,'Save federation settings');node.id=reply.data.node_id;
}
async function signed(source,target,route,headers){
  const identity=loadFederationIdentity(source.storage);
  return fetch(target.endpoint+route,{headers:headers||signFederationRequest({method:'GET',targetUri:target.endpoint+route,
    nodeId:identity.node_id,privateKeyPem:identity.private_key_pem}),signal:AbortSignal.timeout(10000)});
}
async function seed(node,title,frequencyOffset=0){
  const id=crypto.randomUUID(),key=`originals/${id}.flac`,file=path.join(node.storage,key);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const encoded=spawnSync('ffmpeg',['-nostdin','-v','error','-threads','1','-f','lavfi','-i',
    `sine=frequency=${node.port+frequencyOffset}:duration=2`,'-c:a','flac','-y',file]);
  assert.equal(encoded.status,0,'Create synthetic audio');
  const bytes=fs.readFileSync(file),sha=crypto.createHash('sha256').update(bytes).digest('hex');
  const owner=await node.db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
  await node.db.prepare(`INSERT INTO tracks(id,owner_id,title,artist,album,filename,mime_type,size_bytes,duration_seconds,storage_key,sha256,source_codec)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,owner.id,title,'Network test','Test album',`${id}.flac`,'audio/flac',bytes.length,2,key,sha,'flac');
  return{id,bytes,sha};
}
const [a,b]=nodes;
try{
  for(const node of nodes){
    node.db=await openDatabase(node.url);
    assert.equal(Number((await node.db.prepare('SELECT count(*) count FROM users').get()).count),0,'Database must be empty');
    startProcess(node);
    await waitFor(async()=>{try{return(await fetch(`http://127.0.0.1:${node.port}/api/v1/health`)).ok;}catch{return false;}},'API startup');
    assert.equal((await api(node,'/setup','POST',{username:'network-test',display_name:'Network test',password,library_name:'Network test'})).status,201);
    const login=await api(node,'/login','POST',{username:'network-test',password});assert.equal(login.status,200);assert.ok(login.cookie);node.cookie=login.cookie;
    await startProxy(node);await settings(node);
  }
  const source=await seed(a,'Source network test'),local=await seed(b,'Local network test');
  const invitation=await api(a,'/admin/federation/invitations','POST',{});assert.equal(invitation.status,201);
  assert.equal((await api(b,'/admin/federation/accept','POST',{code:invitation.data.code})).status,200,'Real HTTPS pairing');
  const reused=await api(b,'/admin/federation/accept','POST',{code:invitation.data.code});
  assert.equal(reused.status,422,'Used invitation must be rejected by the admin API');
  assert.equal(reused.data.code,'invalid_invitation','Invitation must be single-use');
  console.log('HTTPS pairing, signed confirmation and single-use invitation: OK');
  for(const node of nodes)startProcess(node,true);
  await waitFor(async()=>Boolean(await b.db.prepare('SELECT 1 FROM federation_remote_tracks WHERE origin_node_id=? AND object_id=?').get(a.id,source.id)),'Signed catalog sync');
  await waitFor(async()=>Boolean(await a.db.prepare('SELECT 1 FROM federation_remote_tracks WHERE origin_node_id=? AND object_id=?').get(b.id,local.id)),'Reverse catalog sync');
  const ref=encodeURIComponent(encodeRemoteReference(a.id,source.id));
  const streamRoute=`/federation/v1/tracks/${source.id}/stream?quality=original&range=bytes%3D0-1023`;
  const identity=loadFederationIdentity(b.storage);
  const headers=signFederationRequest({method:'GET',targetUri:a.endpoint+streamRoute,nodeId:identity.node_id,privateKeyPem:identity.private_key_pem});
  const stream=await signed(b,a,streamRoute,headers);assert.equal(stream.status,206);assert.deepEqual(Buffer.from(await stream.arrayBuffer()),source.bytes.subarray(0,1024));
  const replay=await signed(b,a,streamRoute,headers);assert.equal(replay.status,401);await replay.arrayBuffer();
  await settings(a,'none');
  const denied=await signed(b,a,streamRoute);assert.equal(denied.status,403);await denied.arrayBuffer();
  await settings(a);
  console.log('Bidirectional signed catalog, exact original Range, replay rejection and export ACL: OK');
  await stopProxy(a);
  assert.equal((await api(b,`/federation/stream?ref=${ref}&quality=original`)).status,502,'Unreachable source');
  assert.equal((await api(b,`/federation/stream?ref=${ref}&quality=original`)).status,502,'Repeated connection failure opens breaker');
  assert.equal((await api(b,`/federation/search?node_id=${a.id}&queue=1`)).data.total,0,'Offline peer excluded from automatic queue');
  assert.equal((await api(b,`/tracks/${local.id}/stream?quality=original`)).status,200,'Local playback while source is offline');
  assert.equal((await api(b,`/federation/like?ref=${ref}`,'PUT')).status,200);
  await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,source.id))?.status==='retry','Offline import retry');
  await startProxy(a);
  assert.equal((await api(b,`/admin/federation/peers/${a.id}/check`,'POST',{})).status,200,'Recover source health');
  await waitFor(async()=>(await api(b,`/federation/search?node_id=${a.id}&queue=1`)).data.total===1,'Recovered source returns to automatic queue');
  assert.equal((await api(b,`/federation/replica?ref=${ref}`,'POST')).status,202);
  await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,source.id))?.status==='imported','Recovered import',60000);
  const imported=(await b.db.prepare('SELECT local_track_id FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,source.id)).local_track_id;
  for(let index=0;index<2;index++)assert.equal((await api(b,`/federation/like?ref=${ref}`,'PUT')).data.local_track_id,imported);
  assert.equal(Number((await b.db.prepare('SELECT count(*) count FROM tracks WHERE sha256=?').get(source.sha)).count),1,'Repeated likes must not duplicate import');
  console.log('Source connection refused, local playback unaffected, retry/recovery and idempotent likes: OK');
  const interrupted=await seed(a,'Interrupted transfer test',131);
  assert.ok(interrupted.bytes.length>16384,'Fixture must exceed the interrupted prefix');
  await waitFor(async()=>Boolean(await b.db.prepare('SELECT 1 FROM federation_remote_tracks WHERE origin_node_id=? AND object_id=?').get(a.id,interrupted.id)),'New source notification and delta');
  const interruptedPath=`/federation/v1/tracks/${interrupted.id}/stream`;
  a.interruptNext=interruptedPath;
  const interruptedRef=encodeURIComponent(encodeRemoteReference(a.id,interrupted.id));
  assert.equal((await api(b,`/federation/like?ref=${interruptedRef}`,'PUT')).status,200);
  await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,interrupted.id))?.status==='retry','Truncated body must retry');
  const partial=federationReplicaPaths(b.storage,a.id,interrupted.id).temporaryPath;
  const prefix=fs.readFileSync(partial);
  assert.ok(prefix.length>0&&prefix.length<interrupted.bytes.length,'Persist a nonempty incomplete prefix');
  assert.deepEqual(prefix,interrupted.bytes.subarray(0,prefix.length));
  assert.equal(Number((await b.db.prepare('SELECT count(*) count FROM tracks WHERE sha256=?').get(interrupted.sha)).count),0,'Do not publish partial audio');
  assert.equal((await api(b,`/tracks/${local.id}/stream?quality=original`)).status,200,'Local playback during interrupted import');
  assert.equal((await api(b,`/federation/replica?ref=${interruptedRef}`,'POST')).status,202);
  await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,interrupted.id))?.status==='imported','Resume interrupted HTTP body',60000);
  assert.ok(a.mediaRequests.some(req=>req.path===interruptedPath&&req.range===`bytes=${prefix.length}-`),'Resume with a signed Range at the saved offset');
  const resumed=await b.db.prepare('SELECT storage_key FROM tracks WHERE sha256=?').get(interrupted.sha);
  assert.deepEqual(fs.readFileSync(path.join(b.storage,resumed.storage_key)),interrupted.bytes,'Resumed original must be byte-exact');
  assert.equal(Number((await b.db.prepare('SELECT count(*) count FROM tracks WHERE sha256=?').get(interrupted.sha)).count),1);
  assert.equal(fs.existsSync(partial),false,'Completed import must consume the temporary file');
  console.log('Mid-body TLS disconnect: partial stays unpublished, signed Range resumes exact original without duplicates: OK');
  if(process.env.FEDERATION_NETWORK_STALL_CHECK==='1'){
    const silent=await seed(a,'Silent transfer test',259);
    await waitFor(async()=>Boolean(await b.db.prepare('SELECT 1 FROM federation_remote_tracks WHERE origin_node_id=? AND object_id=?').get(a.id,silent.id)),'Silent source catalog sync');
    const silentPath=`/federation/v1/tracks/${silent.id}/stream`;
    const silentRef=encodeURIComponent(encodeRemoteReference(a.id,silent.id));
    a.stallNext=silentPath;
    await assert.rejects(api(b,`/federation/stream?ref=${silentRef}&quality=original`,'GET',undefined,45000),error=>error.name!=='TimeoutError','Server must close the silent proxy body before the client deadline');
    await waitFor(async()=>Number((await b.db.prepare('SELECT stream_failures FROM federation_peers WHERE node_id=?').get(a.id)).stream_failures)>=1,'Silent proxy must record a peer failure');
    a.stallNext=silentPath;
    assert.equal((await api(b,`/federation/like?ref=${silentRef}`,'PUT')).status,200);
    await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,silent.id))?.status==='retry','Silent import must release its worker',45000);
    const partialFile=federationReplicaPaths(b.storage,a.id,silent.id).temporaryPath;
    const saved=fs.readFileSync(partialFile);
    assert.ok(saved.length>0&&saved.length<silent.bytes.length);
    assert.equal(Number((await b.db.prepare('SELECT count(*) count FROM tracks WHERE sha256=?').get(silent.sha)).count),0);
    assert.equal((await api(b,`/federation/replica?ref=${silentRef}`,'POST')).status,202);
    await waitFor(async()=>(await b.db.prepare('SELECT status FROM federation_remote_replicas WHERE origin_node_id=? AND object_id=?').get(a.id,silent.id))?.status==='imported','Silent import resumes after timeout',60000);
    assert.ok(a.mediaRequests.some(req=>req.path===silentPath&&req.range===`bytes=${saved.length}-`));
    const complete=await b.db.prepare('SELECT storage_key FROM tracks WHERE sha256=?').get(silent.sha);
    assert.deepEqual(fs.readFileSync(path.join(b.storage,complete.storage_key)),silent.bytes);
    console.log('Silent TLS body: proxy times out and records failure; importer retries and resumes exact original: OK');
  }
  assert.equal((await api(a,`/admin/federation/peers/${b.id}`,'DELETE')).status,200);
  const revoked=await signed(b,a,streamRoute);assert.equal(revoked.status,403);await revoked.arrayBuffer();
  assert.equal((await api(b,`/admin/federation/peers/${a.id}`,'DELETE')).status,200);
  await stopProxy(a);
  const localCopy=await api(b,`/tracks/${imported}/stream?quality=original`);assert.equal(localCopy.status,200);assert.deepEqual(localCopy.bytes,source.bytes);
  assert.equal(Number((await b.db.prepare('SELECT count(*) count FROM track_likes WHERE track_id=?').get(imported)).count),1);
  console.log('Revocation blocks source access; independent local original and like survive: OK');
  const versions=nodes.map(node=>JSON.parse(fs.readFileSync(path.join(node.applicationRoot,'package.json'))).version);
  console.log(JSON.stringify({ok:true,transport:'real HTTPS',versions,apiProcesses:2,workerProcesses:2,externalNetwork:false}));
}finally{
  for(const node of nodes){
    for(const child of node.children){
      if(child.exitCode!==null)continue;
      const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');
      const stopped=await Promise.race([exited.then(()=>true),delay(3000).then(()=>false)]);
      if(!stopped){child.kill('SIGKILL');await exited;}
    }
    await stopProxy(node);await node.db?.close();
  }
  fs.rmSync(root,{recursive:true,force:true});
}
