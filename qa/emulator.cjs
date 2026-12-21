'use strict';
const assert = require('node:assert/strict'),
  { io } = require('socket.io-client'),
  { randomUUID } = require('node:crypto');
const { EVENTS: E } = require('../src/hub/protocol');
const base = 'http://127.0.0.1:5000',
  clients = [];
async function connect(token, namespace = '/hub', seat = null, setup = null) {
  const socket = io(base + namespace, {
    forceNew: true,
    transports: ['websocket'],
    auth: { token, ...(namespace === '/' ? { recoverSeat: true } : {}), ...(seat ? { seat } : {}) },
    reconnection: false,
  });
  clients.push(socket);
  setup?.(socket);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}
async function account() {
  const key = randomUUID().replaceAll('-', '').slice(0, 15);
  const response = await fetch(
    'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: key + '@example.test',
        password: randomUUID(),
        returnSecureToken: true,
      }),
    },
  );
  const { idToken, localId } = await response.json();
  assert.ok(idToken);
  const socket = await connect(idToken);
  const call = async (event, data = {}) => {
    const reply = await socket.timeout(10000).emitWithAck(event, data);
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  };
  const seeded = await call('profile:get');
  assert.equal(seeded.discoverable, true);
  assert.ok(seeded.handle);
  await call('profile:save', {
    handle: key,
    showPresence: true,
    status: 'available',
    discoverable: true,
  });
  return { key, token: idToken, uid: localId, socket, call };
}
async function run() {
  await assert.rejects(connect('invalid'));
  const [a, b, c] = await Promise.all([account(), account(), account()]);
  await assert.rejects(a.call('admin:overview'));
  await assert.rejects(a.call('hub:health'));
  assert.equal((await a.call('social:search', { query: b.key }))[0].uid, b.uid);
  await a.call('social:change', { target: b.uid, verb: 'request' });
  const incomingNotifications = await b.call('notifications:list');
  const friendRequestNotice = incomingNotifications.find(
    (item) => item.type === 'friend-request' && item.from === a.uid,
  );
  assert.ok(friendRequestNotice, 'recipient should receive a friend request notification');
  assert.equal(friendRequestNotice.readAt, null);
  await b.call('notifications:read', { ids: [friendRequestNotice.id] });
  const readNotice = (await b.call('notifications:list')).find(
    (item) => item.id === friendRequestNotice.id,
  );
  assert.ok(readNotice.readAt, 'recipient can mark the request notification as read');
  await assert.rejects(
    a.call('social:change', { target: b.uid, verb: 'accept' }),
  );
  await b.call('social:change', { target: a.uid, verb: 'accept' });
  assert.ok((await a.call('notifications:list')).some(
    (item) => item.type === 'friend-accept' && item.from === b.uid,
  ));
  assert.deepEqual(await a.call('social:search', { query: b.key }), []);
  await a.call('dm:send', {
    target: b.uid,
    text: 'Hello',
    requestId: 'repeat-test',
    uid: c.uid,
  });
  await a.call('dm:send', {
    target: b.uid,
    text: 'Hello',
    requestId: 'repeat-test',
  });
  const history = await b.call('dm:history', { target: a.uid });
  assert.equal(history.length, 1);
  assert.equal(history[0].uid, a.uid);
  await assert.rejects(c.call('dm:history', { target: a.uid }));
  await a.call(E.CREATE_ROOM, {
    name: 'Private party',
    private: true,
    capacity: 2,
  });
  const { room } = await a.call(E.SNAPSHOT);
  assert.ok(room.code);
  assert.ok(!(await c.call(E.SNAPSHOT)).rooms.some((r) => r.id === room.id));
  await assert.rejects(c.call(E.JOIN_ROOM, { id: room.id }));
  await b.call(E.JOIN_ROOM, { code: room.code });
  await b.call(E.READY, { ready: true });
  await b.call(E.CHAT, { text: 'Room hello', uid: a.uid });
  assert.equal((await a.call(E.SNAPSHOT)).room.messages[0].uid, b.uid);
  await assert.rejects(b.call('hub:lock', { locked: true }));
  await assert.rejects(c.call('voice:join'));
  await a.call('voice:join');
  await b.call('voice:join');
  const signal = new Promise((resolve) =>
    b.socket.once('voice:signal', resolve),
  );
  await a.call('voice:signal', {
    to: b.socket.id,
    data: { type: 'ice', candidate: {} },
  });
  assert.equal((await signal).from, a.socket.id);
  await assert.rejects(
    c.call('voice:signal', { to: b.socket.id, data: { type: 'ice' } }),
  );
  a.socket.disconnect();
  const again = await connect(a.token);
  const snap = await again.timeout(5000).emitWithAck(E.SNAPSHOT, {});
  assert.equal(snap.value.room.id, room.id);
  await again.timeout(5000).emitWithAck(E.LEAVE_ROOM, {});
  assert.equal((await b.call(E.SNAPSHOT)).room.host, b.uid);
  await b.call('social:change', { target: a.uid, verb: 'block' });
  await assert.rejects(
    b.call('dm:send', {
      target: a.uid,
      text: 'blocked',
      requestId: 'blocked-test',
    }),
  );
  const path =
    'http://127.0.0.1:8080/v1/projects/demo-gamehub/databases/(default)/documents/';
  for (const collection of ['hubEdges', 'hubProfiles', 'players/' + b.uid]) {
    const r = await fetch(path + collection, {
      headers: { Authorization: 'Bearer ' + a.token },
    });
    assert.equal(r.status, 403);
  }
  const mine = await account(),
    other = await account();
  const wait = (s, event, predicate = () => true) =>
    new Promise((resolve, reject) => {
      const handle = (data) => {
        if (predicate(data)) {
          clearTimeout(timer);
          s.off(event, handle);
          resolve(data);
        }
      };
      const timer = setTimeout(() => {
        s.off(event, handle);
        reject(Error('Timed out: ' + event));
      }, 6000);
      s.on(event, handle);
    });
  await mine.call('social:change',{target:other.uid,verb:'request'});
  await other.call('social:change',{target:mine.uid,verb:'accept'});
  const invite = wait(other.socket, 'xo:invite');
  await mine.call('dm:send',{target:other.uid,text:'Join my X and O game! Room QA1234',requestId:'test-xo-invite'});
  assert.equal((await invite).code,'QA1234');
  assert.equal((await other.call('dm:history',{target:mine.uid}))[0].text,'Join my X and O game! Room QA1234');
  const offered = wait(mine.socket, 'match:offer');
  await mine.call('match:queue', { game: 'ttt', mode: 'ranked' });
  await other.call('match:queue', { game: 'ttt', mode: 'ranked' });
  const offer = await offered;
  const started = wait(mine.socket, 'match:start');
  await mine.call('match:accept', { id: offer.id });
  await other.call('match:accept', { id: offer.id });
  const match = await started;
  assert.equal(match.path, '/tictactoeonline');
  let gameA = await connect(mine.token, '/'),
    gameB = await connect(other.token, '/'),
    gameASeat = null;
  for (const [socket, name] of [
    [gameA, 'One'],
    [gameB, 'Two'],
  ]) {
    const seatKey = new Promise((resolve) => socket.once('seatKey', resolve));
    const joined = wait(socket, 'roomJoined');
    socket.emit('joinRoom', { game: 'ttt', roomId: match.roomId, name });
    await joined;
    const key = await seatKey;
    if (name === 'One') gameASeat = key;
  }
  assert.ok(gameASeat, 'the first player should receive a reconnect seat key');

  // Apply the first move, deliberately close the transport before relying on
  // its acknowledgement, then resume the same seat and retry the same ID.
  const recoveredMoveId = randomUUID();
  const firstApplied = wait(gameA, 'game-state', (state) => state.board[0] === 'X');
  gameA.emit('make-move', {
    roomId: match.roomId,
    index: 0,
    round: 1,
    ply: 0,
    moveId: recoveredMoveId,
  }, () => {});
  await firstApplied;
  const oldGameA = gameA;
  const disconnected = new Promise((resolve) => oldGameA.once('disconnect', resolve));
  oldGameA.io.engine.close();
  await disconnected;

  let restoredRoom, restoredState;
  gameA = await connect(mine.token, '/', gameASeat, (socket) => {
    restoredRoom = wait(socket, 'roomJoined');
    restoredState = wait(socket, 'game-state', (state) => state.board[0] === 'X');
  });
  await restoredRoom;
  const duplicateAck = await gameA.timeout(5000).emitWithAck('make-move', {
    roomId: match.roomId,
    index: 0,
    round: 1,
    ply: 0,
    moveId: recoveredMoveId,
  });
  assert.equal(duplicateAck.ok, true);
  assert.equal(duplicateAck.duplicate, true);
  assert.equal((await restoredState).board.filter((value) => value === 'X').length, 1);

  const staleSnapshot = wait(gameB, 'game-state', (state) => state.board[0] === 'X');
  const staleReply = await gameB.timeout(5000).emitWithAck('make-move', {
    roomId: match.roomId,
    index: 3,
    round: 0,
    ply: 1,
    moveId: randomUUID(),
  });
  assert.equal(staleReply.ok, false);
  assert.equal(staleReply.error, 'MOVE_REJECTED');
  assert.equal((await staleSnapshot).board[3], null);

  for (const [socket, index, ply] of [
    [gameB, 3, 1],
    [gameA, 1, 2],
    [gameB, 4, 3],
    [gameA, 2, 4],
  ]) {
    const update = wait(socket, 'game-state', (state) => !!state.board[index]);
    const reply = await socket.timeout(5000).emitWithAck('make-move', {
      roomId: match.roomId,
      index,
      round: 1,
      ply,
      moveId: randomUUID(),
    });
    assert.equal(reply.ok, true);
    const state = await update;
    if (index === 2) assert.equal(state.winner, 0);
  }
  console.log('X and O accepted move, disconnect recovery and duplicate acknowledgement passed');
  for(let i=0;i<20;i++){
    if((await mine.call('season:me',{game:'ttt'})).points===3)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const friends = await other.call('season:friends',{game:'ttt'});
  assert.equal(friends.leaders.length,2);
  assert.equal(friends.leaders[0].points,3);
  assert.equal(friends.leaders[0].you,false);
  assert.equal((await mine.call('season:leaderboard',{game:'ttt'})).leaders[0].wins,1);
  assert.ok((await mine.call('leaderboard:global')).some(p=>p.you && p.points>=3));
  console.log('X and O invite, ranked result, friend standings and global leaderboard passed');
  const { initializeApp } = require('firebase-admin/app'),
    { getAuth } = require('firebase-admin/auth'),
    { getFirestore } = require('firebase-admin/firestore');
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
  const app = initializeApp({ projectId: 'demo-gamehub' }),
    db = getFirestore(app),
    auth = getAuth(app);
  await auth.setCustomUserClaims(c.uid, { admin: true });
  const adminToken = await auth.createCustomToken(c.uid, { admin: true });
  const exchanged = await fetch(
    'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: adminToken, returnSecureToken: true }),
    },
  );
  const admin = await connect((await exchanged.json()).idToken);
  const adminCall = async (event, data = {}) => {
    const reply = await admin.timeout(8000).emitWithAck(event, data);
    assert.ok(reply.ok, reply.error);
    return reply.value;
  };
  assert.ok((await adminCall('admin:overview')).users.length >= 3);
  await adminCall('admin:maintenance', { enabled: true });
  await assert.rejects(mine.call('profile:get'));
  await adminCall('admin:maintenance', { enabled: false });
  const accountToSuspend = await account();
  await adminCall('admin:account', {
    target: accountToSuspend.uid,
    status: 'suspended',
  });
  await assert.rejects(connect(accountToSuspend.token));
  for (const person of [mine, other]) {
    await person.call('social:change', { target: c.uid, verb: 'request' });
    await c.call('social:change', { target: person.uid, verb: 'accept' });
  }
  const group = await c.call('group:create', {
    name: 'Group',
    members: [mine.uid, other.uid],
  });
  await mine.call('group:send', {
    id: group,
    text: 'Group hello',
    requestId: 'group-qa-test',
  });
  assert.equal(
    (await other.call('group:history', { id: group }))[0].text,
    'Group hello',
  );
  await assert.rejects(b.call('group:history', { id: group }));
  const subject = await account();
  await subject.call('account:delete', { confirmation: 'DELETE' });
  for (let i = 0; i < 50; i++) {
    if (!(await db.collection('hubDeletionJobs').doc(subject.uid).get()).exists)
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(
    (await db.collection('hubProfiles').doc(subject.uid).get()).exists,
    false,
  );
  await assert.rejects(auth.getUser(subject.uid), {
    code: 'auth/user-not-found',
  });
  gameA.disconnect();
  gameB.disconnect();
  admin.disconnect();
  mine.socket.disconnect();
  other.socket.disconnect();
  const batch = [again, b.socket, c.socket];
  for (const total of [5, 15, 30]) {
    while (batch.length < total) {
      const users = await Promise.all(
        Array.from({ length: Math.min(4, total - batch.length) }, () =>
          account(),
        ),
      );
      batch.push(...users.map((p) => p.socket));
    }
    const times = await Promise.all(
      batch.map(async (s) => {
        const before = performance.now();
        const reply = await s.timeout(5000).emitWithAck('hub:ping', {});
        assert.ok(reply.ok);
        return performance.now() - before;
      }),
    );
    console.log(
      total +
        ' concurrent loopback connections, ping p95 ' +
        times.sort((x, y) => x - y)[Math.ceil(total * 0.95) - 1].toFixed(1) +
        'ms',
    );
  }
  console.log(
    'Authenticated social, message privacy, notifications state, rooms, signaling, reconnection, identity, roles and rules passed',
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => clients.forEach((c) => c.disconnect()));
