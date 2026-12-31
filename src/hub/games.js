'use strict';
const { randomUUID } = require('node:crypto');
const { requireThat } = require('./rooms');
class GameRegistry {
  entries = new Map();
  register(manifest, adapter) {
    const { id, name, minPlayers, maxPlayers, modes, version, path } = manifest;
    requireThat(
      /^[a-z][a-z0-9-]{1,39}$/.test(id) && !this.entries.has(id),
      'Invalid or duplicate game',
    );
    requireThat(
      name &&
        version &&
        /^\/(?!\/)/.test(path) &&
        Number.isInteger(minPlayers) &&
        Number.isInteger(maxPlayers) &&
        minPlayers > 0 &&
        maxPlayers >= minPlayers &&
        Array.isArray(modes) &&
        modes.length,
      'Invalid game manifest',
    );
    if (manifest.matchmaking) {
      const { players, teamSize } = manifest.matchmaking;
      requireThat(
        Number.isInteger(players) &&
          players >= minPlayers &&
          players <= maxPlayers &&
          Number.isInteger(teamSize) &&
          teamSize > 0 &&
          players % teamSize === 0,
        'Invalid matchmaking configuration',
      );
    }
    if (adapter)
      for (const method of ['create', 'input', 'snapshot', 'dispose'])
        requireThat(
          typeof adapter[method] === 'function',
          'Incomplete game adapter',
        );
    this.entries.set(id, { manifest: Object.freeze({ ...manifest }), adapter });
  }
  catalog() {
    return Array.from(this.entries.values(), (x) => x.manifest);
  }
}
class Matchmaker {
  constructor(registry, notify, now = Date.now) {
    this.registry = registry;
    this.notify = notify;
    this.now = now;
  }
  tickets = new Map();
  proposals = new Map();
  sessions = new Map();
  busy = new Map();
  enqueue(players, game, mode, rating = 0) {
    const entry = this.registry.entries.get(game);
    requireThat(
      entry?.adapter &&
        entry.manifest.available &&
        entry.manifest.modes.includes(mode),
      'Matchmaking unavailable for this game',
    );
    const size = entry.manifest.matchmaking.players,
      teamSize = entry.manifest.matchmaking.teamSize || size;
    requireThat(
      players.length &&
        players.length <= teamSize &&
        new Set(players).size === players.length &&
        players.every((uid) => !this.busy.has(uid)),
      'Party unavailable',
    );
    const ticket = {
      id: randomUUID(),
      players: [...players],
      game,
      mode,
      rating,
      since: this.now(),
    };
    this.tickets.set(ticket.id, ticket);
    players.forEach((uid) => this.busy.set(uid, ticket.id));
    this.tryMatch(ticket);
    return ticket.id;
  }
  tryMatch(anchor) {
    if (!this.tickets.has(anchor.id)) return false;
    const entry = this.registry.entries.get(anchor.game);
    const size = entry.manifest.matchmaking.players,
      teamSize = entry.manifest.matchmaking.teamSize || size;
    const baseWindow = entry.manifest.matchmaking.ratingWindow ?? 150;
    const maxWindow = entry.manifest.matchmaking.maxRatingWindow ?? baseWindow + 600;
    const teams = Array.from({ length: size / teamSize }, () => []);
    const picked = [];
    const now = this.now();
    for (const t of this.tickets.values()) {
      if (t.game !== anchor.game || t.mode !== anchor.mode) continue;
      if (anchor.mode === 'ranked') {
        const waitMs = Math.max(0, now - Math.min(t.since, anchor.since));
        const allowed = Math.min(
          maxWindow,
          baseWindow + Math.floor(waitMs / 5000) * 50,
        );
        if (Math.abs(t.rating - anchor.rating) > allowed) continue;
      }
      const team = teams.find(
        (team) => team.length + t.players.length <= teamSize,
      );
      if (team) {
        team.push(...t.players);
        picked.push(t);
      }
    }
    if (teams.flat().length !== size) return false;
    const proposal = {
      id: randomUUID(),
      game: anchor.game,
      mode: anchor.mode,
      teams,
      players: teams.flat(),
      accepted: new Set(),
      expires: now + 20000,
    };
    picked.forEach((t) => this.tickets.delete(t.id));
    this.proposals.set(proposal.id, proposal);
    for (const uid of proposal.players) {
      this.busy.set(uid, proposal.id);
      this.notify(uid, 'match:offer', {
        id: proposal.id,
        expires: proposal.expires,
        game: anchor.game,
      });
    }
    return true;
  }
  matchPending() {
    for (const ticket of [...this.tickets.values()]) {
      if (this.tickets.has(ticket.id)) this.tryMatch(ticket);
    }
  }
  accept(uid, id) {
    const proposal = this.proposals.get(id);
    requireThat(
      proposal?.players.includes(uid) && proposal.expires > this.now(),
      'Match offer expired',
    );
    proposal.accepted.add(uid);
    if (proposal.players.length !== proposal.accepted.size) return;
    const { adapter } = this.registry.entries.get(proposal.game);
    const state = adapter.create({
      teams: proposal.teams,
      mode: proposal.mode,
    });
    this.proposals.delete(id);
    this.sessions.set(id, {
      ...proposal,
      adapter,
      state,
      sequence: new Map(),
      version: 0,
    });
    for (const member of proposal.players)
      this.notify(member, 'match:start', {
        id,
        game: proposal.game,
        roomId: state.roomId,
        path: this.registry.entries.get(proposal.game).manifest.path,
      });
  }
  input(uid, id, seq, action) {
    const session = this.sessions.get(id);
    requireThat(session?.players.includes(uid), 'Session access required');
    requireThat(
      Number.isSafeInteger(seq) && seq > (session.sequence.get(uid) ?? -1),
      'Stale input',
    );
    session.adapter.input(session.state, uid, action);
    session.sequence.set(uid, seq);
    session.version++;
    for (const member of session.players)
      this.notify(member, 'match:state', this.snapshot(member, id));
  }
  snapshot(uid, id) {
    const s = this.sessions.get(id);
    requireThat(s?.players.includes(uid), 'Session access required');
    return {
      id,
      at: this.now(),
      version: s.version,
      acknowledged: s.sequence.get(uid) ?? -1,
      state: s.adapter.snapshot(s.state, uid),
    };
  }
  cancel(uid) {
    const id = this.busy.get(uid);
    const item =
      this.tickets.get(id) || this.proposals.get(id) || this.sessions.get(id);
    if (!item) return;
    item.adapter?.dispose(item.state);
    this.sessions.delete(id);
    this.proposals.delete(id);
    this.tickets.delete(id);
    for (const member of item.players) {
      this.busy.delete(member);
      this.notify(member, 'match:end', { id });
    }
  }
  expire() {
    for (const p of this.proposals.values())
      if (p.expires <= this.now()) this.cancel(p.players[0]);
    this.matchPending();
  }
}
function existingGames() {
  const registry = new GameRegistry();
  for (const [id, name, path, multi, category] of [
    ['ttt', 'Tic-Tac-Toe', '/tictactoeonline', true, 'Strategy'],
    ['pool', '8-Ball Pool', '/pool', true, 'Sports'],
    ['connect4', 'Connect Four', '/connect-four', true, 'Strategy'],
    ['hexafall', 'Hexa Fall', '/hexa-fall', false, 'Puzzle'],
    ['wordquiz', 'Word Quiz', '/wordquiz', false, 'Words'],
  ])
    registry.register({
      id,
      name,
      path,
      description: name,
      thumbnail: null,
      category,
      platforms: ['web'],
      minPlayers: multi ? 2 : 1,
      maxPlayers: multi ? 2 : 1,
      modes: ['casual'],
      multiplayer: multi,
      spectators: false,
      matchmaking: null,
      network: multi ? { transport: 'legacy-socket.io' } : null,
      available: true,
      version: 'legacy',
      assets: { lazy: true },
    });
  const airHockey = require('./airHockey');
  registry.register({
    id: 'air-hockey', name: 'Air Hockey', path: '/play/air-hockey',
    description: 'Fast one-on-one table hockey. First to seven goals wins.',
    thumbnail: null, category: 'Sports', platforms: ['web', 'mobile'],
    minPlayers: 2, maxPlayers: 2, modes: ['casual'], multiplayer: true,
    spectators: false, matchmaking: { players: 2, teamSize: 1 },
    network: { transport: 'socket.io', authoritative: true },
    available: true, version: '1.0.0', assets: { lazy: true },
  }, airHockey);
  return registry;
}
module.exports = { GameRegistry, Matchmaker, existingGames };
// Legacy adapters reserve a private room, then hand gameplay to existing authoritative handlers.
function withLegacyMatches(reserve) {
  const registry = existingGames();
  for (const id of ['ttt', 'connect4', 'pool']) {
    const entry = registry.entries.get(id);
    entry.manifest = Object.freeze({
      ...entry.manifest,
      modes: ['casual', 'ranked'],
      matchmaking: { players: 2, teamSize: 1, ratingWindow: 150 },
    });
    entry.adapter = {
      create: ({ teams, mode }) => reserve(id, teams.flat(), mode),
      input: () => {
        throw Error('Use the registered game input handler');
      },
      snapshot: (state) => ({ roomId: state.roomId }),
      dispose: (state) => state.release(),
    };
  }
  return registry;
}
module.exports.withLegacyMatches = withLegacyMatches;
