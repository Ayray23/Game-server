const MOVE_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const MAX_REMEMBERED_MOVES = 64;

/**
 * Execute a client move at most once per player seat.
 * The seat object survives a short Socket.IO reconnect, so retries with the
 * same moveId receive the original acknowledgement instead of applying twice.
 */
function acknowledgeMove(seat, moveId, apply, getVersion = () => 0) {
  if (!seat || typeof moveId !== 'string' || !MOVE_ID_PATTERN.test(moveId)) {
    return { ok: false, error: 'INVALID_MOVE_ID' };
  }

  const cache = seat.moveAcks || (seat.moveAcks = new Map());
  const previous = cache.get(moveId);
  if (previous) return { ...previous, duplicate: true };

  let accepted = false;
  try {
    accepted = apply() === true;
  } catch {
    accepted = false;
  }

  if (!accepted) {
    return { ok: false, moveId, error: 'MOVE_REJECTED', version: getVersion() };
  }

  const response = { ok: true, moveId, version: getVersion() };
  cache.set(moveId, response);
  while (cache.size > MAX_REMEMBERED_MOVES) {
    cache.delete(cache.keys().next().value);
  }
  return response;
}

module.exports = { acknowledgeMove, MAX_REMEMBERED_MOVES };
