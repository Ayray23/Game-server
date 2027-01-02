const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io } = require('socket.io-client');
const { seatHoldMs, createWriteTracker } = require('../src/lifecycle');
const { Rooms } = require('../src/hub/rooms');

const next = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout ' + event)), 6000);
  socket.once(event, (value) => { clearTimeout(timer); resolve(value); });
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(t, port, env = {}) {
  const server = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const sockets = [];
  t.after(() => { sockets.forEach((s) => s.close()); server.kill('SIGKILL'); });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  const open = (auth = {}) => {
    const socket = io('http://127.0.0.1:' + port, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { recoverSeat: true, ...auth } });
    sockets.push(socket);
    return socket;
  };
  const match = async () => {
    const a = open({ tab: 'tab-aaaaaaaa' }), b = open({ tab: 'tab-bbbbbbbb' });
    await Promise.all([next(a, 'connect'), next(b, 'connect')]);
    const keyed = next(a, 'seatKey');
    a.emit('createRoom', { roomId: 'LIFE1', name: 'A', game: 'ttt' });
    const seat = await keyed;
    const joined = next(b, 'roomJoined');
    b.emit('joinRoom', { roomId: 'LIFE1', name: 'B', game: 'ttt' });
    await joined;
    return { a, b, seat };
  };
  return { server, open, match };
}

test('the seat hold is configurable within safe limits', () => {
  assert.equal(seatHoldMs(undefined), 60000);
  assert.equal(seatHoldMs('abc'), 60000);
  assert.equal(seatHoldMs('90'), 90000);
  assert.equal(seatHoldMs('1'), 15000);
  assert.equal(seatHoldMs('9999'), 300000);
});

test('shutdown waits for result writes, but not forever', async () => {
  const writes = createWriteTracker();
  let saved = false;
  writes.track(pause(40).then(() => { saved = true; }));
  assert.equal(await writes.flush(1000), true);
  assert.equal(saved, true);
  writes.track(new Promise(() => {}));
  assert.equal(await writes.flush(20), false);
});

test('a retried party message is posted once', () => {
  const rooms = new Rooms();
  const room = rooms.create('u1', 'One', { name: 'Party' });
  rooms.chat('u1', 'hello', 'request-0001');
  assert.equal(rooms.chat('u1', 'hello', 'request-0001'), null);
  assert.equal(room.messages.length, 1);
  assert.equal(JSON.stringify(room).includes('request-0001'), false);
});

test('a second tab cannot take a live seat without asking', async (t) => {
  const { open, match } = await start(t, 5081);
  const { a, seat } = await match();
  const copy = open({ seat, tab: 'tab-cccccccc' });
  await next(copy, 'seatConflict');
  assert.equal(a.connected, true);
  const taken = next(a, 'seatTaken');
  const chosen = open({ seat, tab: 'tab-cccccccc', takeover: true });
  await next(chosen, 'roomJoined');
  await taken;
});

test('the same tab reconnecting over a stale socket is not a conflict', async (t) => {
  const { open, match } = await start(t, 5082);
  const { seat } = await match();
  await next(open({ seat, tab: 'tab-aaaaaaaa' }), 'roomJoined');
});

test('the opponent is told how long a dropped seat is held', async (t) => {
  const { match } = await start(t, 5083, { SEAT_HOLD_SECONDS: '90' });
  const { a, b } = await match();
  // Skip the state still in flight from the join.
  const held = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no hold notice')), 6000);
    b.on('game-state', (state) => {
      if (state.players[0].awayMs == null) return;
      clearTimeout(timer);
      resolve(state.players[0].awayMs);
    });
  });
  a.io.engine.close();
  const away = await held;
  assert.ok(away > 85000 && away <= 90000, String(away));
});

test('a restart warns players, refuses moves and exits cleanly', async (t) => {
  const { server, match } = await start(t, 5084);
  const { a } = await match();
  const warned = next(a, 'serverRestarting');
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await warned;
  assert.equal(await exited, 0);
});
