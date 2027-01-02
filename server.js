if(process.env.NODE_ENV==='production'&&(process.env.FIRESTORE_EMULATOR_HOST||process.env.FIREBASE_AUTH_EMULATOR_HOST))throw new Error('Emulator configuration in production');
const express=require('express');const http=require('http');const cors=require('cors');const{Server}=require('socket.io');
const{recordSeason,seasonRating}=require('./src/hub/seasons');
const arena=require('./src/arena');
const connect4=require('./src/connect4');
const bot=require('./src/bot');
const billiards=require('./src/pool.mjs');
const {acknowledgeMove}=require('./src/move-ack');
const {seatHoldMs,createWriteTracker}=require('./src/lifecycle');
const SEAT_HOLD_MS=seatHoldMs(),writes=createWriteTracker();
let draining=false;

let adminAuth=null,firestore=null,FieldValue=null;
try{
 const staging=process.env.FIREBASE_PROJECT_ID==='gamehub-staging';
 const key=process.env.FIREBASE_PRIVATE_KEY || (staging && process.env.private_key);
 const{initializeApp,getApps,cert}=require('firebase-admin/app');
 const{getAuth}=require('firebase-admin/auth');
 const{getFirestore}=require('firebase-admin/firestore');
 if(process.env.NODE_ENV!=='production' && process.env.FIREBASE_PROJECT_ID==='demo-gamehub' && process.env.FIREBASE_AUTH_EMULATOR_HOST==='127.0.0.1:9099' && process.env.FIRESTORE_EMULATOR_HOST==='127.0.0.1:8080'){
  const app=initializeApp({projectId:'demo-gamehub'});adminAuth=getAuth(app);firestore=getFirestore(app);FieldValue=require('firebase-admin/firestore').FieldValue;
 }else if(process.env.FIREBASE_PROJECT_ID&&process.env.FIREBASE_CLIENT_EMAIL&&key){
  const app=getApps()[0]||initializeApp({credential:cert({projectId:process.env.FIREBASE_PROJECT_ID,clientEmail:process.env.FIREBASE_CLIENT_EMAIL,privateKey:key.trim().replace(/^"|"$/g,'').replace(/\\n/g,'\n')})});
  adminAuth=getAuth(app);firestore=getFirestore(app);FieldValue=require('firebase-admin/firestore').FieldValue;
  if(staging) app.options.credential.getAccessToken()
    .then(()=>{console.info('Staging service account authenticated');return firestore.doc('hubConfig/platform').get()})
    .then(()=>console.info('Staging Firestore read verified'))
    .catch(err=>{
      const reason=['invalid_grant','Invalid JWT Signature','invalid_client','PERMISSION_DENIED','NOT_FOUND','UNAVAILABLE','disabled','unauthorized_client','invalid_scope'].find(label=>String(err.message).includes(label));
      console.warn('Staging verification failed',reason || 'unknown',Number.isInteger(err.code)?err.code:'');
    });
 }
}catch(e){console.warn('Firebase Admin is not configured:')}

const app=express();
app.disable('x-powered-by');
app.use((_req,res,next)=>{
 res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Frame-Options':'DENY'});
 next();
});
const origins=(process.env.CLIENT_ORIGIN || 'http://localhost:5173,https://game-app-eight-lilac.vercel.app').split(',').map(x=>x.trim());
app.use(cors({origin:origins}));
app.get('/',(_q,s)=>s.json({ok:true,service:'game-server',games:['ttt','connect4','pool'],endpoints:{health:'/health',hub:'/api/hub',market:'/market',player:'/player'}}));
app.get('/health',(_q,s)=>s.json({ok:true,service:'game-server',firebaseConfigured:Boolean(adminAuth&&firestore)}));
const server=http.createServer(app);
require('./src/playerAccess')(app,adminAuth,firestore,origins);
const io=new Server(server,{maxHttpBufferSize:65536,allowRequest:(req,done)=>done(null,!req.headers.origin||origins.includes(req.headers.origin)),cors:{origin:origins,methods:['GET','POST']}});
const hub=require('./src/hub/socket').attachHub(io,{grace:SEAT_HOLD_MS,store:firestore,auth:adminAuth,reserve:reserveLegacy,verify:token=>adminAuth.verifyIdToken(token,true)});
io.use(async(socket,next)=>{
 const token=socket.handshake.auth?.token;
 if(!token){socket.data.uid=null;return next()}
 if(!adminAuth)return next(new Error('AUTH_SERVER_NOT_CONFIGURED'));
 try{const decoded=await adminAuth.verifyIdToken(token,true);if(decoded.banned||decoded.suspended)throw new Error('Account unavailable');socket.data.uid=decoded.uid;socket.data.email=decoded.email||null;next()}
 catch(e){next(new Error('AUTH_INVALID'))}
});

