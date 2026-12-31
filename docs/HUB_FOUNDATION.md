# GameHub foundation handover

Work is on feature/hub-foundation in both repositories. Both default branches are master. The original Unity repository is outside this release. No new games or 3D packages were added.

[Server PR](https://github.com/Ayray23/Game-server/pull/2) · [Client PR](https://github.com/Ayray23/Game-app/pull/2) · [Frontend guide](https://github.com/Ayray23/Game-app/blob/feature/hub-foundation/HUB.md)

## Release checklist

- [x] Audit and integration. Fixed the missing Firebase lock entries and initialization race, unauthorized rematches, duplicate legacy joins, Connect Four draw detection and client-supplied initial scores. Existing guest play uses the original namespace.
- [x] Authentication and profiles. Firebase sign-in, optional Google, email verification and recovery, profile settings, unique hub handles, role claims and a retryable deletion job. Email verification delivery and Google require hosted testing. Legacy display names can repeat.
- [x] Workspace. Lobby, catalog, social views, profile, notifications, health and moderation. Existing dashboard retains history, rankings and guest entry points.
- [x] Social. Discovery respects visibility, presence and last-seen preferences. Relationship transactions validate the sender, recipient and blocks.
- [x] Communication. Friend DMs with read tracking, typing and author deletion, groups, party chat, private calls, room voice, speaking and mute controls. Notifications currently derive from requests and unread messages. Separate archival notifications and per-device delivery receipts remain open.
- [x] Parties. Private codes, public discovery, ready states, lock, kick, spectator slots, invitations, host migration, empty-room cleanup and 60 second recovery.
- [x] Matchmaking. Existing online games use reserved rooms, casual and points-based ranked queues with 20 second acceptance. Team tickets support larger future game configurations. The existing games have one player per side. Shared points are a coarse rating. Separate seasonal ranks remain open.
- [x] Networking and SDK. Server-owned inputs, sequence checks, snapshots, chat deltas, simulation clock, game manifest and browser host. No game-specific physics verification.
- [x] Administration. Custom admin claim, user controls, reports, room chat clearing and closure, runtime game availability, maintenance and audit history. Health and active session counts provide current metrics. Long-term analytics and granular private-message moderation remain open.
- [x] Operational checks. Token verification, origin allowlist, bounded payloads, per-account request budget, cleanup and health response.
- [x] Local QA. Four node tests passed. Emulator checks cover invalid credentials, three-party privacy boundaries, scores, account deletion, suspension, group membership, recovery and ranked Tic-Tac-Toe. Two browser contexts passed party chat, audio packet receipt, refresh and six existing route renders. Axe reported zero selected WCAG violations on the tested lobby at 390 and 1280 px. Local p95 ping measured 0.5, 0.7 and 2.1 ms with 5, 15 and 30 connected emulator users. These figures measure loopback only. Both npm audits reported zero vulnerabilities on 7 December 2026.
- [ ] Hosted sign-in and release. Finish the isolated Firebase setup below. Verify the latest GitHub Actions runs, test on separate mobile networks, test all legacy game rounds and recovery, review remaining UI warnings and obtain approval before merging. Production remains gated.

## Backend and storage

Run Node 24 with npm ci and npm start. Express serves /health and /api/hub. The latter describes the existing public games. Socket.IO uses / for legacy games and /hub for authenticated platform calls. Firebase Admin verifies tokens with revocation checking on connection. Expiry forces reconnection. Role comes from a trusted admin custom claim. Set it only from a trusted Admin SDK environment, then sign in again. Newly restricted accounts are disconnected and client Firestore access is denied via hubRestrictions.

Client rules are in Game-app/firestore.rules. Keep test/emulator.rules synchronized. Owners can read their players record and initialize zero counters. Only the server writes outcomes. Participants read their own matches. Server-only collections include hubProfiles, hubHandles, hubEdges, hubGroups, hubAudit, hubReports, hubConfig, hubRestrictions and hubDeletionJobs. Each pair has a hash of sorted identities. Messages live under the edge or group. Verified SDK outcomes use the session ID as a transaction key. Self-deletion requires a sign-in within five minutes. The worker removes profiles, claims to handles, private conversations and authored group messages. Historical matches and moderation records remain.

## Protocol

Connect with auth.token. Send a JSON object and acknowledgement callback. Success includes ok, value and server time at. Errors include error. Use src/hub/protocol.js for the v1 snapshot, create, join, ready, leave and chat names. A party snapshot includes version, members, code and recent chat. Discovery omits private parties. hub:room:delta carries the newest message. Recover by requesting a fresh snapshot after reconnect.

Use profile:get/save, social:search/list/change, dm:send/history/delete/typing, group:create/list/send/history/leave, report:create and admin:overview. Use a stable requestId on message retries. Read the latest 50 messages per history request. Social lists are currently bounded to 100 relationships. Call signaling uses call:start/accept/end, voice:join/leave/ice/signal/talking and membership-scoped rosters. STUN is the default. Optional TURN_URL and TURN_SECRET support time-limited coturn credentials. Relay bandwidth can incur charges. Cross-network calls still require testing.

Match events use match:queue/offer/accept/cancel/start/input/state/snapshot/end. The client supplies game, mode and inputs. The server derives identity, team eligibility and rating. The chat service and queues live in one process. A restart clears parties, reservations and transient messages. Preserve durable data in Firestore. At higher scale, use a Socket.IO Redis adapter plus room ownership leases, distributed queue and idempotency keys. Keep high-rate simulation local to the owning worker. Monitor read costs of relationship lookups, leaderboard refresh and moderation lists before enabling high traffic. Staging uses a free web service. No paid Redis or TURN subscription was provisioned.

## Staging

1. Use a dedicated Firebase project with Email/Password enabled, Firestore initialized, and the Vercel preview hostname authorized. Enable Google if required.
2. In [Render staging](https://dashboard.render.com/web/srv-dc8jj9u7bikc738odep0/env) set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY from that project's service account. Preserve PEM newlines or escaped newlines. Set CLIENT_ORIGIN to the exact preview origin. Keep NODE_VERSION at 24. Never send a private key in chat or place it in Vite.
3. Follow the frontend guide for Preview variables, rules and indexes. Confirm the [health check](https://gamehub-foundation-staging.onrender.com/health) reports firebaseConfigured true, then validate a real login. Confirm an invalid token fails.
4. Run npm test and npm audit. With Java 21 run the following from Game-server. For browser coverage set HUB_BROWSER_TEST=../Game-app/qa/run-browser.sh in the environment after installing Playwright Chromium on the test worker.

    npx --yes firebase-tools@15.38.0 emulators:exec --only auth,firestore --project demo-gamehub 'bash qa/run-emulator.sh'

5. Use two staging users and a third outsider to check invites, message privacy, audio, reconnect and host migration. Check game results against stored matches. Confirm regular users cannot access moderation. Review the PRs together and deploy compatible server and client builds only after review. Roll back by redeploying the previous compatible pair. Retain Firestore history.

## Voice reliability and TURN

GameHub uses Socket.IO for authenticated voice-room membership and WebRTC for peer audio. Firebase remains the identity/profile store; voice media is not stored in Firebase. The server returns ICE configuration from `src/hub/ice.js`.

For real mobile-network reliability, configure a TURN relay on the Render service. STUN-only connections are best effort and can fail behind carrier-grade NAT. Add these Render environment variables (never commit credentials):

- `STUN_URLS`: optional comma-separated STUN endpoints. `STUN_URL` remains supported.
- `TURN_URLS`: comma-separated TURN/TURNS endpoints, preferably UDP plus TLS/TCP fallback (for example, `turn:relay.example:3478?transport=udp,turns:relay.example:5349?transport=tcp`).
- Choose one credential method:
  - `TURN_USERNAME` and `TURN_CREDENTIAL` for a provider's static credential pair; or
  - `TURN_SECRET` for coturn REST/HMAC credentials. `TURN_CREDENTIAL_TTL` defaults to 3600 seconds.

Do not put TURN secrets in the Vite frontend environment. The authenticated `voice:ice` action returns short-lived credentials to signed-in clients. Client audio enables echo cancellation, noise suppression and automatic gain control, caps the audio sender bitrate, queues early ICE candidates, and retries ICE negotiation after temporary path failures. Socket reconnect rejoins the voice channel where the server-side call is still active.

A TURN service must actually be provisioned and its credentials added to Render before relay fallback is available. The code cannot create a TURN service or invent provider credentials. Test two phones on different carriers (for example MTN and Airtel), then test Wi-Fi-to-mobile, background/foreground, and a network switch during a call. Mobile operating systems may suspend browser audio or sockets in the background; reconnection is best-effort, not a guarantee of uninterrupted background calls.
