'use strict';
const {createHash} = require('node:crypto');
const {json}=require('express');
const webKeyHash='df24873500ca6f39f7618076b533f6954f1734707a53b4e690900c1f49fe0633';
const emulator=process.env.NODE_ENV!=='production' &&
  process.env.FIREBASE_PROJECT_ID==='demo-gamehub' &&
  process.env.FIREBASE_AUTH_EMULATOR_HOST==='127.0.0.1:9099';

function limiter(limit) {
  const counters=new Map();
  setInterval(()=>counters.clear(),60000).unref();
  return (req,res,next)=>{
    const key=req.ip;
    const count=(counters.get(key)||0)+1;
    counters.set(key,count);
    if(count>limit)return res.sendStatus(429);
    next();
  };
}

async function findAccount(store,name) {
  // Older player names were case sensitive and did not have to be unique.
  const lower=name.toLowerCase();
  const candidates=new Set();
  const names=[...new Set([name,lower,lower[0].toUpperCase()+lower.slice(1)])];
  const players=await store.collection('players').where('username','in',names).limit(2).get();
  players.docs.forEach(p=>candidates.add(p.id));
  if(/^[a-z0-9_]{3,24}$/.test(lower)){
    const claim=await store.collection('hubHandles').doc(lower).get();
    if(claim.exists)candidates.add(claim.get('uid'));
  }
  return candidates.size===1?[...candidates][0]:null;
}

module.exports=function install(app,auth,store,origins){
  if(process.env.RENDER)app.set('trust proxy',1);
  app.use('/player',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.headers.origin&&!origins.includes(req.headers.origin))return res.sendStatus(403);
    if(!auth||!store)return res.sendStatus(503);
    next();
  });
  app.post('/player/login',limiter(12),json({limit:'4kb'}),async(req,res)=>{
    const fail=()=>res.status(401).json({error:'Invalid credentials'});
    const {username,password,key}=req.body||{};
    if(typeof username!=='string'||!username.trim()||username.length>24||typeof password!=='string'||!password||typeof key!=='string')return fail();
    if(!emulator&&createHash('sha256').update(key).digest('hex')!==webKeyHash)return res.sendStatus(503);
    try{
      const uid=await findAccount(store,username.trim());
      if(!uid)return fail();
      // The player document is editable. Only Firebase Auth determines the email.
      const user=await auth.getUser(uid);
      if(!user.email||user.disabled||user.customClaims?.banned||user.customClaims?.suspended)return fail();
      const base=emulator?'http://127.0.0.1:9099/identitytoolkit.googleapis.com':'https://identitytoolkit.googleapis.com';
      const response=await fetch(base+'/v1/accounts:signInWithPassword?key='+encodeURIComponent(key),{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:user.email,password,returnSecureToken:true})
      });
      const result=await response.json();
      if(response.status===429||result.error?.message?.startsWith('TOO_MANY_ATTEMPTS'))return res.sendStatus(429);
      if(!response.ok||!result.idToken||result.localId!==uid||result.mfaPendingCredential)return fail();
      const verified=await auth.verifyIdToken(result.idToken,true);
      if(verified.uid!==uid||verified.firebase.sign_in_provider!=='password')return fail();
      res.json({token:await auth.createCustomToken(uid)});
    }catch(err){
      if(err.code==='auth/user-not-found')return fail();
      res.sendStatus(503);
    }
  });

  const access=async(req,res,next)=>{
    try{
      const claims=await auth.verifyIdToken((req.headers.authorization||'').replace(/^Bearer /,''),true);
      if(claims.banned||claims.suspended)return res.sendStatus(403);
      req.progress=store.collection('xoProgress').doc(claims.uid);
      next();
    }catch{return res.sendStatus(401)}
  };
  app.get('/player/progress',limiter(100),access,async(req,res)=>{
    try {res.json((await req.progress.get()).data()||{})} catch {res.sendStatus(503)}
  });
  app.post('/player/progress',limiter(180),access,json({limit:'800kb'}),async(req,res)=>{
    const data=req.body;
    if(!data||Object.keys(data).some(k=>!(/^(stats|history|survival|level|style|avatar|theme|marks|sound|vibrate|ticTacToe(Solo)?Score(classic|ultimate|blitz|power|vanishing|infinity)?)$/.test(k))||typeof data[k]!=='string'||Buffer.byteLength(data[k])>(k==='history'?680000:1024)))return res.sendStatus(400);
    try {await req.progress.set(data,{merge:true});res.sendStatus(204)}catch{res.sendStatus(503)}
  });
};
