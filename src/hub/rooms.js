'use strict';
const { randomBytes, randomUUID } = require('node:crypto');
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
function shortText(value, max) {
  requireThat(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, 'Invalid text');
  return value.trim();
}
class Rooms {
  rooms = new Map();
  membership = new Map();
  codes = new Map();
  current(uid) { return this.rooms.get(this.membership.get(uid)); }
  discover() {
    return [...this.rooms.values()].filter(r => !r.private).map(r => ({
      id: r.id, name: r.name, count: r.members.length, capacity: r.capacity, locked: r.locked
    }));
  }
  create(uid, label, options) {
    requireThat(!this.current(uid), 'Leave your current room first');
    const capacity = options.capacity ?? 4;
    requireThat(Number.isInteger(capacity) && capacity >= 2 && capacity <= 16, 'Capacity must be 2–16');
    let code;
    do { code = randomBytes(6).toString('hex').toUpperCase(); } while (this.codes.has(code));
    const room = { id: randomUUID(), name: shortText(options.name, 48), capacity, code, private: options.private === true,
      host: uid, locked: false, members: [], messages: [], version: 0 };
    this.rooms.set(room.id, room);
    this.codes.set(code, room.id);
    return this.join(uid, label, { code });
  }
  join(uid, label, { id, code, spectator }) {
    const key = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(this.codes.get(key) || id);
    requireThat(room && (!room.private || room.code === key), 'Room unavailable');
    if (this.current(uid) === room) return room;
    requireThat(!this.current(uid), 'Leave your current room first');
    requireThat(!room.locked, 'Room locked');
    requireThat(spectator ? room.members.filter(m => m.spectator).length < 8 :
      room.members.filter(m => !m.spectator).length < room.capacity, 'Room full');
    room.members.push({ uid, label, spectator: !!spectator, ready: false });
    this.membership.set(uid, room.id);
    room.version++;
    return room;
  }
  member(uid) {
    const room = this.current(uid);
    requireThat(room, 'Join a room first');
    return room;
  }
  leave(uid) {
    const room = this.current(uid);
    if (!room) return;
    room.members = room.members.filter(m => m.uid !== uid);
    this.membership.delete(uid);
    if (room.host === uid) room.host = (room.members.find(m => !m.spectator) || room.members[0])?.uid;
    if (!room.members.length) { this.rooms.delete(room.id); this.codes.delete(room.code); }
    room.version++;
    return room;
  }
  ready(uid, value) {
    const room = this.member(uid), member = room.members.find(m => m.uid === uid);
    requireThat(!member.spectator && typeof value === 'boolean', 'Invalid ready state');
    member.ready = value;
    room.version++;
    return room;
  }
  settings(uid, options) {
    const room = this.member(uid);
    requireThat(room.host === uid, 'Host access required');
    requireThat(typeof options.locked === 'boolean', 'Invalid settings');
    room.locked = options.locked;
    room.version++;
    return room;
  }
  chat(uid, text, requestId) {
    const room = this.member(uid);
    // A retry after a lost acknowledgement must not post twice.
    const key = typeof requestId === 'string' && /^[\w-]{8,64}$/.test(requestId) ? uid + ':' + requestId : null;
    if (!room.sent) Object.defineProperty(room, 'sent', { value: new Set() });
    if (key && room.sent.has(key)) return null;
    room.messages.push({ id: randomUUID(), uid, label: room.members.find(m => m.uid === uid).label,
      text: shortText(text, 500), at: Date.now() });
    if (room.messages.length > 50) room.messages.shift();
    if (key) {
      room.sent.add(key);
      if (room.sent.size > 100) room.sent.delete(room.sent.values().next().value);
    }
    room.version++;
    return room;
  }
}
module.exports = { Rooms, requireThat, shortText };
