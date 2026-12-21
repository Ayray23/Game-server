const { test } = require("node:test");
const assert = require("node:assert/strict");
const { io } = require("socket.io-client");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
test(
  "Four rejects invalid and late moves, restores the seat and clears previous chat",
  { timeout: 14000 },
  async (t) => {
    const port = 28000 + Math.floor(Math.random() * 10000);
    const server = spawn(process.execPath, ["server.js"], {
      env: { PATH: process.env.PATH, PORT: String(port) },
    });
    t.after(() => server.kill());
    await once(server.stdout, "data");
    function client(seat) {
      const s = io("http://localhost:" + port, {
        forceNew: true,
        auth: { recoverSeat: true, seat },
        reconnection: false,
      });
      s.on("seatKey", (k) => (s.auth.seat = k));
      t.after(() => s.disconnect());
      return s;
    }
    const a = client(),
      b = client(),
      roomId = "FOUR99",
      game = "connect4";
    const next = (s) => once(s, "game-state").then(([g]) => g);
    const created = next(a);
    const key = once(a, "seatKey");
    a.emit("createRoom", { roomId, game, name: "One" });
    const [seat] = await key;
    await created;
    b.emit("joinRoom", { roomId, game, name: "Two" });
    await next(b);
    const move = (s, col, ply, round = 1) =>
      s.timeout(3000).emitWithAck("game-action", {
        roomId,
        action: "drop",
        payload: { col, ply, round },
        moveId: randomUUID(),
      });
    assert.equal((await move(b, 3, 0)).ok, false);
    assert.equal((await move(a, null, 0)).ok, false);
    assert.equal((await move(a, 7, 0)).ok, false);
    assert.equal((await move(a, 2, 0, 2)).ok, false);
    assert.equal((await move(a, 5, 1)).ok, false);
    const first = next(a);
    assert.equal((await move(a, 0, 0)).ok, true);
    assert.equal((await first).board[35], 0);
    const message = once(b, "chat-message");
    a.emit("chat-message", { roomId, text: "first match" });
    await message;
    const closed = once(a, "disconnect");
    a.io.engine.close();
    await closed;
    const resumed = client(seat);
    const history = once(resumed, "roomHistory");
    const state = await next(resumed);
    assert.equal(state.board[35], 0);
    assert.equal((await history)[0][0].text, "first match");
    for (let i = 1; i < 7; i++) {
      const snapshot = next(resumed);
      const reply = await move(i % 2 ? b : resumed, i % 2, i);
      assert.equal(reply.ok, true);
      const g = await snapshot;
      if (i === 6) {
        assert.equal(g.winner, 0);
        assert.deepEqual(g.scores, [1, 0]);
      }
    }
    const restart = next(resumed);
    assert.equal((await restart).currentTurn, 1);
    const left = next(resumed);
    b.disconnect();
    assert.equal((await left).status, "waiting");
    const newKey = once(resumed, "disconnect");
    const latest = resumed.auth.seat;
    resumed.io.engine.close();
    await newKey;
    const fresh = client(latest);
    assert.deepEqual((await once(fresh, "roomHistory"))[0], []);
  },
);
