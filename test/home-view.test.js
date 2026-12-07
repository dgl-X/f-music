import test from 'node:test';
import assert from 'node:assert/strict';
import { homeView, homeViewKey } from '../public/home-view.js';
import { parseWebRoute, webRouteForState } from '../public/web-router.js';

test('home preference applies at the root while direct album links keep their target',()=>{
  assert.equal(parseWebRoute('/','','wave').view,'wave');
  assert.equal(parseWebRoute('/','','tracks').view,'tracks');
  assert.equal(parseWebRoute('/liked','','wave').view,'liked');
  assert.equal(parseWebRoute('/albums/42','','wave').albumId,42);
  assert.equal(parseWebRoute('/albums/42','','wave').view,'collection');
  assert.equal(webRouteForState({view:'wave'}),'/wave');
});
test('home preference validates persisted values and uses distinct account keys',()=>{
  assert.equal(homeView('broken'),'overview');assert.equal(homeView(null),'overview');
  assert.equal(homeView('wave'),'wave');assert.notEqual(homeViewKey(1),homeViewKey(2));
  assert.equal(parseWebRoute('/overview').view,'overview');
  assert.equal(webRouteForState({view:'overview'}),'/overview');
});
