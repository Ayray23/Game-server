function simulation({
  tickHz = 30,
  updateHz = 10,
  step,
  send,
  capture,
  encode = (x) => x,
  historyMs = 250,
  clock = () => performance.now(),
}) {
  if (!(tickHz >= 1 && tickHz <= 120 && updateHz >= 1 && updateHz <= tickHz))
    throw Error('Invalid simulation rates');
  let previous = clock(),
    accumulator = 0,
    lastUpdate = previous,
    tick = 0,
    rate = updateHz;
  const frames = [];
  function advance() {
    const now = clock(),
      dt = 1000 / tickHz;
    accumulator += Math.min(4 * dt, Math.max(0, now - previous));
    previous = now;
    while (accumulator >= dt) {
      step(dt / 1000, ++tick);
      accumulator -= dt;
    }
    if (now - lastUpdate < 1000 / rate) return;
    lastUpdate = now;
    const snapshot = capture(tick);
    frames.push({ at: now, snapshot });
    while (frames.length > 1 && frames[0].at < now - historyMs) frames.shift();
    send(encode(snapshot), { tick, at: Date.now() });
  }
  const timer = setInterval(advance, 1000 / tickHz).unref();
  return {
    advance,
    setRate(hz) {
      if (!Number.isFinite(hz) || hz < 1 || hz > tickHz)
        throw Error('Invalid update rate');
      rate = hz;
    },
    historyAt(time) {
      return frames.findLast((f) => f.at <= time)?.snapshot;
    },
    dispose() {
      clearInterval(timer);
      frames.length = 0;
    },
  };
}
module.exports = { simulation };
