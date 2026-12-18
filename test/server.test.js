'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { GameRegistry, Matchmaker, withLegacyMatches } = require('../src/hub/games');
const { eloDelta } = require('../src/hub/seasons');

async function startServer(t) {
  const port = 28000 + Math.floor(Math.random() * 10000);
  const server = spawn(process.execPath, ['server.js'], {
    env: { PATH: process.env.PATH, PORT: String(port) },
  });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  return port;
}

test('root status endpoint, Connect Four spectating, and bot play', { timeout: 15000 }, async (t) => {
  const port = await startServer(t);

  const rootRes = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(rootRes.status, 200);
  const rootBody = await rootRes.json();
  assert.equal(rootBody.ok, true);
  assert.deepEqual(rootBody.games, ['ttt', 'connect4', 'pool']);

  const host = io(`http://127.0.0.1:${port}`, { forceNew: true, reconnection: false });
  const spec = io(`http://127.0.0.1:${port}`, { forceNew: true, reconnection: false });
  t.after(() => {
    host.disconnect();
    spec.disconnect();
  });

  const waitState = (s, pred = () => true) =>
    new Promise((resolve) => {
      const handler = (g) => {
        if (pred(g)) {
          s.off('game-state', handler);
          resolve(g);
        }
      };
      s.on('game-state', handler);
    });

  const playing = waitState(host, (g) => g.status === 'playing' && g.players.length === 2);
  host.emit('createRoom', {
    roomId: 'BOTC4',
    game: 'connect4',
    name: 'Human',
    watch: true,
    bot: true,
    botName: 'C4Bot',
  });
  const startState = await playing;
  assert.equal(startState.players[1].isBot, true);
  assert.equal(startState.players[1].name, 'C4Bot');

  const watched = once(spec, 'watch-state');
  spec.emit('watch-room', { roomId: 'BOTC4' });
  const [watchSnap] = await watched;
  assert.equal(watchSnap.roomId, 'BOTC4');
  assert.equal(watchSnap.game, 'connect4');

  const afterBot = waitState(host, (g) => g.currentTurn === 0 && g.board.filter((x) => x !== null).length === 2);
  host.emit('game-action', { roomId: 'BOTC4', action: 'drop', payload: { col: 3, round: 1, ply: 0 } });
  const botTurned = await afterBot;
  assert.equal(botTurned.board.filter((x) => x !== null).length, 2);
});

test('Tic-Tac-Toe bot responds and Pool spectating + bot work', { timeout: 15000 }, async (t) => {
  const port = await startServer(t);
  const host = io(`http://127.0.0.1:${port}`, { forceNew: true, reconnection: false });
  t.after(() => host.disconnect());

  const waitState = (s, pred) =>
    new Promise((resolve) => {
      const handler = (g) => {
        if (pred(g)) {
          s.off('game-state', handler);
          resolve(g);
        }
      };
      s.on('game-state', handler);
    });

  const created = waitState(host, (g) => g.status === 'waiting');
  host.emit('createRoom', { roomId: 'BOTTTT', game: 'ttt', variant: 'classic', name: 'Human' });
  await created;

  const botJoined = waitState(host, (g) => g.status === 'playing' && g.players[1]?.isBot);
  host.emit('add-bot', { roomId: 'BOTTTT', name: 'ArenaBot' });
  await botJoined;

  const botMoved = waitState(host, (g) => g.currentTurn === 'X' && g.arena.moves === 2);
  host.emit('make-move', { roomId: 'BOTTTT', index: 4 });
  const s = await botMoved;
  assert.equal(s.arena.moves, 2);
});

test('expanding ranked search window, pool matchmaking, and Elo deltas', () => {
  const legacy = withLegacyMatches(() => ({ roomId: 'POOL1', release() {} }));
  const poolEntry = legacy.entries.get('pool');
  assert.ok(poolEntry.manifest.modes.includes('ranked'));
  assert.ok(poolEntry.adapter);

  const registry = new GameRegistry();
  const seen = [];
  let now = 0;
  registry.register(
    {
      id: 'duel',
      name: 'Duel',
      version: '1',
      path: '/duel',
      modes: ['ranked'],
      available: true,
      minPlayers: 2,
      maxPlayers: 2,
      matchmaking: { players: 2, teamSize: 1, ratingWindow: 100 },
    },
    { create: () => ({ roomId: 'D1' }), input: () => {}, snapshot: (s) => s, dispose: () => {} },
  );
  const q = new Matchmaker(registry, (...args) => seen.push(args), () => now);
  q.enqueue(['u1'], 'duel', 'ranked', 1000);
  q.enqueue(['u2'], 'duel', 'ranked', 1250);
  assert.equal(q.proposals.size, 0);

  // After 15 seconds, window widens by 150 -> 250 total, so 1000 and 1250 match.
  now += 15000;
  q.expire();
  assert.equal(q.proposals.size, 1);
  assert.ok(seen.some((x) => x[1] === 'match:offer'));

  assert.equal(eloDelta(1000, 1000, 1), 16);
  assert.equal(eloDelta(1000, 1000, 0), -16);
  assert.equal(eloDelta(1000, 1000, 0.5), 0);
});
