const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  rack,
  settle,
  simulate,
  computer,
  place,
  targets,
} = require("../src/pool.mjs");
test("set assigned on first legal pot and turn retained", () => {
  const g = rack(),
    b = g.balls.slice();
  b[9] = null;
  const n = settle(g, b, 1, [9], false);
  assert.deepEqual(n.groups, ["Stripes", "Solids"]);
  assert.equal(n.turn, 0);
  assert.equal(targets(n).length, 6);
  assert.equal(settle(n, b, 4, [], true).hand, true);
});
test("scratch and no rail give ball in hand, placement respects occupied space", () => {
  const g = rack(),
    b = g.balls.slice();
  b[0] = null;
  const n = settle(g, b, 2, [0], false);
  assert(n.hand && place(n.balls, n.balls[0]));
  assert(!place(n.balls, n.balls[1]));
  assert(settle(g, g.balls, 1, [], false).hand);
  assert(!simulate(n, { power: 1, angle: 0, cue: [100, 0] }));
});
test("eight is respotted on break, early eight loses, clean clearance wins", () => {
  const g = rack(),
    b = g.balls.slice();
  b[8] = null;
  const re = settle(g, b, 1, [8], true);
  assert(re.balls[8]);
  assert.equal(re.winner, null);
  const n = { ...re, turn: 0, groups: ["Solids", "Stripes"] };
  const cleared = b.map((p, i) => (i > 0 && i < 8 ? null : p));
  assert.equal(settle(n, cleared, 8, [8], false).winner, 1);
  const legal = { ...n, balls: cleared };
  assert.equal(settle(legal, cleared, 8, [8], false).winner, 0);
  assert.equal(
    settle(legal, [null, ...cleared.slice(1)], 8, [0, 8], false).winner,
    1,
  );
});
test("shot validation and deterministic rolling without mutating rack", () => {
  const g = rack();
  for (const power of [-1, Infinity, null, 2])
    assert.equal(simulate(g, { angle: 0, power }), null);
  const a = simulate(g, computer(g), true);
  assert(a.frames.length > 50);
  assert.deepEqual(a.state, simulate(g, computer(g)).state);
  assert.deepEqual(g, rack());
});
test("computer completes simulated match", () => {
  let g = rack();
  for (let i = 0; i < 60 && g.winner === null; i++)
    g = simulate(g, computer(g)).state;
  assert.notEqual(g.winner, null);
});
