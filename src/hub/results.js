const { requireThat } = require('./rooms');
const { FieldValue } = require('firebase-admin/firestore');
const { recordSeason } = require('./seasons');
async function recordOutcome(store, session) {
  const {
    id,
    game,
    players,
    mode,
    outcome: { winnerUid },
  } = session;
  requireThat(
    winnerUid === null || players.includes(winnerUid),
    'Invalid outcome',
  );
  const match = store.collection('matches').doc(id);
  return store.runTransaction(async (tx) => {
    if ((await tx.get(match)).exists) return false;
    tx.create(match, {
      game,
      playerUids: players,
      winnerUid,
      result: winnerUid ? 'win' : 'draw',
      createdAt: FieldValue.serverTimestamp(),
    });
    for (const uid of players) {
      const field =
        winnerUid === null ? 'draws' : winnerUid === uid ? 'wins' : 'losses';
      tx.set(
        store.collection('players').doc(uid),
        {
          totalGames: FieldValue.increment(1),
          [field]: FieldValue.increment(1),
          points: FieldValue.increment(winnerUid === uid ? 3 : 0),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    }
    if (mode === 'ranked')
      recordSeason(tx, store, { game, players, winnerUid });
    return true;
  });
}
module.exports = { recordOutcome };
