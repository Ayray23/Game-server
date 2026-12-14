const assert = require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {initializeApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {getFirestore}=require('firebase-admin/firestore');
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8080');
const app=initializeApp({projectId:'demo-gamehub'});
const auth=getAuth(app), db=getFirestore(app);
const login=(username,password)=>fetch('http://127.0.0.1:5000/player/login',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({username,password,key:'demo'})
});
(async()=>{
 const tests=[['AY','@ay'],["A'J",'a’j'],["AY and A'J",'ay  AND a’j']];
 const fixtures=[];
 for(const [name,alias] of tests){
  const password=randomUUID();
  const user=await auth.createUser({email:randomUUID()+'@example.test',displayName:name,password});
  await db.collection('players').doc(user.uid).set({username:'old'+user.uid});
  fixtures.push({alias,password,uid:user.uid});
 }
 for(const {alias,password,uid} of fixtures){
  const result=await login(alias,password);
  assert.equal(result.status,200);
  const {token}=await result.json();
  const signed=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,returnSecureToken:true})
  });
  const claims=await auth.verifyIdToken((await signed.json()).idToken);
  assert.equal(claims.uid,uid);
 }
 const bad=await login(fixtures[0].alias,randomUUID());
 assert.equal(bad.status,401);
 await db.collection('players').doc('duplicate').set({username:'AY'});
 assert.equal((await login('AY',fixtures[0].password)).status,401);
 console.log('Emulator passed: short names, straight/curly apostrophes, spacing, Auth-only names, UID checks, wrong password and duplicate refusal');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.terminate());
