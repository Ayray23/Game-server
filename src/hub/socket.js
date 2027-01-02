'use strict';
const { Rooms, requireThat } = require('./rooms');
const { EVENTS } = require('./protocol');
const { installSocial, pairId } = require('./social');
const { installNotifications } = require('./notifications');
const { installSeasons, seasonRating } = require('./seasons');
const { installModeration, requireUnmuted } = require('./moderation');
const { createAnalytics } = require('./analytics');
function attachHub(io, { verify, store, auth, reserve, grace = 60000 }) {
  const ns = io.of('/hub'),
    rooms = new Rooms(),
    timers = new Map(),
    connections = new Map(),
    budgets = new Map(),
    analytics = createAnalytics(store);
  const userChannel = (uid) => 'user:' + uid;
  const notify = (uid, event, data) =>
    ns.to(userChannel(uid)).emit(event, data);
  const settings = { maintenance: false };
  const stopConfig = store
    ?.collection('hubConfig')
    .doc('platform')
    .onSnapshot(
      (s) => {
        settings.maintenance = s.get('maintenance') === true;
        settings.games = s.get('games') || {};
      },
      () => console.error('Hub configuration listener unavailable'),
    );
  const voice = require('./voice').createVoice(ns, rooms);
  const announce = (room) => {
    voice.roomChanged();
    for (const m of room?.members || []) notify(m.uid, EVENTS.ROOM_STATE, room);
    ns.emit('hub:discovery', rooms.discover());
  };
  const { existingGames, Matchmaker } = require('./games');
  const registry = reserve
      ? require('./games').withLegacyMatches(reserve)
      : existingGames(),
    queue = new Matchmaker(registry, notify);
  const deletion =
    store && auth
      ? require('./accounts').deletionWorker({
          store,
          auth,
          onDisable: (uid) => {
            queue.cancel(uid);
            announce(rooms.leave(uid));
            ns.in(userChannel(uid)).disconnectSockets(true);
            for (const client of io.of('/').sockets.values())
              if (client.data.uid === uid) client.disconnect(true);
          },
        })
      : null;
  const sweep = setInterval(() => {
    queue.expire();
    for (const [uid, b] of budgets)
      if (!connections.has(uid) && Date.now() - b.refill > 60000 && !b.pending)
        budgets.delete(uid);
  }, 1000).unref();
  ns.use(async (socket, next) => {
    try {
      const claims = await verify(socket.handshake.auth?.token);
      requireThat(
        claims.uid &&
          !claims.banned &&
          !claims.suspended &&
          claims.exp * 1000 > Date.now(),
        'Account unavailable',
      );
      socket.data.claims = claims;
      next();
    } catch {
      next(new Error('Sign-in required or account unavailable'));
    }
  });
  ns.on('connection', (socket) => {
    const { uid, name, exp, admin } = socket.data.claims;
    const expire = setTimeout(
      () => socket.disconnect(true),
      exp * 1000 - Date.now(),
    );
    socket.join(userChannel(uid));
    analytics.count('connections');
    connections.set(uid, (connections.get(uid) || 0) + 1);
    clearTimeout(timers.get(uid));
    timers.delete(uid);
    const presenceChanged = async (offline) => {
      if (!store) return;
      const profile = store.collection('hubProfiles').doc(uid);
      if (!(await profile.get()).get('showPresence')) return;
      if (offline) await profile.update({ lastSeen: Date.now() });
      const peers = await store
        .collection('hubEdges')
        .where('members', 'array-contains', uid)
        .limit(100)
        .get();
      for (const edge of peers.docs)
        if (edge.get('state') === 'friends')
          notify(
            edge.get('members').find((id) => id !== uid),
            'social:changed',
          );
    };
    if (connections.get(uid) === 1)
      presenceChanged(false).catch(() =>
        console.warn('Presence update unavailable'),
      );
    const bucket = budgets.get(uid) || {
      tokens: 60,
      refill: Date.now(),
      pending: 0,
    };
    budgets.set(uid, bucket);
    function action(event, fn) {
      socket.on(event, async (data, ack) => {
        if (typeof ack !== 'function') return;
        const now = Date.now();
        bucket.tokens = Math.min(
          60,
          bucket.tokens + (now - bucket.refill) / (event === 'match:input' ? 50 : 250),
        );
        bucket.refill = now;
        if (bucket.tokens < 1 || bucket.pending >= 8)
          return ack({ error: 'Please slow down' });
        bucket.tokens--;
        bucket.pending++;
        try {
          requireThat(
            data && typeof data === 'object' && !Array.isArray(data),
            'Invalid request',
          );
          requireThat(
            !settings.maintenance ||
              admin === true ||
              [
                EVENTS.SNAPSHOT,
                'hub:ping',
                EVENTS.LEAVE_ROOM,
                'voice:leave',
                'call:end',
              ].includes(event),
            'Hub maintenance in progress',
          );
          const value = await fn(data);
          ack({ ok: true, value: value ?? null, at: now });
        } catch (err) {
          ack({ error: err.code ? 'Service unavailable' : err.message });
        } finally {
          bucket.pending--;
        }
      });
    }
    action(EVENTS.SNAPSHOT, () => ({
      room: rooms.current(uid) || null,
      rooms: rooms.discover(),
      admin: admin === true,
    }));
    action(EVENTS.CREATE_ROOM, (d) => {
      announce(rooms.create(uid, name || 'Player', d));
      analytics.count('partiesCreated');
    });
    action(EVENTS.JOIN_ROOM, (d) =>
      announce(rooms.join(uid, name || 'Player', d)),
    );
    action(EVENTS.LEAVE_ROOM, () => {
      announce(rooms.leave(uid));
      notify(uid, EVENTS.ROOM_STATE, null);
    });
    action(EVENTS.READY, (d) => announce(rooms.ready(uid, d.ready)));
    action(EVENTS.CHAT, async (d) => {
      if (store) await requireUnmuted(store, uid);
      const r = rooms.chat(uid, d.text, d.requestId);
      if (!r) return;
      for (const member of r.members)
        notify(member.uid, 'hub:room:delta', {
          id: r.id,
          version: r.version,
          message: r.messages.at(-1),
        });
    });
    action('hub:lock', (d) => announce(rooms.settings(uid, d)));
    action('hub:kick', ({ target }) => {
      const r = rooms.member(uid);
      requireThat(
        r.host === uid && target !== uid && rooms.current(target) === r,
        'Host access required',
      );
      announce(rooms.leave(target));
      notify(target, EVENTS.ROOM_STATE, null);
    });
    action('game:list', () =>
      registry.catalog().map((g) => ({
        ...g,
        available: g.available && settings.games?.[g.id] !== false,
      })),
    );
    action('match:queue', async ({ game, mode, party }) => {
      requireThat(settings.games?.[game] !== false, 'Game unavailable');
      let members = [uid];
      if (party) {
        const r = rooms.member(uid);
        requireThat(r.host === uid, 'Host access required');
        const players = r.members.filter((p) => !p.spectator);
        requireThat(
          players.every((p) => p.ready && connections.has(p.uid)),
          'All party members must be ready',
        );
        members = players.map((p) => p.uid);
      }
      // Ranked pairing uses this season's Elo rating for the chosen game.
      const rating =
        mode === 'ranked' && store && registry.entries.has(game)
          ? await seasonRating(store, game, uid)
          : 1000;
      return queue.enqueue(members, game, mode, rating);
    });
    action('match:cancel', () => queue.cancel(uid));
    action('match:accept', ({ id }) => queue.accept(uid, id));
    action('match:snapshot', ({ id }) => queue.snapshot(uid, id));
    action('match:input', async ({ id, seq, input }) => {
      const session = queue.sessions.get(id);
      requireThat(session?.players.includes(uid), 'Session access required');
      if (!session.outcome) {
        queue.input(uid, id, seq, input);
        session.outcome = session.adapter.outcome?.(session.state) || null;
      }
      if (session.outcome) {
        requireThat(store, 'Result storage unavailable');
        if (await require('./results').recordOutcome(store, session))
          analytics.count('matches_' + session.game);
        if (queue.sessions.get(id) === session) queue.cancel(uid);
      }
    });
    action('hub:ping', () => Date.now());
    action('hub:health', () => {
      requireThat(admin === true, 'Administrator access required');
      return {
        connections: ns.sockets.size,
        online: connections.size,
        rooms: rooms.rooms.size,
        uptime: Math.floor(process.uptime()),
      };
    });
    if (store) {
      installNotifications({ uid, store, action, notify });
      action('leaderboard:global', async () => {
        const top = await store.collection('players').orderBy('points', 'desc').limit(20).get();
        if (!top.docs.length) return [];
        const profiles = await store.getAll(...top.docs.map(d => store.collection('hubProfiles').doc(d.id)));
        return top.docs.map((d, i) => {
          const profile = profiles[i].data() || {};
          const visible = d.id === uid || profile.discoverable === true;
          return {
            handle: visible ? (profile.handle || d.get('username') || 'Player') : 'Player',
            you: d.id === uid,
            points: d.get('points') || 0,
            wins: d.get('wins') || 0,
            losses: d.get('losses') || 0,
            draws: d.get('draws') || 0,
          };
        });
      });
      installSeasons({ uid, store, action });
      installModeration({
        uid,
        claims: socket.data.claims,
        store,
        action,
        notify,
        pairId,
        count: analytics.count,
      });
      action('admin:analytics', ({ days }) => {
        requireThat(admin === true, 'Administrator access required');
        return analytics.history(days);
      });
      socket.data.canCall = installSocial({
        uid,
        displayName: name,
        store,
        action,
        notify,
        rooms,
        connections,
        voice,
        count: analytics.count,
      });
    }
    if (store && auth)
      require('./admin').installAdmin({
        action,
        uid,
        claims: socket.data.claims,
        auth,
        store,
        rooms,
        announce,
        notify,
        ns,
        registry,
        queue,
        settings,
      });
    deletion?.register(action, socket.data.claims);
    voice.attach(socket, action, uid);
    socket.on('disconnect', () => {
      clearTimeout(expire);
      const count = connections.get(uid) - 1;
      if (count) {
        connections.set(uid, count);
        return;
      }
      connections.delete(uid);
      presenceChanged(true).catch(() =>
        console.warn('Presence update unavailable'),
      );
      if (!queue.sessions.has(queue.busy.get(uid))) queue.cancel(uid);
      if (rooms.current(uid))
        timers.set(
          uid,
          setTimeout(() => {
            timers.delete(uid);
            announce(rooms.leave(uid));
          }, grace).unref(),
        );
    });
  });
  return {
    rooms,
    queue,
    analytics,
    close() {
      analytics.close();
      deletion?.close();
      stopConfig?.();
      clearInterval(sweep);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
module.exports = { attachHub };