const rooms=new Map();const activity=[];
const recordActivity=(type,text,game=null)=>{activity.unshift({id:Date.now()+Math.random(),type,text,game,at:new Date().toISOString()});if(activity.length>30)activity.pop()};
const MAX={ttt:2,connect4:2,pool:2},COLORS=['red','blue','green','yellow'],rid=x=>String(x||'').trim().toUpperCase(),name=(x,d)=>String(x||d).trim().slice(0,20)||d;

function initBoard(r,variant='classic'){
 clearTimeout(r.clock);
 r.arena=arena.fresh(variant);
 r.board=r.arena.board;r.turn='X';r.draw=false;r.deadline=null;r.votes=[];
}
function timeoutLoss(r){
 if(draining||r.status!=='playing'||rooms.get(r.id)!==r)return;
 if(r.game==='ttt'){
  const winner=r.turn==='X'?1:0;
  r.arena.result=winner?'O':'X';
  finish(r,winner);
  return;
 }
 if(r.game==='connect4'||r.game==='pool'){
  finish(r,1-r.turn);
 }
}
function getTurnTimeoutMs(r){
 if(r.turnTimeoutMs)return r.turnTimeoutMs;
 if(r.game==='ttt'&&r.arena?.mode==='blitz')return 5000;
 return null;
}
function armClock(r){
 clearTimeout(r.clock);
 const ms=getTurnTimeoutMs(r);
 if(!ms||r.status!=='playing'||r.rolling){r.deadline=null;return;}
 r.deadline=Date.now()+ms;
 r.clock=setTimeout(()=>timeoutLoss(r),ms);
}
function stopWatching(r){
 if(!r.watch)return;
 io.to('watch:'+r.id).emit('watch-ended');
 io.in('watch:'+r.id).socketsLeave('watch:'+r.id);
 r.watch=false;
}
async function persistResult(r,winnerSlot){
 if(!firestore||!r.players.length||r.players.some(p=>p.isBot))return;
 // One account in both seats must not earn results.
 const uids=r.players.map(p=>p.uid).filter(Boolean);
 if(new Set(uids).size!==uids.length)return;
 try{
  const batch=firestore.batch();
  const winnerUid=Number.isInteger(winnerSlot)?r.players[winnerSlot]?.uid||null:null;
  for(const p of r.players){
   if(!p.uid)continue;
   const ref=firestore.collection('players').doc(p.uid);
   const inc=Number.isInteger(winnerSlot)
    ?{totalGames:FieldValue.increment(1),wins:FieldValue.increment(p.slot===winnerSlot?1:0),losses:FieldValue.increment(p.slot===winnerSlot?0:1),points:FieldValue.increment(p.slot===winnerSlot?3:0),updatedAt:FieldValue.serverTimestamp()}
    :{totalGames:FieldValue.increment(1),draws:FieldValue.increment(1),updatedAt:FieldValue.serverTimestamp()};
   batch.set(ref,inc,{merge:true});
  }
  const match=firestore.collection('matches').doc();
  batch.set(match,{game:r.game,roomId:r.id,round:r.round,playerUids:uids,winnerUid,result:Number.isInteger(winnerSlot)?'win':'draw',createdAt:FieldValue.serverTimestamp()});
  if(r.mode==='ranked'){
   let ratings=null;
   if(uids.length===2){
    const[ra,rb]=await Promise.all(uids.map(id=>seasonRating(firestore,r.game,id)));
    ratings={[uids[0]]:ra,[uids[1]]:rb};
   }
   recordSeason(batch,firestore,{game:r.game,players:uids,winnerUid,ratings});
  }
  await batch.commit();
  hub.analytics.count('matches_'+r.game);
 }catch(e){console.error('Failed to persist match result:',e.message)}
}
function reserveLegacy(game,uids,mode){
 let id;do{id=require('node:crypto').randomBytes(4).toString('hex').toUpperCase();}while(rooms.has(id));
 const r=room(id,game);r.reserved=new Set(uids);r.mode=mode;rooms.set(id,r);
 const release=()=>{clearTimeout(r.joinTimer);if(!r.players.length)rooms.delete(id);};
 r.joinTimer=setTimeout(()=>{if(r.players.length<2){for(const p of r.players){io.sockets.sockets.get(p.id)?.leave(id);io.to(p.id).emit('errorMessage','Match join timed out.');}rooms.delete(id);hub.queue.cancel(uids[0]);}},60000).unref();
 return {roomId:id,release};
}
function resetPool(r){
 clearTimeout(r.shotTimer);
 r.rolling=null;
 r.turn=(r.round-1)%2;
 r.pool=billiards.rack(r.turn);
}
function strike(r,p,input){
 if(draining)return false;
 if(r.status!=='playing'||r.rolling||p.slot!==r.turn||input.round!==r.round||input.seq!==r.pool.seq)return false;
 const {angle,power,spin}=input;
 const shot={angle,power,spin,cue:r.pool.hand?input.cue:null};
 const result=billiards.simulate(r.pool,shot);
 if(!result)return false;
 clearTimeout(r.clock);
 r.deadline=null;
 const rolling=r.rolling={shot,started:Date.now()};
 broadcast(r);
 r.shotTimer=setTimeout(()=>{
  if(rooms.get(r.id)!==r||r.rolling!==rolling)return;
  r.rolling=null;r.pool=result.state;r.turn=r.pool.turn;
  if(r.pool.winner!==null)finish(r,r.pool.winner);
  else {armClock(r);broadcast(r);scheduleBotTurn(r);}
 },result.duration+230);
 return true;
}
function playTtt(r,p,{index,action,from}){
 if(draining)return false;
 if(!r||r.game!=='ttt'||r.status!=='playing'||!p||p.symbol!==r.turn)return false;
 if(r.deadline&&Date.now()>=r.deadline){timeoutLoss(r);return false;}
 const next=arena.play(r.arena,index,action,from);
 if(!next)return false;
 r.arena=next;r.turn=next.turn;r.board=next.board;
 if(next.result){r.draw=next.result==='draw';finish(r,r.draw?null:next.result==='X'?0:1)}
 else {armClock(r);broadcast(r);scheduleBotTurn(r)}
 return true;
}
function c4(r,p,a,x){
 if(draining)return false;
 if(!r||!p||r.status!=='playing'||r.turn!==p.slot||a!=='drop')return false;
 if((x.round!==undefined&&x.round!==r.round)||(x.ply!==undefined&&x.ply!==r.board.filter(v=>v!==null).length))return false;
 if(r.deadline&&Date.now()>=r.deadline){timeoutLoss(r);return false;}
 const res=connect4.drop(r.board,x.col,p.slot);
 if(!res)return false;
 r.board=res.board;r.last=res.last;
 if(res.win){finish(r,p.slot);return true}
 if(res.draw){r.draw=true;finish(r,null)}
 else {r.turn=1-r.turn;armClock(r);broadcast(r);scheduleBotTurn(r)}
 return true;
}
function scheduleBotTurn(r){
 clearTimeout(r.botTimer);
 if(r.status!=='playing'||r.rolling||rooms.get(r.id)!==r)return;
 const active=r.game==='ttt'?r.players.find(p=>p.symbol===r.turn):r.players[r.turn];
 if(!active?.isBot)return;
 r.botTimer=setTimeout(()=>{
  if(rooms.get(r.id)!==r||r.status!=='playing'||r.rolling)return;
  if(r.game==='ttt'){
   const move=bot.pickTttMove(r.arena);
   if(move)playTtt(r,active,move);
  }else if(r.game==='connect4'){
   const col=bot.pickConnect4Col(r.board,active.slot);
   if(col!==null)c4(r,active,'drop',{col,round:r.round});
  }else if(r.game==='pool'){
   const shot=bot.pickPoolShot(r.pool,r.round);
   if(shot)strike(r,active,shot);
  }
 },250).unref();
}
function room(id,game){
 const r={id,game,players:[],status:'waiting',winner:null,messages:[],round:1,scores:[],version:0,advanceTimer:null,botTimer:null,turnTimeoutMs:null};
 if(game==='pool')resetPool(r);
 if(game==='ttt')initBoard(r,r.arena?.mode);
 if(game==='connect4')Object.assign(r,{board:connect4.empty(),turn:0,draw:false});
 return r;
}
const player=(r,id)=>r.players.find(p=>p.id===id), players=r=>r.players.map(p=>({id:p.id,name:p.name,slot:p.slot,color:p.color,symbol:p.symbol,isBot:!!p.isBot,awayMs:p.awayUntil?Math.max(0,p.awayUntil-Date.now()):null}));
function state(r,_id){const c={vip:!!r.vip,roomId:r.id,game:r.game,status:r.status,winner:r.winner,players:players(r),maxPlayers:MAX[r.game],round:r.round,scores:r.scores,version:r.version||0};return{...c,pool:r.pool,rolling:r.rolling?{shot:r.rolling.shot,elapsed:Date.now()-r.rolling.started}:undefined,arena:r.arena?{...r.arena,seen:undefined}:undefined,remaining:r.deadline?Math.max(0,r.deadline-Date.now()):null,votes:r.votes,watch:r.watch,last:r.last,board:r.board,currentTurn:r.turn,draw:r.draw}}
function broadcast(r){
 r.version=(r.version||0)+1;
 if(r.watch)io.to('watch:'+r.id).emit('watch-state',state(r));
 r.players.forEach(p=>{if(!p.isBot)io.to(p.id).emit('game-state',state(r,p.id))});
}
function finish(r,winnerSlot=null){
 if(r.status==='finished')return;
 r.winner=Number.isInteger(winnerSlot)?winnerSlot:null;r.status='finished';
 clearTimeout(r.clock);clearTimeout(r.botTimer);r.deadline=null;
 if(!r.vip)recordActivity('result',Number.isInteger(winnerSlot)?r.players[winnerSlot]?.name+' won round '+r.round+' in '+r.game:'Round '+r.round+' ended in a draw',r.game);
 if(Number.isInteger(winnerSlot))r.scores[winnerSlot]=(r.scores[winnerSlot]||0)+1;
 writes.track(persistResult(r,winnerSlot));
 broadcast(r);
 clearTimeout(r.advanceTimer);
 r.advanceTimer=setTimeout(()=>{if(rooms.get(r.id)!==r||r.players.length<2)return;reset(r);broadcast(r);scheduleBotTurn(r)},4000);
}
function reset(r){
 r.winner=null;r.round+=1;r.votes=[];r.status='playing';
 if(r.game==='pool')resetPool(r);
 if(r.game==='ttt')initBoard(r,r.arena?.mode);
 if(r.game==='connect4')Object.assign(r,{board:connect4.empty(),turn:(r.round-1)%2,last:null,draw:false});
 armClock(r);
}
function attachBot(r,botName){
 if(r.reserved||r.players.length>=MAX[r.game]||r.players.some(p=>p.isBot))return false;
 const slot=r.players.length;
 r.players.push({id:'BOT:'+r.id,uid:null,isBot:true,name:name(botName,'GameBot'),slot,color:COLORS[slot],symbol:slot?'O':'X'});
 r.scores[slot]=0;
 if(r.players.length>=2){clearTimeout(r.joinTimer);r.status='playing';armClock(r);}
 return true;
}

