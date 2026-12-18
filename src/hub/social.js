'use strict';
const { createHash } = require('node:crypto');
const { requireThat, shortText } = require('./rooms');
const { push, markDelivered, publicMessage } = require('./notifications');
const { requireUnmuted } = require('./moderation');
function pairId(a, b) {
  return createHash('sha256')
    .update(JSON.stringify([a, b].sort()))
    .digest('hex');
}
function transition(edge, uid, target, verb) {
  const blocked = new Set(edge.blocked || []);
  if (verb === 'block') blocked.add(uid);
  else if (verb === 'unblock') blocked.delete(uid);
  else {
    requireThat(!blocked.size, 'Player unavailable');
    if (verb === 'request') {
      requireThat(!edge.state, 'Relationship already exists');
      return { ...edge, state: 'pending', sender: uid };
    }
    if (verb === 'accept' || verb === 'decline')
      requireThat(
        edge.state === 'pending' && edge.sender === target,
        'No incoming request',
      );
    else if (verb === 'cancel')
      requireThat(
        edge.state === 'pending' && edge.sender === uid,
        'No outgoing request',
      );
    else if (verb === 'remove')
      requireThat(edge.state === 'friends', 'Friendship required');
    else throw new Error('Unknown action');
    return {
      ...edge,
      state: verb === 'accept' ? 'friends' : null,
      sender: null,
    };
  }
  return { ...edge, blocked: [...blocked], state: null, sender: null };
}
function installSocial({
  uid,
  displayName = 'Player',
  store,
  action,
  notify,
  rooms,
  connections,
  voice,
  count = () => {},
}) {
  const profiles = store.collection('hubProfiles'),
    handles = store.collection('hubHandles'),
    edges = store.collection('hubEdges');
  const own = profiles.doc(uid);

  // Older accounts live in the legacy players collection. Provision a minimal
  // public profile on demand so they can be found without first opening Hub.
  async function ensureLegacyProfile(playerDoc) {
    const targetUid = playerDoc.id;
    const ref = profiles.doc(targetUid);
    const existing = await ref.get();
    if (existing.exists) return existing.data();

    const legacy = playerDoc.data() || {};
    const base = String(legacy.username || 'player').toLowerCase()
      .replace(/[^a-z0-9_]/g, '').slice(0, 12);
    const handle = (base.length >= 3 ? base : 'player') + '_' + targetUid.slice(0, 8).toLowerCase();
    const fallback = 'player_' + targetUid.slice(0, 16).toLowerCase();

    await store.runTransaction(async (tx) => {
      const [current, claim, fallbackClaim] = await tx.getAll(
        ref, handles.doc(handle), handles.doc(fallback),
      );
      if (current.exists) return;
      const selected = !claim.exists || claim.get('uid') === targetUid ? handle : fallback;
      const selectedClaim = selected === handle ? claim : fallbackClaim;
      requireThat(!selectedClaim.exists || selectedClaim.get('uid') === targetUid, 'Could not create player profile');
      tx.set(handles.doc(selected), { uid: targetUid });
      tx.create(ref, {
        uid: targetUid,
        handle: selected,
        photo: typeof legacy.avatarUrl === 'string' ? legacy.avatarUrl : '',
        discoverable: true,
        showPresence: true,
        status: 'available',
      });
    });
    return (await ref.get()).data() || null;
  }
  async function ensureOwnProfile() {
    const existing = await own.get();
    if (existing.exists) return existing.data();
    const base = String(displayName || 'player').toLowerCase()
      .replace(/[^a-z0-9_]/g, '').slice(0, 17);
    const handle = (base.length >= 3 ? base : 'player') + '_' + uid.slice(0, 6).toLowerCase();
    const created = {
      uid, handle, photo: '', discoverable: true, showPresence: true,
      status: 'available',
    };
    await store.runTransaction(async (tx) => {
      const [current, claim] = await tx.getAll(own, handles.doc(handle));
      if (!current.exists) {
        requireThat(!claim.exists || claim.get('uid') === uid, 'Username unavailable');
        tx.create(handles.doc(handle), { uid });
        tx.create(own, created);
      }
    });
    return (await own.get()).data() || null;
  }

  require('./groups').installGroups({
    uid,
    store,
    action,
    notify,
    pairId,
    count,
  });
  const peer = (target) => {
    requireThat(
      typeof target === 'string' &&
        target.length <= 128 &&
        target &&
        !target.includes('/') &&
        target !== uid,
      'Invalid player',
    );
    return edges.doc(pairId(uid, target));
  };
  const refresh = (target) => {
    notify(uid, 'social:changed');
    notify(target, 'social:changed');
  };
  action('profile:get', async () => ensureOwnProfile());
  action(
    'profile:save',
    async ({ handle, discoverable, showPresence, status, photo }) => {
      const key = shortText(handle, 24).toLowerCase();
      requireThat(
        /^[a-z0-9_]{3,24}$/.test(key),
        'Use 3–24 letters, digits or underscores',
      );
      requireThat(
        ['available', 'busy', 'away', 'in-match'].includes(status),
        'Invalid status',
      );
      requireThat(
        !photo ||
          (typeof photo === 'string' &&
            /^https:\/\//i.test(photo) &&
            photo.length < 1024),
        'Use an HTTPS photo URL',
      );
      await store.runTransaction(async (tx) => {
        const [old, claim] = await tx.getAll(own, handles.doc(key));
        requireThat(
          !claim.exists || claim.get('uid') === uid,
          'Username taken',
        );
        if (old.exists && old.get('handle') !== key)
          tx.delete(handles.doc(old.get('handle')));
        tx.set(handles.doc(key), { uid });
        tx.set(
          own,
          {
            uid,
            handle: key,
            photo: photo || '',
            discoverable: discoverable === true,
            showPresence: showPresence === true,
            status,
          },
          { merge: true },
        );
      });
    },
  );
  action('social:search', async ({ query }) => {
    await ensureOwnProfile();
    const key = shortText(query, 24).toLowerCase();
    let handleQuery = profiles.orderBy('handle')
      .startAt(key).endAt(key + '\uf8ff');
    const handleDocs = await handleQuery.limit(30).get();
    // Legacy usernames were stored with user-entered casing. Prefix queries
    // against that field are case-sensitive and miss mixed/uppercase names.
    // Match case-insensitively, then return only minimal public profile data.
    const legacySnapshot = await store.collection('players').get();
    const legacyByUid = new Map(
      legacySnapshot.docs
        .filter((doc) => String(doc.get('username') || '').trim().toLowerCase().startsWith(key))
        .slice(0, 60)
        .map((doc) => [doc.id, doc]),
    );
    const legacyRows = await Promise.all([...legacyByUid.values()].map((doc) => ensureLegacyProfile(doc)));
    const byUid = new Map();
    for (const profile of [...handleDocs.docs.map((d) => d.data()), ...legacyRows]) {
      if (!profile?.uid || profile.uid === uid || profile.discoverable === false) continue;
      const username = String(legacyByUid.get(profile.uid)?.get('username') || '').toLowerCase();
      if (String(profile.handle || '').toLowerCase().startsWith(key) || username.startsWith(key)) {
        byUid.set(profile.uid, profile);
      }
    }
    const visible = [...byUid.values()].slice(0, 30);
    if (!visible.length) return [];
    const relations = await store.getAll(...visible.map((p) => peer(p.uid)));
    return visible
      .filter((_, i) => {
        const edge = relations[i].data() || {};
        return !(edge.state || (edge.blocked || []).length);
      })
      .slice(0, 20)
      .map(({ uid, handle, photo }) => ({ uid, handle, photo }));
  });
  // Public directory exposes only minimal discoverable profile fields.
  // Private messaging and voice remain restricted to accepted friends.
  action('social:discover', async ({ query } = {}) => {
    await ensureOwnProfile();
    const term = typeof query === 'string' ? query.trim().slice(0, 24).toLowerCase() : '';
    let profileQuery = profiles.orderBy('handle');
    if (term) profileQuery = profileQuery.startAt(term).endAt(term + '\uf8ff');
    const profileSnap = await profileQuery.limit(60).get();
    const profileRows = profileSnap.docs.map((d) => d.data());

    // Also search legacy usernames so older accounts are not invisible.
    const legacyPlayers = store.collection('players');
    let legacyDocs;
    if (term) {
      // Match legacy usernames case-insensitively. Firestore prefix queries
      // on the original field miss names entered in other letter casing.
      const snapshot = await legacyPlayers.get();
      legacyDocs = snapshot.docs
        .filter((doc) => String(doc.get('username') || '').trim().toLowerCase().startsWith(term))
        .slice(0, 60);
    } else {
      legacyDocs = (await legacyPlayers.orderBy('username').limit(60).get()).docs;
    }
    const legacyRows = await Promise.all(legacyDocs.map((doc) => ensureLegacyProfile(doc)));
    const legacyNames = new Map(legacyDocs.map((doc) => [doc.id, String(doc.get('username') || '').toLowerCase()]));
    const byUid = new Map();
    for (const profile of [...profileRows, ...legacyRows]) {
      if (!profile?.uid || profile.uid === uid || profile.discoverable === false) continue;
      const username = legacyNames.get(profile.uid) || '';
      if (!term || String(profile.handle || '').toLowerCase().startsWith(term) || username.startsWith(term)) {
        byUid.set(profile.uid, profile);
      }
    }
    const candidates = [...byUid.values()].slice(0, 60);
    if (!candidates.length) return [];
    const relations = await store.getAll(...candidates.map((p) => peer(p.uid)));
    return candidates.filter((_, i) => {
      const edge = relations[i].data() || {};
      return !(edge.state || (edge.blocked || []).length);
    }).slice(0, 30).map((p) => ({
      uid: p.uid, handle: p.handle || 'Player', photo: p.photo || '',
      presenceVisible: p.showPresence === true,
      online: p.showPresence === true ? connections.has(p.uid) : null,
      status: p.showPresence === true && connections.has(p.uid) ? p.status || 'available' : null,
    }));
  });
  action('social:change', async ({ target, verb }) => {
    const ref = peer(target);
    const requestedAt = await store.runTransaction(async (tx) => {
      const [snap, user, me] = await tx.getAll(ref, profiles.doc(target), own);
      requireThat(user.exists && me.exists, 'Both players need a hub profile');
      requireThat(
        verb !== 'request' || user.get('discoverable') !== false,
        'Player unavailable',
      );
      const next = transition(
        snap.data() || { members: [uid, target], blocked: [] },
        uid,
        target,
        verb,
      );
      // Identifies one request, so a later request notifies again.
      if (verb === 'request') next.requestedAt = Date.now();
      tx.set(ref, next, { merge: true });
      return next.requestedAt || 0;
    });
    if (verb === 'request' || verb === 'accept')
      await push(store, notify, target, {
        type: verb === 'request' ? 'friend-request' : 'friend-accept',
        from: uid,
        key: requestedAt,
      });
    if (verb === 'block' || verb === 'remove') voice.endBetween(uid, target);
    refresh(target);
  });
  action('social:list', async () => {
    const docs = await edges
      .where('members', 'array-contains', uid)
      .limit(100)
      .get();
    const visible = docs.docs
      .map((d) => d.data())
      .filter((e) => e.state || e.blocked.includes(uid));
    if (!visible.length) return [];
    const others = visible.map((e) => e.members.find((id) => id !== uid));
    const people = await store.getAll(...others.map((id) => profiles.doc(id)));
    return visible.map((e, i) => ({
      target: others[i],
      handle: people[i].get('handle') || 'Player',
      state: e.state,
      lastSeen:
        e.state === 'friends' &&
        people[i].get('showPresence') &&
        !connections.has(others[i])
          ? people[i].get('lastSeen') || null
          : null,
      blocked: e.blocked.includes(uid),
      incoming: e.sender !== uid,
      unread: e.unread?.[uid] || 0,
      presence:
        e.state === 'friends' && people[i].get('showPresence')
          ? connections.has(others[i])
            ? people[i].get('status')
            : 'offline'
          : null,
    }));
  });
  async function conversation(target, operation) {
    const ref = peer(target);
    return store.runTransaction(async (tx) => {
      const edge = (await tx.get(ref)).data();
      requireThat(
        edge?.state === 'friends' && !edge.blocked.length,
        'Friendship required',
      );
      return operation(tx, ref, edge);
    });
  }
  action('dm:send', async ({ target, text, requestId, invite }) => {
    requireThat(
      typeof requestId === 'string' && /^[\w-]{8,64}$/.test(requestId),
      'Invalid message ID',
    );
    const content = invite
      ? 'Join my party with code ' + rooms.member(uid).code
      : shortText(text, 1000);
    await requireUnmuted(store, uid);
    const messageId = pairId(uid, requestId);
    const sent = await conversation(target, async (tx, ref, edge) => {
      const doc = ref.collection('messages').doc(messageId);
      if ((await tx.get(doc)).exists) return;
      tx.create(doc, { uid, text: content, at: Date.now() });
      tx.set(
        ref,
        { unread: { [target]: (edge.unread?.[target] || 0) + 1 } },
        { merge: true },
      );
      return true;
    });
    if (sent) {
      count('directMessages');
      const code = /^Join my X and O game! Room ([A-Z0-9]{6})$/.exec(content)?.[1];
      const four = /^Join my Connect Four game! Room ([A-Z0-9]{6})$/.exec(content)?.[1];
      const pool = /^Join my 8-Ball Pool game! Room ([A-Z0-9]{6})$/.exec(content)?.[1];
      if(pool) notify(target,'xo:invite',{code:pool,game:'pool',from:uid});
      if(four) notify(target,'xo:invite',{code:four,game:'connect4',from:uid});
      if(code) notify(target,'xo:invite',{code,from:uid});
      await push(store, notify, target, {
        type: 'dm',
        from: uid,
        ref: messageId,
        key: messageId,
      });
    }
    refresh(target);
  });
  action('dm:delivered', async ({ target, ids, deviceId }) => {
    const marked = await conversation(target, (tx, ref) =>
      markDelivered(tx, ref.collection('messages'), uid, ids, deviceId),
    );
    for (const m of marked)
      notify(m.author, 'dm:receipt', { id: m.id, uid, at: m.at });
    return marked.length;
  });
  action('dm:history', async ({ target, before }) => {
    let changed = false;
    const rows = await conversation(target, async (tx, ref, edge) => {
      let query = ref.collection('messages').orderBy('at', 'desc');
      if (before !== undefined) {
        requireThat(Number.isFinite(before), 'Invalid cursor');
        query = query.startAfter(before);
      }
      const docs = await tx.get(query.limit(50));
      if (!before && edge.unread?.[uid]) {
        changed = true;
        tx.set(
          ref,
          { unread: { [uid]: 0 }, readAt: { [uid]: Date.now() } },
          { merge: true },
        );
      }
      return docs.docs.reverse().map((d) => ({
        ...publicMessage(d),
        read: (edge.readAt?.[target] || 0) >= d.get('at'),
      }));
    });
    if (changed) refresh(target);
    return rows;
  });
  action('dm:delete', async ({ target, id }) => {
    requireThat(
      typeof id === 'string' && /^[a-f0-9]{64}$/.test(id),
      'Invalid message',
    );
    await conversation(target, async (tx, ref) => {
      const doc = ref.collection('messages').doc(id);
      requireThat(
        (await tx.get(doc)).get('uid') === uid,
        'Only the author can delete',
      );
      tx.delete(doc);
    });
    refresh(target);
  });
  action('dm:typing', async ({ target }) => {
    await conversation(target, () => true);
    notify(target, 'dm:typing', { uid });
  });
  return (target) => conversation(target, () => true);
}
module.exports = { installSocial, transition };
