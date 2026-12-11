'use strict';
const {randomUUID}=require('node:crypto');
const {requireThat,shortText}=require('./rooms');
const {push,markDelivered,publicMessage}=require('./notifications');
const {requireUnmuted}=require('./moderation');
const {FieldValue}=require('firebase-admin/firestore');
function installGroups({uid,store,action,notify,pairId,count=()=>{}}) {
  const groups=store.collection('hubGroups'),edges=store.collection('hubEdges');
  const doc=id=>{requireThat(typeof id==='string'&&/^[\w-]{8,64}$/.test(id),'Invalid group');return groups.doc(id);};
  async function access(tx,ref) {
    const group=(await tx.get(ref)).data();requireThat(group?.members.includes(uid),'Group access required');
    const others=group.members.filter(id=>id!==uid);
    const links=others.length?await tx.getAll(...others.map(id=>edges.doc(pairId(id,uid)))):[];
    requireThat(links.every(e=>!(e.get('blocked')||[]).length),'Group unavailable');
    return group;
  }
  action('group:create',async({name,members})=>{
    requireThat(Array.isArray(members)&&members.length>=2&&members.length<=7&&members.every(m=>typeof m==='string'&&m!==uid&&m.length<=128),'Select 2–7 friends');
    const roster=[...new Set([uid,...members])],id=randomUUID(),label=shortText(name,48);
    await store.runTransaction(async tx=>{
      const pairs=[];
      for(let i=0;i<roster.length;i++)for(let j=i+1;j<roster.length;j++)pairs.push(edges.doc(pairId(roster[i],roster[j])));
      const links=await tx.getAll(...pairs);
      requireThat(links.every(e=>!(e.get('blocked')||[]).length)&&links.slice(0,roster.length-1).every(e=>e.get('state')==='friends'),'Group members unavailable');
      tx.create(doc(id),{name:label,members:roster,at:Date.now()});
    });
    roster.forEach(member=>notify(member,'group:changed',{id}));
    await Promise.all(roster.filter(member=>member!==uid).map(member=>push(store,notify,member,{type:'group-added',from:uid,ref:id,key:id})));
    return id;
  });
  action('group:list',async()=>{
    const list=await groups.where('members','array-contains',uid).limit(50).get();
    return list.docs.map(d=>({id:d.id,name:d.get('name')}));
  });
  action('group:history',({id})=>store.runTransaction(async tx=>{
    const ref=doc(id);await access(tx,ref);
    const page=await tx.get(ref.collection('messages').orderBy('at','desc').limit(50));
    return page.docs.reverse().map(publicMessage);
  }));
  action('group:send',async({id,text,requestId})=>{
    requireThat(typeof requestId==='string'&&/^[\w-]{8,64}$/.test(requestId),'Invalid message ID');
    await requireUnmuted(store,uid);
    const messageId=pairId(uid,requestId);
    const {roster,sent}=await store.runTransaction(async tx=>{
      const ref=doc(id),group=await access(tx,ref),message=ref.collection('messages').doc(messageId);
      const sent=!(await tx.get(message)).exists;
      if(sent)tx.create(message,{uid,text:shortText(text,1000),at:Date.now()});
      return {roster:group.members,sent};
    });
    if(sent){
      count('groupMessages');
      await Promise.all(roster.filter(member=>member!==uid).map(member=>push(store,notify,member,{type:'group-message',from:uid,ref:id,key:messageId})));
    }
    roster.forEach(member=>notify(member,'group:changed',{id}));
  });
  action('group:delivered',async({id,ids,deviceId})=>{
    const marked=await store.runTransaction(async tx=>{
      const ref=doc(id);await access(tx,ref);
      return markDelivered(tx,ref.collection('messages'),uid,ids,deviceId);
    });
    for(const m of marked)notify(m.author,'group:receipt',{group:id,id:m.id,uid,at:m.at});
    return marked.length;
  });
  action('group:leave',async({id})=>{
    const ref=doc(id),members=await store.runTransaction(async tx=>{
      const group=(await tx.get(ref)).data();requireThat(group?.members.includes(uid),'Group access required');
      tx.update(ref,{members:group.members.filter(m=>m!==uid),former:FieldValue.arrayUnion(uid)});return group.members;
    });
    members.forEach(member=>notify(member,'group:changed',{id}));
  });
}
module.exports={installGroups};
