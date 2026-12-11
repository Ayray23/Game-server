'use strict';
const { createHash } = require('node:crypto');
const { requireThat } = require('./rooms');
const RETENTION = 90 * 24 * 60 * 60 * 1000;
const hash = (...parts) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const inbox = (store, uid) =>
  store.collection('hubInboxes').doc(uid).collection('items');

// Entries hold references only, never message text. The key makes retries safe.
async function push(
  store,
  notify,
  uid,
  { type, from = null, ref = null, key },
) {
  const id = hash(type, from, ref, key);
  const at = Date.now();
  try {
    await inbox(store, uid)
      .doc(id)
      .create({
        type,
        from,
        ref,
        at,
        readAt: null,
        // Date value so a Firestore TTL policy on this field can prune history.
        expireAt: new Date(at + RETENTION),
      });
  } catch (e) {
    // 6 is ALREADY_EXISTS. History is secondary: never fail the user's action.
    if (e.code !== 6) console.warn('Notification not stored');
    return;
  }
  notify(uid, 'notifications:changed');
}

function installNotifications({ uid, store, action, notify }) {
  const items = inbox(store, uid);
  action('notifications:list', async ({ before }) => {
    let query = items.orderBy('at', 'desc');
    if (before !== undefined) {
      requireThat(Number.isFinite(before), 'Invalid cursor');
      query = query.startAfter(before);
    }
    const page = await query.limit(50).get();
    return page.docs.map((d) => {
      const { type, from, ref, at, readAt } = d.data();
      return { id: d.id, type, from, ref, at, readAt };
    });
  });
  action('notifications:read', async ({ ids }) => {
    requireThat(
      Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= 50 &&
        ids.every((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)),
      'Invalid notifications',
    );
    const found = await store.getAll(...ids.map((id) => items.doc(id)));
    const batch = store.batch();
    for (const d of found)
      if (d.exists && !d.get('readAt'))
        batch.update(d.ref, { readAt: Date.now() });
    await batch.commit();
    notify(uid, 'notifications:changed');
  });
}

// Per-device delivery receipts. Starting with a letter or digit excludes
// Firestore's reserved __name__ keys.
const MAX_DEVICES = 5;
const deviceKey = (value) => {
  requireThat(
    typeof value === 'string' && /^[A-Za-z0-9][\w-]{7,63}$/.test(value),
    'Invalid device',
  );
  return value;
};
async function markDelivered(tx, collection, uid, ids, deviceId) {
  const device = deviceKey(deviceId);
  requireThat(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 50 &&
      ids.every((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)),
    'Invalid messages',
  );
  const docs = await tx.getAll(...ids.map((id) => collection.doc(id)));
  const marked = [];
  const at = Date.now();
  for (const d of docs) {
    if (!d.exists || d.get('uid') === uid) continue;
    const devices = d.get('delivered')?.[uid] || {};
    if (devices[device] || Object.keys(devices).length >= MAX_DEVICES) continue;
    tx.set(d.ref, { delivered: { [uid]: { [device]: at } } }, { merge: true });
    marked.push({ id: d.id, author: d.get('uid'), at });
  }
  return marked;
}
// Peers see when and how many devices received a message, never device IDs.
function publicMessage(doc) {
  const { delivered = {}, ...message } = doc.data();
  return {
    id: doc.id,
    ...message,
    delivered: Object.entries(delivered).map(([uid, devices]) => ({
      uid,
      at: Math.min(...Object.values(devices)),
      devices: Object.keys(devices).length,
    })),
  };
}
module.exports = {
  hash,
  push,
  installNotifications,
  markDelivered,
  publicMessage,
};
