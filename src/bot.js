'use strict';

const arena = require('./arena');
const connect4 = require('./connect4');
const billiards = require('./pool.mjs');

function pickTttMove(state) {
  const legal = [];
  for (let i = 0; i < state.board.length; i++) {
    if (arena.legal(state, i)) legal.push(i);
  }
  if (!legal.length) return null;

  const me = state.turn;
  const foe = me === 'X' ? 'O' : 'X';

  // 1. Win immediately if possible
  for (const idx of legal) {
    const next = arena.play(state, idx, 'place');
    if (next?.result === me) return { index: idx, action: 'place' };
  }

  // 2. Block opponent's immediate win (for classic, vanishing, blitz, power, infinity)
  if (state.mode !== 'ultimate') {
    const oppState = { ...state, turn: foe };
    for (const idx of legal) {
      const next = arena.play(oppState, idx, 'place');
      if (next?.result === foe) return { index: idx, action: 'place' };
    }
  } else {
    // Prefer winning a mini-board or avoiding sending opponent to an open winning board
    for (const idx of legal) {
      const m = Math.floor(idx / 9);
      const next = arena.play(state, idx, 'place');
      if (next?.won[m] === me) return { index: idx, action: 'place' };
    }
  }

  // 3. In power mode, consider blocking opponent's winning line if we still have our power
  if (state.mode === 'power' && !state.used[me]) {
    const oppState = { ...state, turn: foe };
    for (const idx of legal) {
      const next = arena.play(oppState, idx, 'place');
      if (next?.result === foe) return { index: idx, action: 'block' };
    }
  }

  // 4. Center heuristic
  const center = Math.floor(state.board.length / 2);
  if (legal.includes(center)) return { index: center, action: 'place' };

  // 5. Ultimate mini-board center or classic corners
  if (state.mode === 'classic' || state.mode === 'blitz' || state.mode === 'power') {
    for (const corner of [0, 2, 6, 8]) {
      if (legal.includes(corner)) return { index: corner, action: 'place' };
    }
  }

  const pick = legal[Math.floor(Math.random() * legal.length)];
  return { index: pick, action: 'place' };
}

function pickConnect4Col(board, slot) {
  const legal = connect4.legalCols(board);
  if (!legal.length) return null;
  const foe = 1 - slot;

  // 1. Win immediately
  for (const col of legal) {
    if (connect4.drop(board, col, slot)?.win) return col;
  }

  // 2. Block opponent's immediate win
  for (const col of legal) {
    if (connect4.drop(board, col, foe)?.win) return col;
  }

  // 3. Avoid moves that give opponent an immediate win above
  const safe = legal.filter((col) => {
    const after = connect4.drop(board, col, slot);
    return !after || !connect4.drop(after.board, col, foe)?.win;
  });
  const pool = safe.length ? safe : legal;

  // 4. Center-first preference
  for (const preferred of [3, 2, 4, 1, 5, 0, 6]) {
    if (pool.includes(preferred)) return preferred;
  }
  return pool[0];
}

function pickPoolShot(poolState, round) {
  const shot = billiards.computer(poolState);
  if (!shot) return null;
  return {
    angle: shot.angle,
    power: shot.power,
    spin: 0,
    cue: poolState.hand ? shot.cue : null,
    round,
    seq: poolState.seq,
  };
}

module.exports = { pickTttMove, pickConnect4Col, pickPoolShot };
