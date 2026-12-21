const test=require('node:test');
const assert=require('node:assert/strict');
const {acknowledgeMove,MAX_REMEMBERED_MOVES}=require('../src/move-ack');

const id='move_0123456789abcdef012345';

test('an acknowledged move is applied once even when the client retries',()=>{
 const seat={};let applications=0;let version=4;
 const apply=()=>{applications++;version++;return true};
 const first=acknowledgeMove(seat,id,apply,()=>version);
 const retry=acknowledgeMove(seat,id,apply,()=>version);
 assert.deepEqual(first,{ok:true,moveId:id,version:5});
 assert.deepEqual(retry,{...first,duplicate:true});
 assert.equal(applications,1);
});

test('a rejected move is not cached and cannot be mistaken for success',()=>{
 const seat={};let allow=false;let version=2;
 const apply=()=>allow;
 const rejected=acknowledgeMove(seat,id,apply,()=>version);
 assert.equal(rejected.ok,false);
 assert.equal(rejected.error,'MOVE_REJECTED');
 allow=true;version++;
 const retried=acknowledgeMove(seat,id,apply,()=>version);
 assert.equal(retried.ok,true);
});

test('move identifiers must be valid and cannot trigger an operation',()=>{
 const seat={};let applications=0;
 const result=acknowledgeMove(seat,'bad',()=>{applications++;return true});
 assert.equal(result.error,'INVALID_MOVE_ID');
 assert.equal(applications,0);
});

test('the per-seat deduplication cache is bounded',()=>{
 const seat={};let version=0;
 for(let i=0;i<MAX_REMEMBERED_MOVES+5;i++){
  const moveId='move_'+String(i).padStart(20,'0');
  assert.equal(acknowledgeMove(seat,moveId,()=>true,()=>++version).ok,true);
 }
 assert.equal(seat.moveAcks.size,MAX_REMEMBERED_MOVES);
});
