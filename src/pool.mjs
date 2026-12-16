export const R = 1.42,
  pockets = [
    [-50, -25],
    [0, -25],
    [50, -25],
    [50, 25],
    [0, 25],
    [-50, 25],
  ];
export const group = (i) =>
  i === 8 ? "Eight" : i > 8 ? "Stripes" : i ? "Solids" : "Cue";
export function rack(turn = 0) {
  const balls = [[-25, 0]],
    order = [1, 10, 3, 5, 8, 12, 14, 4, 11, 7, 6, 15, 2, 13, 9];
  let k = 0;
  for (let i = 0; i < 5; i++)
    for (let j = 0; j <= i; j++)
      balls[order[k++]] = [24 + i * R * 1.736, (2 * j - i) * R * 1.002];
  return {
    balls,
    turn,
    groups: [null, null],
    hand: false,
    seq: 0,
    note: "Break the rack",
    winner: null,
  };
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function place(balls, p) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    Math.abs(p[0]) < 50 - R &&
    Math.abs(p[1]) < 25 - R &&
    balls.every((b, i) => !i || !b || dist(b, p) > 2 * R) &&
    pockets.every((h) => dist(p, h) > 3.2)
  );
}
function free(balls, x) {
  for (let d = 0; d < 49; d += 3)
    for (const sign of [1, -1])
      for (let y = -21; y <= 21; y += 3) {
        const p = [x + sign * d, y === -21 ? 0 : y <= 0 ? y - 3 : y];
        if (place(balls, p) && (!balls[0] || dist(balls[0], p) > 2 * R))
          return p;
      }
}
export function targets(g) {
  const team = g.groups[g.turn];
  const legal = g.balls.flatMap((p, i) =>
    p && i && i !== 8 && (!team || group(i) === team) ? [i] : [],
  );
  return legal.length ? legal : [8];
}
export function settle(g, balls, first, potted, rail) {
  const t = g.turn,
    other = 1 - t,
    groups = g.groups.slice(),
    legal = targets(g);
  const foul = !balls[0]
    ? "Scratch"
    : !first
      ? "No contact"
      : !legal.includes(first)
        ? "Wrong ball first"
        : !rail && !potted.length
          ? "No cushion"
          : null;
  let winner = null;
  if (potted.includes(8)) {
    if (!g.seq) balls[8] = free(balls, 24);
    else winner = !foul && legal.includes(8) ? t : other;
  }
  const object = potted.find((i) => i && i !== 8);
  if (!foul && !groups[t] && object) {
    groups[t] = group(object);
    groups[other] = group(object) === "Solids" ? "Stripes" : "Solids";
  }
  const keep = !foul && potted.some((i) => i && group(i) === groups[t]);
  if (!balls[0] || (foul && !place(balls, balls[0])))
    balls[0] = free(balls, -25);
  const note =
    winner !== null
      ? winner === t
        ? "Eight sunk"
        : "Illegal eight"
      : foul
        ? foul + " · ball in hand"
        : keep
          ? "Pocketed · shoot again"
          : "Turn passes";
  return {
    balls,
    groups,
    turn: keep ? t : other,
    hand: !!foul,
    seq: g.seq + 1,
    note,
    winner,
  };
}
export function simulate(g, shot, animate = false) {
  const { angle, power, spin = 0, cue } = shot || {};
  if (
    g.winner !== null ||
    ![angle, power, spin].every(Number.isFinite) ||
    Math.abs(angle) > 7 ||
    power < 0.05 ||
    power > 1 ||
    Math.abs(spin) > 1 ||
    (g.hand && !place(g.balls, cue))
  )
    return null;
  const b = g.balls.map((p) => p && [...p]),
    v = b.map(() => [0, 0]),
    potted = [],
    frames = [],
    events = [];
  if (g.hand) b[0] = cue.slice();
  const dx = Math.cos(angle),
    dy = Math.sin(angle),
    speed = power * 148;
  v[0] = [dx * speed, dy * speed];
  let first = 0,
    rail = false,
    tick = 0;
  let count = 0;
  const snapshot = () => {
    count++;
    if (animate) frames.push(b.map((p) => p && p.slice()));
  };
  const sound = (type, volume) => {
    if (animate && volume > 3)
      events.push([tick / 180, type, Math.min(1, volume / 85)]);
  };
  snapshot();
  for (tick = 1; tick <= 1440; tick++) {
    let moving = false;
    for (let i = 0; i < 16; i++) {
      const p = b[i],
        u = v[i];
      if (!p || (!u[0] && !u[1])) continue;
      moving = true;
      p[0] += u[0] / 180;
      p[1] += u[1] / 180;
      if (
        Math.abs(p[1]) > 21.6 &&
        pockets.some((h) => dist(p, h) < (h[0] ? 3.35 : 2.95))
      ) {
        b[i] = null;
        potted.push(i);
        sound("pot", 70);
        continue;
      }
      for (let a = 0; a < 2; a++) {
        const edge = (a ? 25 : 50) - R;
        if (Math.abs(p[a]) > edge) {
          p[a] = Math.sign(p[a]) * edge;
          if (p[a] * u[a] > 0) {
            sound("rail", Math.abs(u[a]));
            u[a] *= -0.81;
            if (first) rail = true;
          }
        }
      }
      const s = Math.hypot(...u),
        factor = Math.max(0, 1 - (14 + 0.22 * s) / 180 / s);
      u[0] *= factor;
      u[1] *= factor;
    }
    for (let i = 0; i < 16; i++)
      if (b[i])
        for (let j = i + 1; j < 16; j++)
          if (b[j]) {
            const x = b[j][0] - b[i][0],
              y = b[j][1] - b[i][1],
              d2 = x * x + y * y;
            if (d2 >= 4 * R * R || !d2) continue;
            const d = Math.sqrt(d2),
              nx = x / d,
              ny = y / d,
              overlap = (2 * R - d) * 0.501;
            const impulse =
              ((v[i][0] - v[j][0]) * nx + (v[i][1] - v[j][1]) * ny) * 0.982;
            for (const [a, n] of [
              [0, nx],
              [1, ny],
            ]) {
              b[i][a] -= overlap * n;
              b[j][a] += overlap * n;
              if (impulse > 0) {
                v[i][a] -= impulse * n;
                v[j][a] += impulse * n;
              }
            }
            if (impulse > 0) {
              sound("hit", impulse);
              if (!i && !first) {
                first = j;
                v[0][0] += dx * spin * impulse * 0.36;
                v[0][1] += dy * spin * impulse * 0.36;
              }
            }
          }
    if (tick % 3 === 0) snapshot();
    if (!moving) break;
  }
  snapshot();
  return {
    state: settle(g, b, first, potted, rail),
    frames,
    events,
    duration: Math.round(((count - 1) * 1000) / 60),
  };
}
export function computer(g) {
  const cue = g.balls[0];
  if (!g.seq) return { angle: 0.006, power: 0.96, cue };
  const options = [];
  function clear(a, b, id) {
    const x = b[0] - a[0],
      y = b[1] - a[1];
    return g.balls.every((p, i) => {
      if (!p || !i || i === id) return true;
      const t = Math.max(
        0,
        Math.min(
          1,
          ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1),
        ),
      );
      return dist(p, [a[0] + x * t, a[1] + y * t]) > 2 * R;
    });
  }
  for (const id of targets(g)) {
    const p = g.balls[id];
    const add = (q, score, power) =>
      options.push({
        score,
        angle: Math.atan2(q[1] - cue[1], q[0] - cue[0]),
        power,
        cue,
      });
    add(p, (clear(cue, p, id) ? 150 : 300) + dist(cue, p), 0.55);
    for (const h of pockets) {
      const len = dist(p, h),
        q = p.map((n, i) => n + ((n - h[i]) * 2 * R) / len);
      const cos =
        ((q[0] - cue[0]) * (h[0] - p[0]) + (q[1] - cue[1]) * (h[1] - p[1])) /
        (len * dist(cue, q));
      if (cos > 0.42 && clear(cue, q, id) && clear(p, h, id))
        add(
          q,
          len + dist(cue, q) + 60 * (1 - cos),
          Math.min(0.9, 0.29 + 0.003 * (len / cos + dist(cue, q))),
        );
    }
  }
  return options.sort((a, b) => a.score - b.score)[0];
}
