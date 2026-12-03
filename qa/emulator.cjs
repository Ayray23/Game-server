'use strict';
const assert=require('node:assert/strict'),{io}=require('socket.io-client'),{randomUUID}=require('node:crypto');
const {EVENTS:E}=require('../src/hub/protocol');
const base='http://127.0.0.1:5000',clients=[];
async function connect(token,namespace='/hub'){
  const socket=io(base+namespace,{forceNew:true,transports:['websocket'],auth:{token},reconnection:false});
  clients.push(socket);await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});return socket;
}
async function account(){
  const key=randomUUID().replaceAll('-','').slice(0,15);
  const response=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:key+'@example.test',password:randomUUID(),returnSecureToken:true})});
  const {idToken,localId}=await response.json();assert.ok(idToken);
  const socket=await connect(idToken);
  const call=async(event,data={})=>{const reply=await socket.timeout(10000).emitWithAck(event,data);if(!reply.ok)throw Error(reply.error);return reply.value;};
  await call('profile:save',{handle:key,showPresence:true,status:'available',discoverable:true});
  return {key,token:idToken,uid:localId,socket,call};
}
async function run(){
  await assert.rejects(connect('invalid'));
  const [a,b,c]=await Promise.all([account(),account(),account()]);
  await assert.rejects(a.call('admin:overview'));await assert.rejects(a.call('hub:health'));
  assert.equal((await a.call('social:search',{query:b.key}))[0].uid,b.uid);
  await a.call('social:change',{target:b.uid,verb:'request'});
  await assert.rejects(a.call('social:change',{target:b.uid,verb:'accept'}));
  await b.call('social:change',{target:a.uid,verb:'accept'});
  await a.call('dm:send',{target:b.uid,text:'Hello',requestId:'repeat-test',uid:c.uid});
  await a.call('dm:send',{target:b.uid,text:'Hello',requestId:'repeat-test'});
  const history=await b.call('dm:history',{target:a.uid});assert.equal(history.length,1);assert.equal(history[0].uid,a.uid);
  await assert.rejects(c.call('dm:history',{target:a.uid}));
  await a.call(E.CREATE_ROOM,{name:'Private party',private:true,capacity:2});
  const {room}=await a.call(E.SNAPSHOT);assert.ok(room.code);
  assert.ok(!(await c.call(E.SNAPSHOT)).rooms.some(r=>r.id===room.id));
  await assert.rejects(c.call(E.JOIN_ROOM,{id:room.id}));await b.call(E.JOIN_ROOM,{code:room.code});
  await b.call(E.READY,{ready:true});await b.call(E.CHAT,{text:'Room hello',uid:a.uid});
  assert.equal((await a.call(E.SNAPSHOT)).room.messages[0].uid,b.uid);
  await assert.rejects(b.call('hub:lock',{locked:true}));await assert.rejects(c.call('voice:join'));
  await a.call('voice:join');await b.call('voice:join');
  const signal=new Promise(resolve=>b.socket.once('voice:signal',resolve));
  await a.call('voice:signal',{to:b.socket.id,data:{type:'ice',candidate:{}}});assert.equal((await signal).from,a.socket.id);
  await assert.rejects(c.call('voice:signal',{to:b.socket.id,data:{type:'ice'}}));
  a.socket.disconnect();const again=await connect(a.token);
  const snap=await again.timeout(5000).emitWithAck(E.SNAPSHOT,{});assert.equal(snap.value.room.id,room.id);
  await again.timeout(5000).emitWithAck(E.LEAVE_ROOM,{});assert.equal((await b.call(E.SNAPSHOT)).room.host,b.uid);
  await b.call('social:change',{target:a.uid,verb:'block'});await assert.rejects(b.call('dm:send',{target:a.uid,text:'blocked',requestId:'blocked-test'}));
  const path='http://127.0.0.1:8080/v1/projects/demo-gamehub/databases/(default)/documents/';
  for(const collection of ['hubEdges','hubProfiles','players/'+b.uid]){
    const r=await fetch(path+collection,{headers:{Authorization:'Bearer '+a.token}});assert.equal(r.status,403);
  }
  const batch=[again,b.socket,c.socket];
  for(const total of [5,15,30]){
    while(batch.length<total)batch.push(await connect(a.token));
    const times=await Promise.all(batch.map(async s=>{const before=performance.now();const reply=await s.timeout(5000).emitWithAck('hub:ping',{});assert.ok(reply.ok);return performance.now()-before;}));
    console.log(total+' concurrent loopback connections, ping p95 '+times.sort((x,y)=>x-y)[Math.ceil(total*.95)-1].toFixed(1)+'ms');
  }
  console.log('Authenticated social, message privacy, notifications state, rooms, signaling, reconnection, identity, roles and rules passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>clients.forEach(c=>c.disconnect()));
