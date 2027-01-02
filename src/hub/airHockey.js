'use strict';

const WIDTH = 1000;
const HEIGHT = 600;
const PADDLE_R = 48;
const PUCK_R = 17;
const GOAL_TOP = 205;
const GOAL_BOTTOM = 395;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

function create({ teams }) {
  const players = teams.flat();
  if (players.length !== 2 || new Set(players).size !== 2) {
    throw new Error('Air Hockey requires two different players');
  }
  return {
    players,
    paddles: [HEIGHT / 2, HEIGHT / 2],
    puck: { x: WIDTH / 2, y: HEIGHT / 2, vx: 390, vy: 155 },
    scores: [0, 0],
    lastAt: Date.now(),
    winnerUid: null,
    finished: false,
  };
}

function advance(state, now = Date.now()) {
  const elapsed = clamp((now - state.lastAt) / 1000, 0, 0.08);
  state.lastAt = now;
  if (state.finished || elapsed <= 0) return;
  const steps = Math.max(1, Math.ceil(elapsed / (1 / 120)));
  const dt = elapsed / steps;
  for (let i = 0; i < steps; i++) {
    const p = state.puck;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y < PUCK_R || p.y > HEIGHT - PUCK_R) {
      p.y = clamp(p.y, PUCK_R, HEIGHT - PUCK_R);
      p.vy *= -1;
    }
    for (let slot = 0; slot < 2; slot++) {
      const px = slot === 0 ? 95 : WIDTH - 95;
      const py = state.paddles[slot];
      const dx = p.x - px;
      const dy = p.y - py;
      const distance = Math.hypot(dx, dy);
      const min = PADDLE_R + PUCK_R;
      if (distance > 0 && distance < min && (slot === 0 ? p.vx < 0 : p.vx > 0)) {
        const nx = dx / distance;
        const ny = dy / distance;
        const speed = Math.min(760, Math.hypot(p.vx, p.vy) * 1.035 + 8);
        p.x = px + nx * min;
        p.y = py + ny * min;
        const dot = p.vx * nx + p.vy * ny;
        p.vx = (p.vx - 2 * dot * nx) * 1.035;
        p.vy = (p.vy - 2 * dot * ny) * 1.035;
        const magnitude = Math.hypot(p.vx, p.vy) || 1;
        p.vx = (p.vx / magnitude) * speed;
        p.vy = (p.vy / magnitude) * speed;
      }
    }
    if (p.x < PUCK_R && (p.y < GOAL_TOP || p.y > GOAL_BOTTOM)) {
      p.x = PUCK_R;
      p.vx = Math.abs(p.vx);
    }
    if (p.x > WIDTH - PUCK_R && (p.y < GOAL_TOP || p.y > GOAL_BOTTOM)) {
      p.x = WIDTH - PUCK_R;
      p.vx = -Math.abs(p.vx);
    }
    const scorer = p.x < -PUCK_R ? 1 : p.x > WIDTH + PUCK_R ? 0 : -1;
    if (scorer !== -1) {
      state.scores[scorer]++;
      if (state.scores[scorer] >= 7) {
        state.finished = true;
        state.winnerUid = state.players[scorer];
      } else {
        state.puck = {
          x: WIDTH / 2,
          y: HEIGHT / 2,
          vx: scorer === 0 ? -390 : 390,
          vy: (state.scores[scorer] % 2 ? -1 : 1) * 155,
        };
      }
      return;
    }
  }
}

function input(state, uid, action) {
  const slot = state.players.indexOf(uid);
  if (slot < 0 || state.finished) throw new Error('Match input not allowed');
  if (!action || !Number.isFinite(action.y)) throw new Error('Invalid paddle position');
  advance(state);
  state.paddles[slot] = clamp(action.y, PADDLE_R, HEIGHT - PADDLE_R);
}

function snapshot(state, uid) {
  if (!state.players.includes(uid)) throw new Error('Session access required');
  advance(state);
  return {
    width: WIDTH,
    height: HEIGHT,
    players: state.players,
    you: state.players.indexOf(uid),
    paddles: [...state.paddles],
    puck: { ...state.puck },
    scores: [...state.scores],
    finished: state.finished,
    winnerUid: state.winnerUid,
  };
}

function outcome(state) {
  return state.finished ? { winnerUid: state.winnerUid } : null;
}

function dispose() {}

module.exports = { create, input, snapshot, outcome, dispose, advance };
