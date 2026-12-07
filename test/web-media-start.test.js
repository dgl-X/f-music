import { formatTrackTitle } from '../public/track-title.js';
import { webConnectPlaybackStatus, waitForPlayback } from '../public/connect-playback.js';
import { WaveClient } from '../public/wave-client.js';
import { HOME_VIEWS, homeView, homeViewKey } from '../public/home-view.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { ShuffleNavigator, nextPlayableIndex } from '../public/shuffle-navigator.js';
import { AudioMemoryCache, audioRecoveryDecision } from '../public/audio-cache.js';
import { MediaStallGuard } from '../public/media-stall-guard.js';
import { remotePlaybackActive } from '../public/connect-client.js';
import { connectStatusLabel } from '../public/connect-status.js';
import { PlaybackRequestGate, mediaPlaybackLabel } from '../public/media-playback-client.js';
import { settingsPortalMode, settingsPortalView } from '../public/settings-portal.js';

// Exercise the real app orchestration with a minimal audio element, without
// bootstrapping authentication or claiming a full browser/device field test.
function fixture({portal=false,autoReady=false}={}){
  const nodes=new Map(),plays=[],assigned=[],storage=new Map();
  const player={paused:true,duration:200,currentTime:0,readyState:0,listeners:[],
    pause(){this.paused=true;},load(){this.readyState=autoReady?3:0;},
    play(){plays.push(this.src);this.paused=false;return Promise.resolve();},
    removeAttribute(){this._src='';},getAttribute(){return this._src||null;},
    addEventListener(name,callback){this.listeners.push({name,callback});},
    get src(){return this._src||'';},set src(value){this._src=value;assigned.push(value);},
  };
  const node=id=>{
    if(id==='#player')return player;
    if(!nodes.has(id))nodes.set(id,{style:{},classList:{add(){},remove(){},toggle(){}},textContent:'',value:'',removeAttribute(){},setAttribute(){}});
    return nodes.get(id);
  };
  const code=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('const api =', 'let api =');
  const context=vm.createContext({document:{documentElement:{dataset:{}},body:{classList:{add(){}}},querySelector:node,querySelectorAll:()=>[],addEventListener(){}},matchMedia:()=>({matches:false,addEventListener(){}}),location:{search:portal?'?android_settings=1':''},settingsPortalMode,settingsPortalView,window:{addEventListener(){}},navigator:{},localStorage:{getItem(key){return storage.get(key)||null;},setItem(key,value){storage.set(key,value);},removeItem(key){storage.delete(key);}},URL,AbortController,setTimeout:(fn,ms)=>{const timer=setTimeout(fn,ms);if(ms===35000)timer.unref();return timer;},clearTimeout,setInterval,clearInterval,console,
    formatTrackTitle,webConnectPlaybackStatus,waitForPlayback,WaveClient,HOME_VIEWS,homeView,homeViewKey,ShuffleNavigator,nextPlayableIndex,AudioMemoryCache,audioRecoveryDecision,MediaStallGuard,PlaybackRequestGate,remotePlaybackActive,connectStatusLabel,mediaPlaybackLabel,
    fetch:async()=>({ok:true,status:200,json:async()=>({})}),
  });
  vm.runInContext(code.slice(0,code.lastIndexOf('\nstart().catch'))+`
    const originalScheduleStateSave=scheduleStateSave;
    cancelAudioPrefetch=()=>{};scheduleAudioPrefetch=()=>{};scheduleStateSave=()=>{};
    applyWebGain=()=>{};renderQueue=()=>{};updatePlayingState=()=>{};updateMediaSession=()=>{};renderConnectRemoteState=()=>{};
    globalThis.harness={
      configure(tracks,resolve,rejectCodec=()=>false){queue=tracks;mediaPlaybackClient={resolve,rejectCodec};},
      play:playTrack,toggle:toggleLocalPlayback,
      connect(apiImpl,state={active_device_id:'remote',playback_epoch:2}){sessionUser={id:1};api=apiImpl;connectClient={enabled:true,deviceId:'web',updateState:async()=>{},command:async()=>{}};connectState=state;},
      command:handleConnectCommand,snapshot:connectPlaybackState,
      waveState(){return{mode:waveMode,session:waveClient.session,preparing:connectPreparing};},
      remoteState:applyConnectState,

      async applyWave(session,position=0){sessionUser={id:1};waveClient.session=session;return applyWaveSession(session,false,position);},
      async failedWaveRestore(){sessionUser={id:1};localStorage.setItem(waveStorageKey(),JSON.stringify({id:'saved',track_id:'first',position:80}));waveClient.restore=async()=>{throw new Error('offline');};return {restored:await restoreWavePlayer(),waveMode};},
      async settingsIsolation(){await setupConnect();setupListeningTracker();await restorePlayer();return{connectClient,listeningTracker,playerRestored};},
      settingsSave(){originalScheduleStateSave();return stateSaveTimer;},
      settingsSectionBlocked(section){syncBrowserRoute=()=>{};openSettingsSection(section);return settingsSection;},
      sourceError(){return tryCompatibleSource(queue[currentIndex],document.querySelector('#player'));},
      stall:checkWebMediaStall,
      remote(){connectClient={enabled:true,deviceId:'web'};applyConnectState({active_device_id:'remote',playing:true,track_id:''});},
      state(){return{queue,currentIndex,preparing:webMediaPreparing};}
    };
  `,context);
  return{...context.harness,player,plays,assigned,nodes,storage};
}
test('real WEB orchestration in Android settings never creates a Connect client or listening collector',async()=>{
  const h=fixture({portal:true}),result=await h.settingsIsolation();
  assert.equal(result.connectClient,null);assert.equal(result.listeningTracker,null);assert.equal(result.playerRestored,false);assert.equal(h.plays.length,0);
  assert.equal(h.settingsSave(),undefined);
  for(const section of ['duplicates','federation','recognition-queue'])assert.equal(h.settingsSectionBlocked(section),'');
});
const tracks=[{id:'first',title:'First'},{id:'second',title:'Second'}];
const ready=track=>({variant:'original',cache_key:track.id+':original',stream_url:'/api/v1/tracks/'+track.id+'/stream?quality=original&variant=original'});

