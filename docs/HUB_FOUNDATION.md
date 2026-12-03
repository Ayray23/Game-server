# GameHub foundation
No new games in this milestone. Existing game handlers remain untouched.
## Architecture
Use a versioned hub protocol independent of gameplay. Require verified Firebase UID for hub actions. Keep room membership and readiness server-owned. Use unique room IDs, bounded messages, rate limits and explicit acknowledgments. Never accept client-provided scores or identities.
## Milestones
1. Protocol and isolated room service.
2. Authenticated socket adapter and frontend integration.
3. Presence, invitations, friends and moderation with durable storage.
4. Chat and WebRTC signaling with authorization; evaluate TURN costs.
5. Reconnection, matchmaking and game registration interfaces.
6. Unit, integration, authorization and two-browser tests before deployment.
## Release gate
No new game or production cutover until core workflows pass. In-memory room state is not durable across process restarts. Existing legacy endpoints are outside the new protocol and need a separate security review.
