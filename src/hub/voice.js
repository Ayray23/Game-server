'use strict';
const { requireThat } = require('./rooms');
function createVoice(ns, rooms) {
  const peers = new Map(),
    calls = new Map();
  function roster(channel) {
    const members = [...peers.values()].filter((p) => p.channel === channel);
    for (const p of members)
      p.socket.emit(
        'voice:roster',
        members.map((x) => ({ id: x.socket.id, uid: x.uid, label: x.label })),
      );
  }
  function leave(id) {
    const peer = peers.get(id);
    if (peer) {
      peers.delete(id);
      roster(peer.channel);
      peer.socket.emit('voice:ended');
    }
  }
  function endCall(id) {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    clearTimeout(call.timer);
    for (const uid of call.members)
      ns.to('user:' + uid).emit('call:ended', { id });
    for (const [key, peer] of peers)
      if (peer.channel === 'call:' + id) leave(key);
  }
  function roomChanged() {
    for (const [id, peer] of peers)
      if (
        peer.channel.startsWith('room:') &&
        peer.channel !== 'room:' + rooms.current(peer.uid)?.id
      )
        leave(id);
  }
  function attach(socket, action, uid) {
    action('call:start', async ({ target }) => {
      requireThat(await socket.data.canCall?.(target), 'Friendship required');
      requireThat(ns.adapter.rooms.has('user:' + target), 'Friend is offline');
      requireThat(
        ![...calls.values()].some(
          (c) => c.members.includes(uid) || c.members.includes(target),
        ),
        'Player is busy',
      );
      const id = require('node:crypto').randomUUID();
      calls.set(id, {
        members: [uid, target],
        accepted: false,
        timer: setTimeout(() => endCall(id), 30000).unref(),
      });
      ns.to('user:' + target).emit('call:incoming', { id, from: uid });
      return id;
    });
    action('call:accept', ({ id }) => {
      const c = calls.get(id);
      requireThat(c?.members[1] === uid, 'Call unavailable');
      clearTimeout(c.timer);
      c.accepted = true;
      for (const member of c.members)
        ns.to('user:' + member).emit('call:accepted', { id });
    });
    action('call:end', ({ id }) => {
      requireThat(calls.get(id)?.members.includes(uid), 'Call unavailable');
      endCall(id);
    });
    action('voice:join', async ({ callId }) => {
      let channel;
      if (callId) {
        const c = calls.get(callId);
        requireThat(c?.accepted && c.members.includes(uid), 'Call unavailable');
        requireThat(
          await socket.data.canCall?.(c.members.find((u) => u !== uid)),
          'Friendship required',
        );
        channel = 'call:' + callId;
      } else channel = 'room:' + rooms.member(uid).id;
      leave(socket.id);
      peers.set(socket.id, {
        channel,
        uid,
        label: socket.data.claims.name || 'Player',
        socket,
      });
      roster(channel);
    });
    action('voice:ice', () => {
      const servers = [
        { urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' },
      ];
      if (process.env.TURN_URL && process.env.TURN_SECRET) {
        const username = Math.floor(Date.now() / 1000 + 3600) + ':' + uid;
        const credential = require('node:crypto')
          .createHmac('sha1', process.env.TURN_SECRET)
          .update(username)
          .digest('base64');
        servers.push({ urls: process.env.TURN_URL, username, credential });
      }
      return servers;
    });
    action('voice:talking', ({ speaking }) => {
      const peer = peers.get(socket.id);
      requireThat(
        peer && typeof speaking === 'boolean',
        'Voice membership required',
      );
      for (const p of peers.values())
        if (p.channel === peer.channel)
          p.socket.emit('voice:talking', {
            id: socket.id,
            label: peer.label,
            speaking,
          });
    });
    action('voice:leave', () => leave(socket.id));
    action('voice:signal', ({ to, data }) => {
      const source = peers.get(socket.id),
        dest = peers.get(to);
      requireThat(
        source && dest && source.channel === dest.channel,
        'Voice membership required',
      );
      requireThat(
        data &&
          ['offer', 'answer', 'ice'].includes(data.type) &&
          JSON.stringify(data).length <= 20000,
        'Invalid signal',
      );
      dest.socket.emit('voice:signal', { from: socket.id, data });
    });
    socket.on('disconnect', () => {
      leave(socket.id);
      if (!ns.adapter.rooms.has('user:' + uid))
        for (const [id, c] of calls) if (c.members.includes(uid)) endCall(id);
    });
  }
  return {
    attach,
    roomChanged,
    endBetween(a, b) {
      for (const [id, c] of calls)
        if (c.members.includes(a) && c.members.includes(b)) endCall(id);
    },
  };
}
module.exports = { createVoice };
