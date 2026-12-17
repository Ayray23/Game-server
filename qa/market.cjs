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
  const { idToken, localId } = await r.json();
  assert(idToken && localId);
  const socket = io(base, { auth: { token: idToken }, forceNew: true });
  clients.push(socket);
  await once(socket, "connect");
  return {
    uid: localId,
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
  const firstOffer = await a.call("welcome:sync");
  assert.equal(firstOffer.welcome.eligible, true);
  const claims = await Promise.all([
    a.call("welcome:claim"),
    a.call("welcome:claim"),
  ]);
  assert(claims.some((result) => result.welcome.newlyClaimed));
  assert.equal((await a.call("view")).wallet.balance, 100);
  assert.equal((await a.call("welcome:sync")).welcome.eligible, false);
  await a.call("daily");
  assert.equal((await a.call("view")).wallet.balance, 120);
  await a.call("buy", { id: "mint" });
  assert.equal((await a.call("view")).wallet.balance, 20);

  const secondOffer = await b.call("welcome:sync");
  assert.equal(secondOffer.welcome.eligible, true);
  await b.call("welcome:claim");
  await b.call("daily");
  assert.equal((await b.call("view")).wallet.balance, 120);

  const legacy = await account();
  const legacyDoc =
    "http://127.0.0.1:8080/v1/projects/demo-gamehub/databases/(default)/documents/marketWallets/" +
    legacy.uid +
    "/history/legacy-welcome";
  const seeded = await fetch(legacyDoc, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        title: { stringValue: "Welcome bonus" },
        delta: { integerValue: "150" },
        at: { integerValue: String(Date.now()) },
        action: { stringValue: "daily" },
      },
    }),
  });
  assert.equal(seeded.status, 200);
  const legacyOffer = await legacy.call("welcome:sync");
  assert.equal(legacyOffer.welcome.eligible, false);
  assert.equal(legacyOffer.welcome.legacy, true);
  const denied = await legacy.call("welcome:claim");
  assert.equal(denied.welcome.newlyClaimed, false);
  assert.equal((await legacy.call("view")).wallet.balance, 0);

  const roomId = "ROOM12",
    game = "pool";
  a.socket.emit("createRoom", { roomId, game, name: "Test" });
  await once(a.socket, "roomCreated");
  b.socket.emit("joinRoom", { roomId, game, name: "Friend" });
  await once(b.socket, "roomJoined");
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
  assert.equal((await b.call("view")).wallet.balance, 115);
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
  assert.equal(last.wallet.balance, 115);
  console.log(
    "PASS one-time welcome inbox reward, concurrent duplicate claims, separate daily coins, gifts, test checkout, owner, signature, concurrent webhook and sandbox separation",
  );
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => clients.forEach((s) => s.disconnect()));