const market=require('./src/market').install(app,adminAuth,firestore,origins,rooms,io);
const tabId=v=>typeof v==='string'&&/^[A-Za-z0-9-]{8,64}$/.test(v)?v:undefined;
io.on('connection',s=>{
const on=(event,handler)=>s.on(event,(...args)=>{try{handler(...args)}catch(e){console.warn('Rejected '+event+' request:',e.message)}});
 function issueSeat(r,p){
  if(!s.handshake.auth?.recoverSeat)return;
  p.tab=tabId(s.handshake.auth.tab);
  p.resume=require('node:crypto').randomBytes(32).toString('hex');
  s.emit('seatKey',p.resume);
 }
 let count=0,frames=0,chats=0,windowStart=Date.now();
 s.use(([event,payload],next)=>{if(Date.now()-windowStart>10000){windowStart=Date.now();count=frames=chats=0}
 if(event==='voice-frame'?++frames>500:++count>120)return;
 if(event==='chat-message'&&++chats>20)return s.emit('errorMessage','Please wait a few seconds before sending more messages.');
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||payload.payload===null)return;next()});
 on('createRoom',data=>{
  if(data.vip!==true)return create(data,false)
  if(!s.data.uid)return s.emit('errorMessage','Sign in to host VIP rooms.')
  market.balance(s.data.uid).then(w=>{
   if(!s.connected)return
   if(!w.premium)return s.emit('errorMessage','Premium is required to host a VIP room.')
   create(data,true)
  }).catch(()=>s.emit('errorMessage','Could not verify membership.'))
 });
 function create({roomId,name:n,game='ttt',variant='classic',watch=false,turnSeconds=null,bot:withBot=false,botName},vip){
  if(draining)return s.emit('errorMessage','The server is restarting. Try again in a moment.');
  const id=rid(roomId);
  if(!/^[A-Z0-9]{4,8}$/.test(id)||typeof game!=='string'||!Object.hasOwn(MAX,game))return s.emit('errorMessage','Invalid room or game.');
  if([...rooms.values()].some(r=>player(r,s.id)))return s.emit('errorMessage','Already in a room.');
  if(rooms.has(id))return s.emit('errorMessage','That room already exists.');
  if(turnSeconds!==null&&(!Number.isInteger(turnSeconds)||turnSeconds<5||turnSeconds>120))return s.emit('errorMessage','Turn timer must be between 5 and 120 seconds.');
  const r=room(id,game),p={id:s.id,uid:s.data.uid||null,name:name(n,'Player 1'),slot:0,color:COLORS[0],symbol:'X'};
  if(game==='ttt'){
   if(typeof variant!=='string'||!Object.hasOwn(arena.modes,variant))return s.emit('errorMessage','Unknown rules');
   initBoard(r,variant);
  }
  r.watch=!vip&&watch===true;
  if(turnSeconds)r.turnTimeoutMs=turnSeconds*1000;
  r.vip=vip;r.players.push(p);r.scores[0]=0;
  if(withBot===true)attachBot(r,botName);
  rooms.set(id,r);
  if(!r.vip)recordActivity('room',p.name+' created a '+game+' room',game);
  s.join(id);issueSeat(r,p);
  s.emit('roomCreated',{roomId:id,game,slot:0,color:p.color,symbol:p.symbol});
  broadcast(r);
  scheduleBotTurn(r);
 }
 on('joinRoom',({roomId,name:n,game})=>{
  const id=rid(roomId),r=rooms.get(id);
  if(!r||(r.reserved&&(!r.reserved.has(s.data.uid)||r.players.some(p=>p.uid===s.data.uid))))return s.emit('errorMessage','Room not found.');
  if([...rooms.values()].some(r=>player(r,s.id)))return s.emit('errorMessage','Already in a room.');
  if(game&&game!==r.game)return s.emit('errorMessage','Wrong game for this room.');
  if(r.players.length>=MAX[r.game])return s.emit('errorMessage','Room is full.');
  const slot=r.players.length,p={id:s.id,uid:s.data.uid||null,name:name(n,'Player '+(slot+1)),slot,color:COLORS[slot],symbol:slot?'O':'X',ships:[],shots:[],incomingShots:[],ready:false};
  r.players.push(p);r.scores[slot]=0;
  if(!r.vip)recordActivity('join',p.name+' joined '+r.game+' room',r.game);
  s.join(id);issueSeat(r,p);
  if(r.players.length>=2){clearTimeout(r.joinTimer);r.status='playing';armClock(r)}
  s.emit('roomJoined',{roomId:id,game:r.game,slot,color:p.color,symbol:p.symbol});
  broadcast(r);
 });
 on('add-bot',({roomId,name:botName})=>{
  const r=rooms.get(rid(roomId)),p=r&&player(r,s.id);
  if(!r||!p||p.slot!==0||r.status!=='waiting'||!attachBot(r,botName))return s.emit('errorMessage','Cannot add a bot to this room.');
  broadcast(r);
  scheduleBotTurn(r);
 });
 on('watch-room',({roomId})=>{
  const r=rooms.get(rid(roomId));
  if(!r?.watch||r.reserved)return s.emit('errorMessage','Spectating unavailable.');
  for(const channel of s.rooms)if(channel.startsWith('watch:'))s.leave(channel);
  s.join('watch:'+r.id);s.emit('watch-state',state(r));
 });
 on('make-move',(data,ack)=>{
  const {roomId,index,action,from,moveId,round,ply}=data;
  const r=rooms.get(rid(roomId)),p=r&&player(r,s.id);
  const apply=()=>{
   if(round!==undefined&&round!==r?.round)return false;
   if(ply!==undefined&&ply!==(r?.arena?.moves||0))return false;
   return playTtt(r,p,{index,action,from});
  };
  if(typeof ack!=='function')return apply();
  if(draining)return ack({ok:false,error:'SERVER_RESTARTING'});
  if(!r||!p)return ack({ok:false,error:'NOT_IN_ROOM'});
  const reply=acknowledgeMove(p,moveId,apply,()=>r.version||0);
  if(!reply.ok&&reply.error==='MOVE_REJECTED')s.emit('game-state',state(r,s.id));
  ack(reply);
 });
 on('game-action',(data,ack)=>{
  const {roomId,action,payload={}}=data;
  const r=rooms.get(rid(roomId)),p=r&&player(r,s.id);
  if(typeof ack!=='function'){
   if(!r||!p)return;
   if(r.game==='pool'&&action==='strike')return strike(r,p,payload);
   if(r.game==='connect4')return c4(r,p,action,payload);
   return;
  }
  if(draining)return ack({ok:false,error:'SERVER_RESTARTING'});
  if(!r||!p)return ack({ok:false,error:'NOT_IN_ROOM'});
  const apply=()=>r.game==='pool'&&action==='strike'
    ?strike(r,p,payload)
    :r.game==='connect4'?c4(r,p,action,payload):false;
  const reply=acknowledgeMove(p,data.moveId,apply,()=>r.version||0);
  if(!reply.ok&&reply.error==='MOVE_REJECTED')s.emit('game-state',state(r,s.id));
  ack(reply);
 });
 on('rematch',({roomId})=>{const r=rooms.get(rid(roomId));if(!r||!player(r,s.id)||r.players.length<2||r.status!=='finished')return;const hasBot=r.players.some(p=>p.isBot);if(!hasBot&&(r.arena||r.game==='connect4')){r.votes??=[];const slot=player(r,s.id).slot;if(!r.votes.includes(slot))r.votes.push(slot);if(r.votes.length<2)return broadcast(r)}clearTimeout(r.advanceTimer);reset(r);broadcast(r);scheduleBotTurn(r)});
 on('chat-message',({roomId,text:msg})=>{const r=rooms.get(rid(roomId)),p=r&&player(r,s.id),m=typeof msg==='string'&&msg.trim().slice(0,300);if(!r||!p||!m)return;const x={id:Date.now()+Math.random(),name:p.name,color:p.color,text:m,at:new Date().toISOString()};if(!r.vip)recordActivity('chat',p.name+' sent a message in '+r.game,r.game);r.messages.push(x);if(r.messages.length>50)r.messages.shift();io.to(r.id).emit('chat-message',x)});
 on('voice-relay-join', ({roomId,targetId}, ack) => {
  const r=rooms.get(rid(roomId));
  if(typeof ack!=='function')return;
  if(!r || targetId===s.id || !player(r,s.id) || !player(r,targetId))return ack(false);
  s.data.voiceTarget=targetId;
  ack(true);
 });
 on('voice-relay-leave',()=>{delete s.data.voiceTarget});
 on('voice-frame',({roomId,targetId,frame})=>{
  const r=rooms.get(rid(roomId)), target=io.sockets.sockets.get(targetId);
  if(!r || !target || s.data.voiceTarget!==targetId || target.data.voiceTarget!==s.id ||
     !player(r,s.id) || !player(r,targetId) || !Buffer.isBuffer(frame) || frame.length!==5120)return;
  target.volatile.emit('voice-frame',{fromId:s.id,frame});
 });
 on('voice-ice', ({roomId}, reply) => {
  if(typeof reply !== 'function')return;
  const r=rooms.get(rid(roomId));
  if(!r || !player(r,s.id))return reply({error:'Join a room first'});
  reply({servers:require('./src/hub/ice').iceServers(s.data.uid || s.id)});
 });
 on('voice-signal',({roomId,targetId,data})=>{const r=rooms.get(rid(roomId));if(r&&player(r,s.id)&&player(r,targetId))io.to(targetId).emit('voice-signal',{fromId:s.id,data})});
 function leaveSeat(r,oldId){
  clearTimeout(r.clock);clearTimeout(r.shotTimer);clearTimeout(r.botTimer);stopWatching(r);
  r.players=r.players.filter(p=>p.id!==oldId);
  if(r.vip){clearTimeout(r.advanceTimer);rooms.delete(r.id);for(const p of r.players){io.sockets.sockets.get(p.id)?.leave(r.id);if(!p.isBot)io.to(p.id).emit('seatExpired')}return}
  if(r.reserved){hub.queue.cancel(s.data.uid);clearTimeout(r.joinTimer);for(const p of r.players){io.sockets.sockets.get(p.id)?.leave(r.id);if(!p.isBot)io.to(p.id).emit('playerLeft');}clearTimeout(r.advanceTimer);rooms.delete(r.id);return}
  if(!r.players.length||r.players.every(p=>p.isBot)){clearTimeout(r.advanceTimer);rooms.delete(r.id);return}
  Object.assign(r.players[0],{slot:0,symbol:'X',color:COLORS[0]});
  r.status='waiting';r.winner=null;r.round=1;if(r.game==='pool')resetPool(r);r.messages=[];r.last=null;r.scores=[0];clearTimeout(r.advanceTimer);
  if(r.game==='ttt'){initBoard(r,r.arena.mode)}
  if(r.game==='connect4'){r.board=connect4.empty();r.turn=0;r.draw=false}
  io.to(r.id).emit('playerLeft');broadcast(r);
 }
 s.on('disconnect',reason=>{
  if(draining)return;
  for(const r of rooms.values()){
   const seat=player(r,s.id);
   if(!seat)continue;
   if(seat.resume && ['transport close','transport error','ping timeout','forced close'].includes(reason)){
    const oldId=s.id;
    seat.awayUntil=Date.now()+SEAT_HOLD_MS;
    seat.pending=setTimeout(()=>{
     if(rooms.get(r.id)===r && seat.id===oldId && r.players.includes(seat))leaveSeat(r,oldId);
    },SEAT_HOLD_MS).unref();
    broadcast(r);
   }else leaveSeat(r,s.id);
   return;
  }
 });
 const resume=s.handshake.auth?.seat;
 if(typeof resume==='string' && /^[a-f0-9]{64}$/.test(resume)){
  let restored=false;
  for(const r of rooms.values()){
   const seat=r.players.find(p=>(p.resume===resume||p.priorResume===resume) && p.uid===(s.data.uid||null));
   if(!seat)continue;
   const previous=io.sockets.sockets.get(seat.id);
   const tab=tabId(s.handshake.auth?.tab);
   // A second tab must ask before taking a seat that is still being played.
   if(previous&&previous!==s&&previous.connected&&seat.tab&&tab!==seat.tab&&s.handshake.auth?.takeover!==true){
    s.emit('seatConflict',{roomId:r.id});restored=true;break;
   }
   clearTimeout(seat.pending);
   delete seat.pending;
   delete seat.awayUntil;
   seat.tab=tab;
   seat.id=s.id;
   // Keep the presented key valid: the replacement can be lost on a weak link.
   seat.priorResume=resume;
   if(previous && previous!==s){previous.emit('seatTaken');previous.disconnect(true);}
   s.join(r.id);
   issueSeat(r,seat);
   s.emit('roomJoined',{roomId:r.id,game:r.game,slot:seat.slot,color:seat.color,symbol:seat.symbol});
   s.emit('roomHistory',r.messages);
   broadcast(r);
   restored=true;
   break;
  }
  if(!restored)s.emit('seatExpired');
 }
});
app.get('/api/hub',async(_q,s)=>{
 const roomList=[...rooms.values()].filter(r=>!r.reserved&&!r.vip).map(r=>({
  id:r.id,game:r.game,status:r.status,round:r.round,scores:r.scores,
  winner:r.winner,maxPlayers:MAX[r.game],
  players:r.players.map(p=>({id:p.id,name:p.name,slot:p.slot,color:p.color,isBot:!!p.isBot}))
 }));
 let leaders=[];
 if(firestore){
  try{
   const snap=await firestore.collection('players').orderBy('points','desc').limit(10).get();
   leaders=snap.docs.map(d=>{const x=d.data();return{name:x.username||'Player',score:x.points||0}});
  }catch(e){console.error('Leaderboard read failed:',e.message)}
 }
 if(!leaders.length){
  const leaderboard=Object.create(null);
  roomList.forEach(r=>r.players.forEach(p=>{leaderboard[p.name]=(leaderboard[p.name]||0)+(r.scores?.[p.slot]||0)}));
  leaders=Object.entries(leaderboard).map(([name,score])=>({name,score})).sort((a,b)=>b.score-a.score).slice(0,10);
 }
 s.json({onlinePlayers:io.engine.clientsCount,activeRooms:roomList.length,rooms:roomList,leaderboard:leaders,activity:activity.slice(0,12)});
});
const PORT=Number(process.env.PORT)||3000;server.listen(PORT,'0.0.0.0',()=>console.log('Game server listening on '+PORT));
process.once('SIGTERM',async()=>{
 // Freeze play first so no new result can start, then let saved results finish.
 draining=true;
 for(const room of rooms.values()){clearTimeout(room.advanceTimer);clearTimeout(room.clock);clearTimeout(room.shotTimer);clearTimeout(room.botTimer);}
 io.emit('serverRestarting');
 if(!await writes.flush())console.error('Shutdown timed out while saving results');
 hub.close();io.close(()=>server.close());
 setTimeout(()=>process.exit(0),3000).unref();
});
