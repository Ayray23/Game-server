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

const normalize = value => String(value || '').trim().replace(/^@/, '').normalize('NFKC').toLowerCase();
const indexes = new WeakMap();

// Legacy player names have no normalized field. Cache only name/ID pairs.
// Always recheck the current profile before using a cached match.
function legacyNames(store) {
  const previous = indexes.get(store);
  if (previous && previous.expires > Date.now()) return previous.promise;
  const promise = store.collection('players').select('username').get().then(snapshot => {
    const index = new Map();
    for (const doc of snapshot.docs) {
      const key = normalize(doc.get('username'));
      if (key) index.set(key, index.has(key) ? null : doc.id);
    }
    return index;
  }).catch(error => { indexes.delete(store); throw error; });
  indexes.set(store, {expires: Date.now() + 300000, promise});
  return promise;
}

async function findAccount(store, name) {
  const lower = normalize(name);
  if (!lower) return null;
  const candidates = new Set();
  const players = store.collection('players');
  const exact = await players.where('username','==',name.replace(/^@/,'')).limit(2).get();
  exact.docs.forEach(p => candidates.add(p.id));
  if (/^[a-z0-9_]{3,24}$/.test(lower)) {
    const claim = await store.collection('hubHandles').doc(lower).get();
    if (claim.exists) candidates.add(claim.get('uid'));
  }
  const index = await legacyNames(store);
  const id = index.get(lower);
  if (id === null) return null;
  if (id && !candidates.has(id)) {
    const current = await players.doc(id).get();
    if (normalize(current.get('username')) === lower) candidates.add(id);
  }
  if (!id && exact.size === 1) index.set(lower,exact.docs[0].id);
  return candidates.size === 1 ? [...candidates][0] : null;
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
    if(typeof username!=='string'||!username.trim()||username.length>25||typeof password!=='string'||!password||typeof key!=='string')return fail();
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
      if(!response.ok && !['INVALID_LOGIN_CREDENTIALS','EMAIL_NOT_FOUND','INVALID_PASSWORD','USER_DISABLED'].includes(result.error?.message))return res.sendStatus(503);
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
