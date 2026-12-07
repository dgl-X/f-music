import assert from 'node:assert/strict';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

// A second controller polls while ownership is changing under a row lock.
// The newly active, online player must not be mistaken for an offline device.
export async function checkConnectOwnershipRace({databaseUrl,request,cookie}) {
  const owner='connect_race_owner',controller='connect_race_controller';
  const lock=new pg.Client({connectionString:databaseUrl});
  const observer=new pg.Client({connectionString:databaseUrl});
  let pending,locked=false;
  await lock.connect();await observer.connect();
  try {
    for(const id of [owner,controller]) {
      assert.equal((await request('/connect/devices',cookie,'POST',{id,name:'Ownership race',client_type:'web',capabilities:{playback:true,playback_ready:true}})).status,200);
    }
    const user=(await request('/me',cookie)).data.id;
    await lock.query('UPDATE connect_state SET active_device_id=NULL,playing=0 WHERE user_id=$1',[user]);
    await lock.query('BEGIN');locked=true;
    await lock.query('SELECT user_id FROM connect_state WHERE user_id=$1 FOR UPDATE',[user]);
    // Use this checked, transaction-local timestamp without modifying devices.
    pending=request(`/connect/commands?device_id=${controller}`,cookie);
    const deadline=Date.now()+10000;let waiting=false;
    while(Date.now()<deadline) {
      const result=await observer.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%connect_state%FOR UPDATE%'`);
      if(result.rowCount){waiting=true;break;}
      await delay(20);
    }
    assert.ok(waiting,'Controller did not reach the blocked ownership check');
    await lock.query('UPDATE connect_state SET active_device_id=$2,playing=1,revision=revision+1 WHERE user_id=$1',[user,owner]);
    await lock.query('COMMIT');locked=false;
    assert.equal((await pending).status,200);
    const state=(await request('/connect/state',cookie)).data;
    assert.equal(state.active_device_id,owner,'Concurrent poll released an online player');
    assert.equal(state.playing,true);
    console.log('Connect ownership: concurrent poll preserves the newly active online player');
  } finally {
    if(locked)await lock.query('ROLLBACK').catch(()=>{});
    await pending?.catch(()=>{});
    for(const id of [owner,controller])await request(`/connect/devices/${id}`,cookie,'DELETE').catch(()=>{});
    await lock.end();await observer.end();
  }
}
