import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverConnectHandoff } from '../src/connect-handoff-recovery.js';

function fixture({ owner='target', pending=false, command={id:42}, playing=false }={}) {
  const writes=[],reads=[];
  let pendingCommand=command;
  const tx={prepare(sql){return {
    async get(...params) {
      reads.push({sql,params});
      if(sql.startsWith('SELECT * FROM connect_state'))return {active_device_id:owner,playback_epoch:7,position_seconds:45.2,playing};
      if(sql.includes("action='transfer'"))return pending?{id:43}:null;
      return pendingCommand;
    },
    async run(...params){writes.push({sql,params});if(sql.includes("status='failed'"))pendingCommand=null;return {changes:1};},
  };}};
  return {db:{prepare:sql=>tx.prepare(sql),transaction:fn=>fn(tx)},writes,reads};
}

test('lost source stop confirmation releases target paused, never automatically playing', async()=>{
  const f=fixture();assert.equal(await recoverConnectHandoff(f.db,1,'target',30),true);
  assert.equal(f.writes.length,2);
  assert.match(f.writes[0].sql,/status='failed'/);
  assert.deepEqual(f.writes[0].params.slice(1),[42,1]);
  assert.match(f.writes[1].sql,/'activate'/);
  assert.deepEqual(JSON.parse(f.writes[1].params[3]),{playback_epoch:7,playing:false,position_seconds:45.2,handoff_recovery:'source_stop_unconfirmed'});
  const query=f.reads.at(-1);
  assert.deepEqual(query.params,[1,'target','7']);
  assert.match(query.sql,/INTERVAL '5 seconds'/);assert.match(query.sql,/FOR UPDATE/);
});

for(const [name,options] of [['another owner',{owner:'other'}],['replacement transfer',{pending:true}],['already resumed playback',{playing:true}],['no overdue stop command',{command:null}]]) {
  test(`handoff recovery ignores ${name}`,async()=>{
    const f=fixture(options);assert.equal(await recoverConnectHandoff(f.db,1,'target',30),false);assert.equal(f.writes.length,0);
  });
}

test('repeated recovery cannot enqueue activation twice after stop command is settled',async()=>{
  const f=fixture();assert.equal(await recoverConnectHandoff(f.db,1,'target',30),true);
  assert.equal(await recoverConnectHandoff(f.db,1,'target',30),false);
  assert.equal(f.writes.length,2);
});
