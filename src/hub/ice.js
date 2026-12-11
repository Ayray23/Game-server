'use strict';
const { createHmac } = require('node:crypto');

function iceServers(uid) {
  const servers = [{ urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL && process.env.TURN_SECRET) {
    const username = Math.floor(Date.now() / 1000 + 3600) + ':' + uid;
    const credential = createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
    servers.push({ urls: process.env.TURN_URL, username, credential });
  }
  return servers;
}
module.exports = { iceServers };
