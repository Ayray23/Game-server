const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const {
  apply,
  blank,
  sku,
  safe,
  verify,
  validSignature,
} = require("../src/market");
test("coins cannot be spent twice, sold for cash or used for unowned equipment", () => {
  const w = blank();
  w.balance = 100;
  assert.throws(() => apply(w, "equip", sku("gold")));
  assert.throws(() => apply(w, "buy", sku("pack100")));
  apply(w, "daily");
  assert.throws(() => apply(w, "daily"));
  apply(w, "buy", sku("glow"));
  assert.equal(w.balance, 60);
  assert.throws(() => apply(w, "buy", sku("glow")));
  assert.throws(() => apply(w, "gift", sku("rocket")));
  assert.equal(w.balance, 60);
});
test("premium stacks, and expired pass removes borrowed looks only", () => {
  const w = blank();
  w.balance = 100;
  apply(w, "credit", sku("vip7"));
  const end = w.until;
  apply(w, "credit", sku("vip7"));
  assert.equal(w.until, end + 604800000);
  apply(w, "equip", sku("mint"));
  apply(w, "daily");
  apply(w, "buy", sku("gold"));
  w.until = 1;
  assert.deepEqual(safe(w).equipped, { pool: "gold" });
});

test("daily rewards are separate from the one-time inbox welcome gift", () => {
  const w = blank();
  const first = apply(w, "daily");
  assert.equal(first.title, "Daily bonus");
  assert.equal(first.delta, 20);
  assert.equal(w.balance, 20);
  assert.throws(() => apply(w, "daily"));
  w.until = Date.now() + 86400000;
  w.claimed = null;
  assert.equal(apply(w, "daily").delta, 40);
});
\ntest("settlement checks amount, mode, status, reference, currency and customer", () => {
  const order = { email: "test@example.test", amount: 20000, mode: "test" };
  const data = {
    reference: "ref",
    domain: "test",
    customer: { email: order.email },
    amount: 20000,
    currency: "NGN",
    status: "success",
  };
  verify(data, order, "ref");
  for (const patch of [
    { amount: 1 },
    { domain: "live" },
    { customer: { email: "other" } },
    { reference: "wrong" },
    { currency: "USD" },
    { status: "pending" },
  ])
    assert.throws(() => verify({ ...data, ...patch }, order, "ref"));
});
test("signed events reject changed bodies, stale timestamps and invalid hashes", () => {
  const now = Date.now(),
    t = Math.floor(now / 1000),
    body = Buffer.from("event");
  const sig = createHmac("sha512", "whsec_mock")
    .update(t + ".")
    .update(body)
    .digest("hex");
  const headers = { "paystack-signature": "t=" + t + ",v1=whk_test:" + sig };
  assert(validSignature(body, headers, "", "whsec_mock", now));
  assert(!validSignature(body, headers, "", "whsec_mock", now + 600000));
  assert(!validSignature(Buffer.from("other"), headers, "", "whsec_mock", now));
  assert(
    !validSignature(body, { "x-paystack-signature": "bad" }, "sk_test_mock"),
  );
});
