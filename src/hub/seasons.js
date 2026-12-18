'use strict';
const { requireThat } = require('./rooms');
const { FieldValue } = require('firebase-admin/firestore');
const GAME = /^[a-z][a-z0-9-]{1,39}$/;
const SEASON = /^\d{4}-Q[1-4]$/;
// Seasons are UTC calendar quarters and roll over without a scheduled job.
const seasonId = (at = Date.now()) => {
  const date = new Date(at);
  return (
    date.getUTCFullYear() + '-Q' + (Math.floor(date.getUTCMonth() / 3) + 1)
  );
};
const table = (store, season, game) =>
  store
    .collection('hubSeasons')
    .doc(season + '_' + game)
    .collection('players');

function eloDelta(ratingA, ratingB, scoreA, k = 32) {
  const expectedA = 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
  return Math.round(k * (scoreA - expectedA));
}

// `writer` is a transaction or batch, so ranks commit with the match record.
// Only ranked results between distinct accounts count.
function recordSeason(writer, store, { game, players, winnerUid, at, ratings }) {
  if (new Set(players).size < 2) return;
  const season = seasonId(at);
  let deltas = null;
  if (ratings && players.length === 2) {
    const [a, b] = players;
    const ra = Number.isFinite(ratings[a]) ? ratings[a] : 1000;
    const rb = Number.isFinite(ratings[b]) ? ratings[b] : 1000;
    const scoreA = !winnerUid ? 0.5 : winnerUid === a ? 1 : 0;
    const deltaA = eloDelta(ra, rb, scoreA);
    deltas = { [a]: deltaA, [b]: -deltaA };
  }
  for (const uid of players) {
    const won = winnerUid === uid;
    const payload = {
      uid,
      games: FieldValue.increment(1),
      wins: FieldValue.increment(won ? 1 : 0),
      losses: FieldValue.increment(winnerUid && !won ? 1 : 0),
      draws: FieldValue.increment(winnerUid ? 0 : 1),
      points: FieldValue.increment(won ? 3 : 0),
    };
    if (deltas && Number.isFinite(deltas[uid])) {
      payload.eloDelta = deltas[uid];
      payload.elo = FieldValue.increment(deltas[uid]);
    }
    writer.set(
      table(store, season, game).doc(uid),
      payload,
      { merge: true },
    );
    // Lets account deletion find every season entry without a group index.
    writer.set(
      store.collection('hubSeasonIndex').doc(uid),
      { keys: FieldValue.arrayUnion(season + '_' + game) },
      { merge: true },
    );
  }
}
async function seasonPoints(store, game, uid, at) {
  const entry = await table(store, seasonId(at), game).doc(uid).get();
  return Number(entry.get('points') || 0);
}
async function seasonRating(store, game, uid, at) {
  const entry = await table(store, seasonId(at), game).doc(uid).get();
  const elo = entry.get('elo');
  if (Number.isFinite(elo)) return 1000 + elo;
  return Number(entry.get('points') || 0);
}
async function eraseSeasons(store, uid) {
  const index = store.collection('hubSeasonIndex').doc(uid);
  for (const key of (await index.get()).get('keys') || [])
    await store
      .collection('hubSeasons')
      .doc(key)
      .collection('players')
      .doc(uid)
      .delete();
  await index.delete();
}
function installSeasons({ uid, store, action }) {
  const pick = ({ game, season = seasonId() }) => {
    requireThat(typeof game === 'string' && GAME.test(game), 'Invalid game');
    requireThat(
      typeof season === 'string' && SEASON.test(season),
      'Invalid season',
    );
    return { game, season, players: table(store, season, game) };
  };
  action('season:leaderboard', async (data) => {
    const { game, season, players } = pick(data);
    const top = await players.orderBy('points', 'desc').limit(20).get();
    const profiles = top.docs.length
      ? await store.getAll(
          ...top.docs.map((d) => store.collection('hubProfiles').doc(d.id)),
        )
      : [];
    const leaders = top.docs.map((d, i) => ({
      // Players who opted out of discovery stay anonymous to others.
      handle:
        d.id === uid || profiles[i].get('discoverable')
          ? profiles[i].get('handle') || 'Player'
          : 'Player',
      you: d.id === uid,
      points: d.get('points'),
      wins: d.get('wins'),
      losses: d.get('losses'),
      draws: d.get('draws'),
    }));
    return { game, season, leaders };
  });
  action('season:friends', async data => {
    const {game, season, players} = pick(data);
    const links = await store.collection('hubEdges').where('members','array-contains',uid).limit(100).get();
    const ids = [uid, ...links.docs.filter(d=>d.get('state')==='friends' && !d.get('blocked')?.length)
      .map(d=>d.get('members').find(id=>id!==uid))];
    const scores=await store.getAll(...ids.map(id=>players.doc(id)));
    const profiles=await store.getAll(...ids.map(id=>store.collection('hubProfiles').doc(id)));
    const leaders=scores.map((d,i)=>({you:d.id===uid,handle:profiles[i].get('handle')||'Player',
      points:d.get('points')||0,wins:d.get('wins')||0,losses:d.get('losses')||0,draws:d.get('draws')||0}));
    return {game,season,leaders:leaders.sort((a,b)=>b.points-a.points)};
  });
  action('season:me', async (data) => {
    const { game, season, players } = pick(data);
    const entry = await players.doc(uid).get();
    if (!entry.exists)
      return { game, season, rank: null, points: 0, elo: 1000, games: 0 };
    const { points, wins, losses, draws, games, elo } = entry.data();
    const above = await players.where('points', '>', points).count().get();
    return {
      game,
      season,
      rank: above.data().count + 1,
      points,
      elo: 1000 + (Number.isFinite(elo) ? elo : 0),
      wins,
      losses,
      draws,
      games,
    };
  });
}
module.exports = {
  seasonId,
  eloDelta,
  recordSeason,
  seasonPoints,
  seasonRating,
  eraseSeasons,
  installSeasons,
};