test('real WEB orchestration leaves a silent remote source and starts the next local track',async()=>{
  const h=fixture();
  h.configure([{id:'remote:stuck',remote:true,title:'Remote'},tracks[1]],async track=>ready(track));
  await h.play(0);
  for(let now=0;now<=45000;now+=1000)h.stall(now);
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(h.state().currentIndex,1);
  assert.equal(h.player.paused,false);
  assert.match(h.player.src,/second\/stream/);
});

test('real WEB orchestration never skips paused remote audio or local audio on a waiting timer',async()=>{
  for(const remote of [true,false]){
    const h=fixture();h.configure([{...tracks[0],remote},tracks[1]],async track=>ready(track));await h.play(0);
    if(remote)h.player.pause();
    for(let now=0;now<=90000;now+=1000)h.stall(now);
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(h.state().currentIndex,0);
  }
});

test('Connect handoff cancels a pending automatic skip after a remote stall',async()=>{
  const h=fixture();h.configure([{id:'remote:stuck',remote:true},tracks[1]],async track=>ready(track));
  await h.play(0);
  for(let now=0;now<=45000;now+=1000)h.stall(now);
  h.remote();
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(h.state().currentIndex,0);
  assert.equal(h.plays.length,1);
});

test('late preparation never starts the previous song or rebuilds the queue',async()=>{
  const h=fixture(),completions=new Map();
  h.configure(tracks,track=>new Promise(resolve=>completions.set(track.id,resolve)));
  const first=h.play(0),second=h.play(1);
  completions.get('second')(ready(tracks[1]));assert.equal(await second,true);
  completions.get('first')(ready(tracks[0]));assert.equal(await first,false);
  assert.equal(h.plays.length,1);assert.match(h.plays[0],/second\/stream/);
  assert.equal(h.state().queue,tracks);assert.equal(h.state().currentIndex,1);
});
test('pause during preparation prevents delayed autoplay',async()=>{
  const h=fixture();let complete;
  h.configure(tracks,()=>new Promise(resolve=>{complete=resolve;}));
  const pending=h.play(0);h.toggle();complete(ready(tracks[0]));
  assert.equal(await pending,false);assert.equal(h.plays.length,0);assert.equal(h.player.src,'');
  assert.equal(h.state().preparing,false);
});
test('Play during paused restoration changes intent without preparing the song twice',async()=>{
  const h=fixture();let complete,calls=0;
  h.configure(tracks,()=>{calls++;return new Promise(resolve=>{complete=resolve;});});
  const pending=h.play(0,false,false,{restore:true,position:30});h.toggle();complete(ready(tracks[0]));
  assert.equal(await pending,true);assert.equal(calls,1);assert.equal(h.plays.length,1);
  h.player.listeners.find(listener=>listener.name==='loadedmetadata').callback();
  assert.equal(h.player.currentTime,30);
});
test('a remote Connect owner cancels an outstanding local preparation',async()=>{
  const h=fixture();let complete;
  h.configure(tracks,()=>new Promise(resolve=>{complete=resolve;}));
  const pending=h.play(0);h.remote();complete(ready(tracks[0]));
  assert.equal(await pending,false);assert.equal(h.plays.length,0);assert.equal(h.player.src,'');
});
test('failed preparation stays visible and never assigns a raw source',async()=>{
  const h=fixture();h.configure(tracks,async()=>{throw new Error('Не удалось подготовить файл');});
  assert.equal(await h.play(0),false);
  assert.equal(h.assigned.length,0);assert.equal(h.plays.length,0);
  assert.match(h.nodes.get('#media-status').textContent,/Не удалось/);
});

