import { formatTrackTitle } from '../public/track-title.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { coverTone } from '../public/library-presentation.js';
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const load = source.slice(source.indexOf('async function loadOverview()'), source.indexOf('\nasync function loadRecommendations()'));
function fixture(api) {
  const button = {};
  const root = { innerHTML: '', querySelectorAll: () => [], querySelector: () => button };
  const context = vm.createContext({document: { querySelector: () => root }, activeView:'overview',
    sessionUser:{id:1}, playerRestored:true, formatTrackTitle,coverTone, escapeHtml:String, icon:name=>`<i>${name}</i>`,
    startWavePlayback:()=>{},renderWaveStatus:()=>{}, api});
  vm.runInContext(load,context);
  return {context,root,button};
}
test('home shows history and library while wave action does not start on entry',async()=>{
  const paths=[];
  const f=fixture(async path=>{paths.push(path);return {items:[{id:path,title:'Track',artist:'Artist'}]};});
  await f.context.loadOverview();
  assert.equal(paths.length,2);
  assert.match(f.root.innerHTML,/Недавно слушали/);
  assert.match(f.root.innerHTML,/Из библиотеки/);
  assert.match(f.root.innerHTML,/<h1>Моя волна<\/h1>/);
  assert.equal(f.button.onclick,f.context.startWavePlayback);
});
test('history failure leaves the library usable and shows retry',async()=>{
  const f=fixture(async path=>{if(path.includes('history'))throw Error('offline');return {items:[{id:'one',title:'Available',artist:'Artist'}]};});
  await f.context.loadOverview();
  assert.match(f.root.innerHTML,/Available/);assert.match(f.root.innerHTML,/home-retry/);
});
test('late home response cannot replace a different view',async()=>{
  let done; const gate=new Promise(resolve=>done=resolve);
  const f=fixture(async()=>{await gate;return {items:[]};});
  const task=f.context.loadOverview();f.context.activeView='albums';f.root.innerHTML='Albums';done();await task;
  assert.equal(f.root.innerHTML,'Albums');
});

test('discovery state can update the home CTA without the standalone wave layout',()=>{
  const button={closest:selector=>selector==='.signal-home'?{}:null,setAttribute(){}};
  const context=vm.createContext({document:{querySelector:selector=>selector==='#discovery-start'?button:{paused:true}},
    discoveryMode:null,queue:[],currentIndex:-1,icon:name=>`<i>${name}</i>`});
  const status=source.slice(source.indexOf('function renderDiscoveryStatus()'),source.indexOf('\nasync function loadDiscoveryView()'));
  vm.runInContext(status+'\nrenderDiscoveryStatus();',context);
  assert.match(button.innerHTML,/Слушать/);
});
