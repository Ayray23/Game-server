'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const { Rooms }=require('../src/hub/rooms');
const { transition }=require('../src/hub/social');
const { GameRegistry,Matchmaker,existingGames }=require('../src/hub/games');
test('private discovery, access, readiness, spectators, ownership and cleanup',()=>{
  const rooms=new Rooms(),r=rooms.create('a','First',{name:'Friends',private:true,capacity:2});
  assert.deepEqual(rooms.discover(),[]);assert.throws(()=>rooms.join('b','Second',{id:r.id}));
  rooms.join('b','Second',{code:r.code});assert.throws(()=>rooms.join('c','Third',{code:r.code}));
  rooms.join('c','Guest',{code:r.code,spectator:true});assert.throws(()=>rooms.ready('c',true));
  assert.throws(()=>rooms.settings('b',{locked:true}));rooms.ready('b',true);rooms.chat('a','hello');
  assert.equal(r.messages[0].uid,'a');rooms.leave('a');assert.equal(r.host,'b');
  rooms.leave('b');rooms.leave('c');assert.equal(rooms.codes.size,0);
});
test('recipient accepts, either player can block, only blocker can unblock',()=>{
  let e=transition({},'a','b','request');assert.throws(()=>transition(e,'a','b','accept'));
  e=transition(e,'b','a','accept');assert.equal(e.state,'friends');e=transition(e,'a','b','block');
  e=transition(e,'b','a','unblock');assert.throws(()=>transition(e,'b','a','request'));assert.deepEqual(e.blocked,['a']);
});
test('fixture queue validates teams, ratings, acceptance, input order, cancellation and expiry',()=>{
  const registry=new GameRegistry(),seen=[];let now=100;
  registry.register({id:'fixture',name:'Fixture',version:'test',path:'/fixture',modes:['ranked'],available:true,minPlayers:2,maxPlayers:2,
    matchmaking:{players:2,teamSize:1}}, {create:()=>({}),input:(s,u,x)=>s[u]=x,snapshot:s=>s,dispose:()=>{}});
  const q=new Matchmaker(registry,(...args)=>seen.push(args),()=>now);
  q.enqueue(['a'],'fixture','ranked',300);q.enqueue(['b'],'fixture','ranked',900);assert.equal(q.proposals.size,0);
  q.enqueue(['c'],'fixture','ranked',340);let [id]=q.proposals.keys();assert.throws(()=>q.accept('b',id));
  q.accept('a',id);q.accept('c',id);q.input('a',id,1,'left');assert.throws(()=>q.input('a',id,1,'left'));assert.throws(()=>q.input('b',id,2,'left'));
  assert.ok(seen.some(x=>x[1]==='match:state'));q.cancel('a');assert.equal(q.sessions.size,0);
  q.enqueue(['d'],'fixture','ranked',900);now+=21000;q.expire();assert.equal(q.busy.size,0);
  assert.throws(()=>new Matchmaker(existingGames(),()=>{}).enqueue(['a'],'ttt','casual'));
});
test('simulation rate, clock history and cleanup',()=>{
 let time=0,steps=0;const sent=[];
 const sim=require('../src/hub/simulation').simulation({tickHz:10,updateHz:5,clock:()=>time,step:()=>steps++,capture:()=>steps,send:v=>sent.push(v)});
 time=200;sim.advance();assert.deepEqual(sent,[2]);assert.equal(sim.historyAt(200),2);assert.throws(()=>sim.setRate(11));sim.dispose();
});