test('a browser decoder failure switches only that song to compatible AAC without rebuilding its queue',async()=>{
  const h=fixture();let calls=0,rejected=0;
  h.configure(tracks,async track=>++calls===1?{...ready(track),codec:'flac'}:{variant:'aac_192',codec:'aac',cache_key:track.id+':aac_192',stream_url:'/api/v1/tracks/'+track.id+'/stream?quality=aac_192&variant=aac_192'},()=>{rejected++;return true;});
  await h.play(0);h.player.error={code:4};assert.equal(h.sourceError(),true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.plays.length,2);assert.match(h.plays[1],/quality=aac_192/);
  assert.equal(h.state().queue,tracks);assert.equal(rejected,1);
  assert.equal(h.sourceError(),false);
});

test('Wave never saves the previous audio position against a new track',async()=>{
  const h=fixture();h.configure(tracks,async track=>ready(track));h.player.currentTime=99;
  await h.applyWave({id:'wave',current:tracks[1],next:[]},0);
  assert.equal(JSON.parse(h.storage.get('music-wave:1')).position,0);
  assert.equal(JSON.parse(h.storage.get('music-wave:1')).track_id,'second');
});
test('A failed Wave restore leaves normal playback available',async()=>{
  const h=fixture(),result=await h.failedWaveRestore();
  assert.equal(result.restored,false);assert.equal(result.waveMode,false);
});

const waveId='11111111-1111-4111-8111-111111111111';
test('WEB accepts the same Wave cursor paused, preserves position and waits for activation',async()=>{
  const h=fixture({autoReady:true}),calls=[];
  h.configure(tracks,async track=>ready(track));
  h.connect(async path=>{calls.push(path);return{session:{id:waveId,revision:5,current:tracks[0],next:[tracks[1]]}};});
  const result=await h.command({action:'transfer',payload:{wave_session_id:waveId,track_id:'first',queue:['first','second'],position_seconds:51,playing:true,transfer_prepare:true}});
  assert.equal(result.success,true);assert.equal(h.player.paused,true);assert.equal(h.player.currentTime,51);
  assert.equal(result.result.state.wave_session_id,waveId);
  assert.equal(h.waveState().session.revision,5);assert.equal(calls.filter(path=>path.includes('/wave/sessions/')).length,1);assert.match(calls[0],/wave\/sessions/);
  await h.command({action:'activate',payload:{playing:true,position_seconds:53}});
  assert.equal(h.player.paused,false);assert.equal(h.player.currentTime,53);
});
test('WEB refuses a changed Wave cursor before replacing the current queue',async()=>{
  const h=fixture({autoReady:true});h.configure(tracks,async track=>ready(track));
  h.connect(async()=>({session:{id:waveId,current:tracks[1],next:[]}}));
  await assert.rejects(h.command({action:'transfer',payload:{wave_session_id:waveId,track_id:'first',queue:['first']}}),/переключилась/);
  assert.equal(h.plays.length,0);assert.equal(h.state().queue.length,2);assert.equal(h.waveState().mode,false);
});
test('WEB source detaches its Wave cursor after Connect selects another renderer',async()=>{
  const h=fixture({autoReady:true});h.configure(tracks,async track=>ready(track));
  await h.applyWave({id:waveId,revision:1,current:tracks[0],next:[tracks[1]]},24);
  h.connect(async()=>({}),{active_device_id:'web',playback_epoch:1});
  h.player.paused=false;
  h.remoteState({active_device_id:'other',wave_session_id:waveId,track_id:'first',playing:true});
  assert.equal(h.player.paused,true);assert.equal(h.waveState().mode,false);assert.equal(h.waveState().session,null);
});
