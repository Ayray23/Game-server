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

test('voice ICE configuration supports multiple STUN and TURN URLs without exposing the TURN secret',()=>{
  const keys=['STUN_URLS','STUN_URL','TURN_URLS','TURN_URL','TURN_USERNAME','TURN_CREDENTIAL','TURN_SECRET','TURN_CREDENTIAL_TTL'];
  const before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    process.env.STUN_URLS='stun:one.example:3478, stun:two.example:3478';
    process.env.TURN_URLS='turn:relay.example:3478?transport=udp,turns:relay.example:5349?transport=tcp';
    process.env.TURN_SECRET='test-only-secret';
    process.env.TURN_CREDENTIAL_TTL='1800';
    const servers=require('../src/hub/ice').iceServers('player-a');
    assert.equal(servers.length,3);
    assert.deepEqual(servers[0],{urls:'stun:one.example:3478'});
    assert.deepEqual(servers[1],{urls:'stun:two.example:3478'});
    assert.deepEqual(servers[2].urls,['turn:relay.example:3478?transport=udp','turns:relay.example:5349?transport=tcp']);
    assert.match(servers[2].username,/^\\d+:player-a$/);
    assert.ok(servers[2].credential);
    assert.equal(JSON.stringify(servers).includes('test-only-secret'),false);
    process.env.TURN_USERNAME='static-user';
    process.env.TURN_CREDENTIAL='static-password';
    const staticServers=require('../src/hub/ice').iceServers('player-b');
    assert.equal(staticServers.at(-1).username,'static-user');
    assert.equal(staticServers.at(-1).credential,'static-password');
  } finally {
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key]=before[key];
    }
  }
});
