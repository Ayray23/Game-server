const assert = require("node:assert/strict");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-gamehub");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.PAYSTACK_SECRET_KEY, "sk_test_mock");
const orders = new Map(),
  original = global.fetch;
global.fetch = async (url, opts) => {
  if (!String(url).startsWith("https://api.paystack.co/transaction/"))
    return original(url, opts);
  assert.equal(opts.headers.Authorization, "Bearer sk_test_mock");
  if (url.endsWith("/initialize")) {
    const body = JSON.parse(opts.body);
    orders.set(body.reference, body);
    return Response.json({
      status: true,
      data: {
        reference: body.reference,
        authorization_url: "https://checkout.paystack.com/mock",
      },
    });
  }
  const reference = url.split("/").pop(),
    order = orders.get(reference);
  return Response.json({
    status: true,
    data: {
      domain: "test",
      reference,
      status: "success",
      currency: "NGN",
      amount: order.amount,
      customer: { email: order.email },
    },
  });
};
