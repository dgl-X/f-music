import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const poll = source.slice(source.indexOf('async function waitForOpenVkUpload('),source.indexOf('\nfunction renderFederationTracks'));

test('import polling stops before issuing a request after the account changes',async () => {
  let current = true, requests = 0;
  const context = vm.createContext({
    setTimeout:callback => { current = false; callback(); },
    api:async () => { requests++; return { status:'ready',track_id:'foreign' }; },
  });
  vm.runInContext(poll,context);
  assert.equal(await context.waitForOpenVkUpload('upload',() => current),null);
  assert.equal(requests,0);
});

test('late upload response from an old account is discarded',async () => {
  let current = true;
  const context = vm.createContext({
    setTimeout:callback => callback(),
    api:async () => { current=false; return { status:'ready',track_id:'old' }; },
  });
  vm.runInContext(poll,context);
  assert.equal(await context.waitForOpenVkUpload('upload',() => current),null);
});

test('completed upload returns its track for an unchanged account',async () => {
  const context = vm.createContext({
    setTimeout:callback => callback(),
    api:async () => ({ status:'ready',track_id:'saved' }),
  });
  vm.runInContext(poll,context);
  assert.equal(await context.waitForOpenVkUpload('upload'), 'saved');
});
