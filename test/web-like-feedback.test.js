import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('async function toggleListedLike('),source.indexOf('\nfunction renderTracks('));
function fixture(api){
  const notices=[],attrs={};const track={id:'one',remote_ref:'ref',title:'Song',liked:false};
  const button={disabled:false,isConnected:true,setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k],classList:{toggle(){}}};
  const context=vm.createContext({api,sessionUser:{id:1},queue:[track],currentIndex:-1,activeView:'search',showToast:message=>notices.push(message),updatePlayerLike(){}});
  vm.runInContext(code,context);return{context,track,button,attrs,notices};
}
test('remote like and unlike preserve the same source item and update accessible state',async()=>{
  const methods=[];const f=fixture(async(url,options)=>{assert.match(url,/federation\/like/);methods.push(options.method);});
  await f.context.toggleListedLike(f.track,f.button,true);assert.equal(f.track.liked,true);assert.equal(f.attrs['aria-pressed'],'true');
  await f.context.toggleListedLike(f.track,f.button,true);assert.equal(f.track.liked,false);assert.deepEqual(methods,['PUT','DELETE']);
});
test('failed like leaves the original state and releases pending controls',async()=>{
  const f=fixture(async()=>{throw Error('offline');});await f.context.toggleListedLike(f.track,f.button);
  assert.equal(f.track.liked,false);assert.equal(f.button.disabled,false);assert.deepEqual(f.notices,['offline']);assert.equal(f.attrs['aria-busy'],undefined);
});
test('duplicate taps do not submit twice and old-account responses do not mutate a track',async()=>{
  let done,count=0;const f=fixture(()=>{count++;return new Promise(resolve=>done=resolve);});
  const pending=f.context.toggleListedLike(f.track,f.button);await f.context.toggleListedLike(f.track,f.button);assert.equal(count,1);
  f.context.sessionUser={id:2};done();await pending;assert.equal(f.track.liked,false);assert.equal(f.button.disabled,false);
});
