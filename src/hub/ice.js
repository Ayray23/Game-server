'use strict';
const { createHmac } = require('node:crypto');

function list(value) {
  return String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function iceServers(uid) {
  const stun = list(process.env.STUN_URLS || process.env.STUN_URL || 'stun:stun.l.google.com:19302');
  const turn = list(process.env.TURN_URLS || process.env.TURN_URL);
  const servers = stun.map((url) => ({ urls: url }));

  if (turn.length) {
    const username = process.env.TURN_USERNAME;
    const password = process.env.TURN_CREDENTIAL;
    if (username && password) {
      servers.push({ urls: turn, username, credential: password });
    } else if (process.env.TURN_SECRET) {
      // coturn REST API credentials: username is expiry:opaque-user and
      // credential is base64(HMAC-SHA1(secret, username)).
      const ttl = Math.min(86400, Math.max(600, Number(process.env.TURN_CREDENTIAL_TTL) || 3600));
      const turnUsername = Math.floor(Date.now() / 1000 + ttl) + ':' + uid;
      const credential = createHmac('sha1', process.env.TURN_SECRET)
        .update(turnUsername)
        .digest('base64');
      servers.push({ urls: turn, username: turnUsername, credential });
    }
  }
  return servers;
}

module.exports = { iceServers };
