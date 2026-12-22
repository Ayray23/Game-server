const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io } = require('socket.io-client');

const URL = 'http://127.0.0.1:5077';
const next = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout ' + event)), 5000);
  socket.once(event, (value) => { clearTimeout(timer); resolve(value); });
});
const client = (seat) => io(URL, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { recoverSeat: true, seat } });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a seat is recoverable when the replacement key is lost in transit', async (t) => {
  const server = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, PORT: '5077' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const sockets = [];
  t.after(() => { sockets.forEach((s) => s.close()); server.kill(); });
  await new Promise((resolve) => server.stdout.once('data', resolve));
  const open = (seat) => { const s = client(seat); sockets.push(s); return s; };

  const a = open(), b = open();
  await Promise.all([next(a, 'connect'), next(b, 'connect')]);
  const keyed = next(a, 'seatKey');
  a.emit('createRoom', { roomId: 'RESUME1', name: 'A', game: 'ttt' });
  const original = await keyed;
  const joined = next(b, 'roomJoined');
  b.emit('joinRoom', { roomId: 'RESUME1', name: 'B', game: 'ttt' });
  await joined;

  a.io.engine.close();
  await pause(150);
  const second = open(original);
  await next(second, 'roomJoined');
  second.io.engine.close();
  await pause(150);

  const third = open(original); // never stored the replacement key
  const result = await Promise.race([
    next(third, 'roomJoined').then(() => 'restored'),
    next(third, 'seatExpired').then(() => 'expired'),
  ]);
  assert.equal(result, 'restored');
});
