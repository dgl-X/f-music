import test from 'node:test';
import assert from 'node:assert/strict';
import { WaveClient } from '../public/wave-client.js';

const session = (revision = 0) => ({id:'session',revision,current:{id:'a'},next:[{id:'b'}]});
test('Wave retries a lost move with the identical operation and revision', async () => {
  const requests=[];let fail=true;
  const client=new WaveClient(async (path,options)=>{
    requests.push(JSON.parse(options.body));
    if(fail){fail=false;throw new Error('connection lost');}
    return {session:session(1)};
  },()=> 'operation');
  client.session=session();
  await assert.rejects(client.move('next'),/connection lost/);
  await client.move('next');
  assert.deepEqual(requests[0],requests[1]);assert.equal(client.session.revision,1);
});
test('Wave serializes double next and ignores the response after account reset', async () => {
  let deliver,calls=0;
  const client=new WaveClient(()=>{calls++;return new Promise(resolve=>{deliver=resolve;});},()=> 'operation');
  client.session=session();
  const first=client.move('next');assert.equal(client.move('next'),first);assert.equal(calls,1);
  client.reset();deliver({session:session(1)});
  assert.equal(await first,null);assert.equal(client.session,null);
});
test('Wave accepts authoritative conflict state without issuing a second advance', async () => {
  let calls=0;
  const client=new WaveClient(async()=>{calls++;throw Object.assign(new Error('stale'),{status:409,session:session(5)});});
  client.session=session(2);await client.move('next');
  assert.equal(client.session.revision,5);assert.equal(client.pending,null);assert.equal(calls,1);
});
test('Wave never lets an older restored snapshot overwrite a later revision', async () => {
  const client=new WaveClient(async()=>({session:session(1)}));client.session=session(3);
  assert.equal((await client.restore('session')).revision,3);
});
test('Wave retries creation with the same idempotency key after a network error', async () => {
  const bodies=[];let fails=true;
  const client=new WaveClient(async(_path,options)=>{bodies.push(options.body);if(fails){fails=false;throw new Error('lost');}return {session:session()};},()=> 'stable');
  await assert.rejects(client.start('liked'));await client.start('liked');
  assert.equal(bodies[0],bodies[1]);assert.equal(client.session.id,'session');
});
test('Wave start cannot reuse an in-flight move response', async () => {
  let deliver;
  const client = new WaveClient(() => new Promise(resolve => { deliver = resolve; }), () => 'operation');
  client.session = session();
  const move = client.move('next');
  await assert.rejects(client.start('all'), /Дождись/);
  deliver({ session: session(1) });
  await move;
  assert.equal(client.session.revision, 1);
});
