'use strict';
const { shortText, requireThat } = require('./rooms');
function installAdmin({
  action,
  uid,
  claims,
  auth,
  store,
  rooms,
  announce,
  notify,
  ns,
  registry,
  queue,
  settings,
}) {
  const log = store.collection('hubAudit'),
    reports = store.collection('hubReports');
  const admin = (name, fn) =>
    action('admin:' + name, async (data) => {
      requireThat(claims.admin === true, 'Administrator access required');
      return fn(data);
    });
  const record = (operation, target) =>
    log.add({ uid, operation, target, at: Date.now() });
  action('report:create', async ({ target, reason }) => {
    const subject = shortText(target, 128);
    requireThat(!subject.includes('/') && subject !== uid, 'Invalid player');
    await reports.add({
      uid,
      target: subject,
      reason: shortText(reason, 500),
      at: Date.now(),
      open: true,
    });
  });
  admin('overview', async ({ cursor }) => {
    const [users, audit, flags] = await Promise.all([
      auth.listUsers(100, cursor),
      log.orderBy('at', 'desc').limit(30).get(),
      reports.where('open', '==', true).limit(30).get(),
    ]);
    return {
      next: users.pageToken || null,
      users: users.users.map((p) => ({
        uid: p.uid,
        name: p.displayName || p.uid,
        disabled: p.disabled,
        role: p.customClaims?.admin ? 'admin' : 'player',
        status: p.customClaims?.banned
          ? 'banned'
          : p.customClaims?.suspended
            ? 'suspended'
            : 'active',
      })),
      reports: flags.docs.map((d) => ({ id: d.id, ...d.data() })),
      audit: audit.docs.map((d) => d.data()),
      rooms: [...rooms.rooms.values()].map((r) => ({
        id: r.id,
        name: r.name,
        members: r.members.length,
      })),
      games: registry.catalog().map((g) => ({
        ...g,
        available: settings.games?.[g.id] !== false && g.available,
      })),
      matches: queue.sessions.size,
      maintenance: settings.maintenance,
    };
  });
  admin('account', async ({ target, status }) => {
    requireThat(
      target !== uid && ['active', 'suspended', 'banned'].includes(status),
      'Invalid account change',
    );
    const person = await auth.getUser(target);
    requireThat(!person.customClaims?.admin, 'Privileged account');
    await record('account:' + status, target);
    const blocked = store.collection('hubRestrictions').doc(target);
    if (status !== 'active') await blocked.set({ status, at: Date.now() });
    await auth.setCustomUserClaims(target, {
      ...person.customClaims,
      banned: status === 'banned',
      suspended: status === 'suspended',
    });
    await auth.updateUser(target, { disabled: status !== 'active' });
    if (status === 'active') await blocked.delete();
    if (status !== 'active') {
      await auth.revokeRefreshTokens(target);
      announce(rooms.leave(target));
      ns.in('user:' + target).disconnectSockets(true);
      for (const socket of ns.server.of('/').sockets.values())
        if (socket.data.uid === target) socket.disconnect(true);
    }
  });
  admin('closeRoom', async ({ id }) => {
    const r = rooms.rooms.get(id);
    requireThat(r, 'Room unavailable');
    await record('closeRoom', id);
    for (const { uid: member } of [...r.members]) {
      rooms.leave(member);
      notify(member, 'hub:v1:room:state', null);
    }
    announce();
  });
  admin('resolve', async ({ id }) => {
    requireThat(
      typeof id === 'string' && /^[\w-]+$/.test(id),
      'Invalid report',
    );
    // Drops any copied private message once the report is closed.
    await reports.doc(id).update({ open: false, text: '' });
    await record('resolve', id);
  });
  admin('game', async ({ id, enabled }) => {
    requireThat(
      registry.entries.has(id) && typeof enabled === 'boolean',
      'Invalid game',
    );
    await store
      .collection('hubConfig')
      .doc('platform')
      .set({ games: { [id]: enabled } }, { merge: true });
    settings.games = { ...settings.games, [id]: enabled };
    await record(enabled ? 'enableGame' : 'disableGame', id);
  });
  admin('maintenance', async ({ enabled }) => {
    requireThat(typeof enabled === 'boolean', 'Invalid maintenance setting');
    await store
      .collection('hubConfig')
      .doc('platform')
      .set({ maintenance: enabled }, { merge: true });
    settings.maintenance = enabled;
    await record('maintenance', String(enabled));
  });
  admin('moderate', async ({ id }) => {
    const r = rooms.rooms.get(id);
    requireThat(r, 'Room unavailable');
    await record('clearRoomChat', id);
    r.messages = [];
    r.version++;
    announce(r);
  });
}
module.exports = { installAdmin };
