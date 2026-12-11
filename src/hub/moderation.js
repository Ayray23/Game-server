'use strict';
const { requireThat, shortText } = require('./rooms');
const { hash, push } = require('./notifications');
const REMOVED = '[Removed by a moderator]';
const validUid = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  !value.includes('/');

async function requireUnmuted(store, uid) {
  const until = (await store.collection('hubMutes').doc(uid).get()).get(
    'until',
  );
  requireThat(
    !(until > Date.now()),
    'Messaging is restricted for your account',
  );
}

// Administrators never browse private conversations. They see only the single
// message a participant reported, copied into the report until it is closed.
function installModeration({
  uid,
  claims,
  store,
  action,
  notify,
  pairId,
  count,
}) {
  const reports = store.collection('hubReports');
  const log = (operation, target) =>
    store
      .collection('hubAudit')
      .add({ uid, operation, target, at: Date.now() });
  const admin = (name, fn) =>
    action('admin:' + name, async (data) => {
      requireThat(claims.admin === true, 'Administrator access required');
      return fn(data);
    });

  action('report:message', async ({ scope, target, group, id, reason }) => {
    requireThat(
      typeof id === 'string' && /^[a-f0-9]{64}$/.test(id),
      'Invalid message',
    );
    let parent;
    if (scope === 'dm') {
      requireThat(validUid(target) && target !== uid, 'Invalid player');
      parent = store.collection('hubEdges').doc(pairId(uid, target));
    } else {
      requireThat(
        scope === 'group' &&
          typeof group === 'string' &&
          /^[\w-]{8,64}$/.test(group),
        'Invalid conversation',
      );
      parent = store.collection('hubGroups').doc(group);
    }
    const ref = parent.collection('messages').doc(id);
    const why = shortText(reason, 500);
    const report = reports.doc(hash(uid, ref.path));
    await store.runTransaction(async (tx) => {
      // Blocking must not prevent reporting, so only membership is required.
      const [conversation, message, existing] = await tx.getAll(
        parent,
        ref,
        report,
      );
      requireThat(
        conversation.get('members')?.includes(uid) && message.exists,
        'Message unavailable',
      );
      requireThat(message.get('uid') !== uid, 'Invalid player');
      if (existing.exists) return;
      tx.create(report, {
        type: 'message',
        uid,
        target: message.get('uid'),
        reason: why,
        text: message.get('text'),
        messagePath: ref.path,
        at: Date.now(),
        open: true,
      });
      count('reports');
    });
  });

  admin('message', async ({ id, decision }) => {
    requireThat(
      typeof id === 'string' &&
        /^[a-f0-9]{64}$/.test(id) &&
        ['remove', 'dismiss'].includes(decision),
      'Invalid report',
    );
    const report = reports.doc(id);
    const author = await store.runTransaction(async (tx) => {
      const found = await tx.get(report);
      requireThat(
        found.get('type') === 'message' && found.get('open'),
        'Report unavailable',
      );
      const message = store.doc(found.get('messagePath'));
      const current = await tx.get(message);
      if (decision === 'remove' && current.exists)
        tx.update(message, { text: REMOVED, removed: true });
      tx.update(report, { open: false, decision, text: '' });
      return found.get('target');
    });
    await log('message:' + decision, id);
    if (decision === 'remove')
      await push(store, notify, author, { type: 'message-removed', key: id });
  });

  admin('mute', async ({ target, hours }) => {
    requireThat(validUid(target) && target !== uid, 'Invalid player');
    requireThat(
      Number.isInteger(hours) && hours >= 0 && hours <= 720,
      'Choose 0–720 hours',
    );
    const ref = store.collection('hubMutes').doc(target);
    await log('mute:' + hours, target);
    if (!hours) return ref.delete().then(() => {});
    const until = Date.now() + hours * 3600000;
    await ref.set({ until });
    await push(store, notify, target, { type: 'muted', key: until });
  });
}
module.exports = { installModeration, requireUnmuted, REMOVED };
