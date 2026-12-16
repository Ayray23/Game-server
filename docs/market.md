# GameHub Store

The public catalog is available at GET /market. Firebase-authenticated POST /market owns wallet actions. Client Firestore rules must deny direct reads and writes to marketWallets, marketTestWallets, marketReports, marketOrders and their subcollections. Keep the default deny in Game-app/firestore.rules. Confirm the deployed rules before enabling real payments.

## Sandbox

Set PAYSTACK_SECRET_KEY to the test secret in the Render service environment. Keep GAMEHUB_LIVE_PAYMENTS disabled. Leave credentials out of Vercel, git, logs and chat. The sandbox checkout is available to Firebase accounts with the admin claim and to local demo-gamehub emulators. Test credits are isolated in marketTestWallets and cannot fund regular wallet actions.

Use https://game-server-1-sxiw.onrender.com/market/webhook for the Paystack test webhook. Set PAYSTACK_WEBHOOK_SECRET in Render when using signed Paystack-Signature events. Legacy x-paystack-signature is accepted only without a configured webhook secret. The server verifies successful orders directly with Paystack and checks the reference, email, currency, environment and amount in kobo. A return to /store verifies the same order. Both paths share the same Firestore transaction.

Test checkout completion, cancellation, callback without a webhook, webhook without a callback and repeated delivery. Review the test-mode totals in History. Payments buy fixed-duration passes or coin packs. Passes never renew automatically. The reports show gross successful charges, excluding fee and refund adjustments.

## Live readiness

Keep payment collection off until the merchant account and product are approved, rules have been checked, pricing and terms are approved, refund and dispute handling are arranged, and sandbox checkout has been verified. Live checkout requires both a live secret and GAMEHUB_LIVE_PAYMENTS=enabled. Configure the live webhook and its corresponding secret separately. Do not change environments with unresolved orders. A disabled gateway does not process pending payments until matching credentials are restored.

## Tests

Run npm test. With the demo Firebase emulators for Firestore and Auth running on 127.0.0.1, export the variables in qa/run-emulator.sh and run PAYSTACK_SECRET_KEY=sk_test_mock node -r ./qa/paystackMock.cjs server.js. Run node qa/market.cjs in another shell. The mock is test-only and checks the emulator host. The client repository also has qa/market.cjs for a Vite client configured as in qa/run-browser.sh.
