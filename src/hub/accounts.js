const { requireThat } = require('./rooms');
const { eraseSeasons } = require('./seasons');
const { FieldValue } = require('firebase-admin/firestore');
function deletionWorker({ store, auth, onDisable }) {
  const jobs = store.collection('hubDeletionJobs'),
    running = new Set();
  async function erase(uid) {
    if (running.has(uid)) return;
    running.add(uid);
    try {
      try {
        await auth.updateUser(uid, { disabled: true });
      } catch (e) {
        if (e.code !== 'auth/user-not-found') throw e;
      }
      onDisable(uid);
      const edges = await store
        .collection('hubEdges')
        .where('members', 'array-contains', uid)
        .get();
      for (const d of edges.docs) await store.recursiveDelete(d.ref);
      // `former` covers groups the player left before deleting the account.
      for (const field of ['members', 'former']) {
        const groups = await store
          .collection('hubGroups')
          .where(field, 'array-contains', uid)
          .get();
        for (const d of groups.docs) {
          const messages = await d.ref.collection('messages').get();
          for (const m of messages.docs) {
            if (m.get('uid') === uid) await m.ref.delete();
            else if (m.get('delivered')?.[uid])
              await m.ref.update({ ['delivered.' + uid]: FieldValue.delete() });
          }
          await d.ref.update({
            members: FieldValue.arrayRemove(uid),
            former: FieldValue.arrayRemove(uid),
          });
        }
      }
      // Reports stay for moderators; the copied message text does not.
      const reported = await store
        .collection('hubReports')
        .where('target', '==', uid)
        .get();
      for (const d of reported.docs)
        if (d.get('type') === 'message') await d.ref.update({ text: '' });
      await store.recursiveDelete(store.collection('hubInboxes').doc(uid));
      await store.collection('hubMutes').doc(uid).delete();
      await eraseSeasons(store, uid);
      await store.collection('xoLoginNames').doc(uid).delete();
      await store.collection('xoProgress').doc(uid).delete();
      const ref = store.collection('hubProfiles').doc(uid);
      await store.runTransaction(async (tx) => {
        const p = await tx.get(ref);
        if (p.exists)
          tx.delete(store.collection('hubHandles').doc(p.get('handle')));
        tx.delete(ref);
        tx.delete(store.collection('players').doc(uid));
      });
      try {
        await auth.deleteUser(uid);
      } catch (e) {
        if (e.code !== 'auth/user-not-found') throw e;
      }
      await jobs.doc(uid).delete();
    } finally {
      running.delete(uid);
    }
  }
  const retry = setInterval(async () => {
    try {
      const docs = await jobs.limit(10).get();
      for (const d of docs.docs) await erase(d.id);
    } catch {
      console.error('Account deletion retry pending');
    }
  }, 60000).unref();
  return {
    register(action, claims) {
      action('account:delete', async ({ confirmation }) => {
        requireThat(
          confirmation === 'DELETE' && !claims.admin,
          'Deletion unavailable',
        );
        requireThat(
          Date.now() / 1000 - claims.auth_time <= 300,
          'Sign out and sign in again to delete your account',
        );
        const batch = store.batch();
        batch.set(jobs.doc(claims.uid), { at: Date.now() });
        batch.set(store.collection('hubRestrictions').doc(claims.uid), {
          status: 'deleting',
        });
        await batch.commit();
        setImmediate(() =>
          erase(claims.uid).catch(() =>
            console.error('Deletion job queued for retry'),
          ),
        );
        return true;
      });
    },
    close() {
      clearInterval(retry);
    },
  };
}
module.exports = { deletionWorker };
