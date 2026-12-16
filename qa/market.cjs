const assert = require("node:assert/strict"),
  { io } = require("socket.io-client"),
  { randomUUID, createHmac } = require("node:crypto"),
  { once } = require("node:events");
const base = "http://127.0.0.1:5000";
const clients = [];
async function account() {
  const r = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: randomUUID() + "@example.test",
        password: randomUUID(),
        returnSecureToken: true,
      }),
    },
  );
  const { idToken } = await r.json();
  assert(idToken);
  const socket = io(base, { auth: { token: idToken }, forceNew: true });
  clients.push(socket);
  await once(socket, "connect");
  return {
    socket,
    async call(action, data = {}, code = 200) {
      const response = await fetch(base + "/market", {
        method: "POST",
        headers: {
          authorization: "Bearer " + idToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ requestId: randomUUID(), action, ...data }),
      });
      const result = await response.json();
      assert.equal(response.status, code, JSON.stringify(result.error));
      return result;
    },
  };
}
(async () => {
  const a = await account(),
    b = await account();
  const roomId = "VIP123",
    game = "pool";
  a.socket.emit("createRoom", { roomId, game, vip: true });
  assert.match((await once(a.socket, "errorMessage"))[0], /Premium/);
  const requestId = randomUUID();
  await Promise.all([
    a.call("daily", { requestId }),
    a.call("daily", { requestId }),
  ]);
  assert.equal((await a.call("view")).wallet.balance, 150);
  await a.call("daily", {}, 400);
  await a.call("buy", { id: "vip7" });
  assert((await a.call("equip", { id: "mint" })).wallet.premium);
  a.socket.emit("createRoom", { roomId, game, vip: true, name: "Test" });
  await once(a.socket, "roomCreated");
  assert(
    !(await (await fetch(base + "/api/hub")).json()).rooms.some(
      (r) => r.id === roomId,
    ),
  );
  b.socket.emit("joinRoom", { roomId, game, name: "Friend" });
  await once(b.socket, "roomJoined");
  await b.call("daily");
  const gift = {
    id: "heart",
    roomId,
    socketId: b.socket.id,
    requestId: randomUUID(),
  };
  const received = once(a.socket, "market-gift");
  await b.call("gift", gift);
  await received;
  await b.call("gift", gift);
  assert.equal((await b.call("view")).wallet.balance, 145);
  assert.equal((await a.call("view")).wallet.gifts.heart, 1);
  const { reference } = await b.call("checkout", { id: "pack100", amount: 1 });
  await a.call("verify", { reference }, 404);
  const body = JSON.stringify({ event: "charge.success", data: { reference } });
  const webhook = (sign) =>
    fetch(base + "/market/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-paystack-signature": sign,
      },
      body,
    });
  assert.equal((await webhook("bad")).status, 401);
  const [hook] = await Promise.all([
    webhook(createHmac("sha512", "sk_test_mock").update(body).digest("hex")),
    b.call("verify", { reference }),
  ]);
  assert.equal(hook.status, 200);
  const last = await b.call("verify", { reference });
  assert.equal(last.sandbox.balance, 100);
  assert.equal(last.wallet.balance, 145);
  console.log(
    "PASS wallet, bonus, VIP, gifts, duplicate receipt, test checkout, owner, signature, concurrent webhook, sandbox separation",
  );
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => clients.forEach((s) => s.disconnect()));
