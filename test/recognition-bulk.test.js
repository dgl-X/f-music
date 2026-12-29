import test from 'node:test';
import assert from 'node:assert/strict';
import {submitRecognitionBulk} from '../public/recognition-bulk.js';
test('bulk recognition honors all selections in bounded requests and sums results',async()=>{
  const calls=[];
  const result=await submitRecognitionBulk(async(_url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    return{updated:body.ids.length,skipped:0};
  },Array.from({length:1001},(_,i)=>i+1),'ignore');
  assert.deepEqual(calls.map(x=>x.ids.length),[500,500,1]);assert.equal(result.updated,1001);
  assert.equal(new Set(calls.flatMap(x=>x.ids)).size,1001);
});
test('bulk recognition stops on failure instead of reporting unprocessed rows as success',async()=>{
  let requests=0;
  await assert.rejects(submitRecognitionBulk(async()=>{if(++requests===2)throw Error('offline');return{updated:500};},Array.from({length:1001},(_,i)=>i+1),'ignore'),/offline/);
  assert.equal(requests,2);
});
test('bulk metadata carries fields to every batch and removes duplicate selections',async()=>{
  const requests=[];const fields={album:'Fixture'};
  await submitRecognitionBulk(async(_url,options)=>{requests.push(JSON.parse(options.body));return{updated:1};},[1,1,2],'metadata',fields);
  assert.deepEqual(requests,[{ids:[1,2],action:'metadata',fields}]);
});
