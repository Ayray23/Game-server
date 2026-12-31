'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const game = require('../src/hub/airHockey');

test('Air Hockey validates two unique players and bounds paddle input', () => {
  assert.throws(() => game.create({ teams: [['a', 'a']] }));
  const state = game.create({ teams: [['a'], ['b']] });
  game.input(state, 'a', { y: -100 });
  assert.equal(state.paddles[0], 48);
  game.input(state, 'b', { y: 9999 });
  assert.equal(state.paddles[1], 552);
  assert.throws(() => game.input(state, 'outsider', { y: 200 }));
  assert.throws(() => game.input(state, 'a', { y: '200' }));
});

test('Air Hockey snapshots are private to participants and preserve scores', () => {
  const state = game.create({ teams: [['a'], ['b']] });
  state.scores = [3, 2];
  assert.deepEqual(game.snapshot(state, 'a').scores, [3, 2]);
  assert.equal(game.snapshot(state, 'b').you, 1);
  assert.throws(() => game.snapshot(state, 'outsider'));
});

test('Air Hockey awards the match to the first player to seven', () => {
  const state = game.create({ teams: [['a'], ['b']] });
  state.scores[0] = 6;
  state.puck = { x: 1008, y: 300, vx: 500, vy: 0 };
  state.lastAt = Date.now() - 100;
  game.advance(state);
  assert.equal(state.finished, true);
  assert.equal(state.winnerUid, 'a');
  assert.deepEqual(game.outcome(state), { winnerUid: 'a' });
});
