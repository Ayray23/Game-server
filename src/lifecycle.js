// How long a dropped player's seat is held, and tracking of result writes so a
// restart never exits while one is still in flight.
function seatHoldMs(value = process.env.SEAT_HOLD_SECONDS) {
  const seconds = Number(value);
  if (!value || !Number.isFinite(seconds)) return 60000;
  return Math.min(300, Math.max(15, Math.round(seconds))) * 1000;
}

function createWriteTracker() {
  const pending = new Set();
  return {
    track(promise) {
      pending.add(promise);
      const done = () => pending.delete(promise);
      promise.then(done, done);
      return promise;
    },
    async flush(timeoutMs = 10000) {
      let timer;
      const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
      const settled = Promise.allSettled([...pending]).then(() => true);
      const result = await Promise.race([settled, limit]);
      clearTimeout(timer);
      return result;
    },
  };
}

module.exports = { seatHoldMs, createWriteTracker };
