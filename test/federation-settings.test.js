import assert from 'node:assert/strict';
import test from 'node:test';
import {connectedFederationPeers,loadFederationInvitations} from '../public/federation-settings.js';

test('connected nodes exclude revoked trust regardless of status timestamp combination',()=>{
  const active={node_id:'active',status:'compatible',revoked_at:null};
  const limited={node_id:'limited',status:'limited'};
  const revoked=[{node_id:'old',status:'revoked'},{node_id:'old2',status:'compatible',revoked_at:'2026-01-01'}];
  assert.deepEqual(connectedFederationPeers([active,...revoked,limited]),[active,limited]);
  assert.deepEqual(connectedFederationPeers(revoked),[]);assert.deepEqual(connectedFederationPeers(null),[]);
});
function fixture(){
  const album={innerHTML:'albums'},collection={innerHTML:'collections'},invitation={innerHTML:'Загрузка…',querySelectorAll:()=>[]};
  const form={querySelector(selector){return selector==='[data-federation-invitations]'?invitation:selector==='.federation-collection-list'?collection:album;}};
  return{album,collection,invitation,form};
}
const escapeHtml=value=>String(value).replaceAll('<','&lt;').replaceAll('>','&gt;');
test('empty invitations replace loading only inside invitations panel',async()=>{
  const f=fixture();await loadFederationInvitations(f.form,{api:async()=>({items:[]}),escapeHtml});
  assert.equal(f.invitation.innerHTML,'Приглашений пока нет.');assert.equal(f.album.innerHTML,'albums');assert.equal(f.collection.innerHTML,'collections');
});
test('invitation failures are shown in the correct panel instead of leaving loading forever',async()=>{
  const f=fixture();await loadFederationInvitations(f.form,{api:async()=>{throw Error('Сервер недоступен');},escapeHtml});
  assert.equal(f.invitation.textContent,'Сервер недоступен');assert.equal(f.album.innerHTML,'albums');
});
test('invitation status and endpoint render safely',async()=>{
  const f=fixture();await loadFederationInvitations(f.form,{api:async()=>({items:[{id:'one',status:'revoked',endpoint:'<script>example</script>',expires_at:'2026-12-01'}]}),escapeHtml});
  assert.ok(f.invitation.innerHTML.includes('Отозвано'));assert.ok(f.invitation.innerHTML.includes('&lt;script&gt;'));assert.equal(f.invitation.innerHTML.includes('revoke-invitation'),false);
});
