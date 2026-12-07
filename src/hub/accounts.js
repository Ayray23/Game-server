const { requireThat } = require('./rooms');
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
      for (const collection of ['hubEdges', 'hubGroups']) {
        const docs = await store
          .collection(collection)
          .where('members', 'array-contains', uid)
          .get();
        for (const d of docs.docs) {
          if (collection === 'hubEdges') {
            await store.recursiveDelete(d.ref);
            continue;
          }
          const messages = await d.ref
            .collection('messages')
            .where('uid', '==', uid)
            .get();
          for (const m of messages.docs) await m.ref.delete();
          await d.ref.update({
            members: require('firebase-admin/firestore').FieldValue.arrayRemove(
              uid,
            ),
          });
        }
      }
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
