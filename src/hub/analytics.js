'use strict';
const { requireThat } = require('./rooms');
const { FieldValue } = require('firebase-admin/firestore');
const day = (at) => new Date(at).toISOString().slice(0, 10);

// Daily totals only: no identities or content. Counts are buffered so busy
// periods cost one write per day document per flush.
function createAnalytics(store, { interval = 60000, now = Date.now } = {}) {
  const pending = new Map();
  function count(metric, by = 1) {
    if (!store) return;
    const key = day(now());
    const bucket = pending.get(key) || {};
    bucket[metric] = (bucket[metric] || 0) + by;
    pending.set(key, bucket);
  }
  async function flush() {
    const batch = [...pending];
    pending.clear();
    for (const [key, bucket] of batch) {
      try {
        await store
          .collection('hubAnalytics')
          .doc(key)
          .set(
            Object.fromEntries(
              Object.entries(bucket).map(([metric, value]) => [
                metric,
                FieldValue.increment(value),
              ]),
            ),
            { merge: true },
          );
      } catch {
        for (const [metric, value] of Object.entries(bucket)) {
          const retry = pending.get(key) || {};
          retry[metric] = (retry[metric] || 0) + value;
          pending.set(key, retry);
        }
        console.warn('Analytics flush pending');
      }
    }
  }
  async function history(days = 30) {
    requireThat(
      Number.isInteger(days) && days >= 1 && days <= 90,
      'Choose 1–90 days',
    );
    await flush();
    const keys = Array.from({ length: days }, (_, i) =>
      day(now() - (days - 1 - i) * 86400000),
    );
    const docs = await store.getAll(
      ...keys.map((key) => store.collection('hubAnalytics').doc(key)),
    );
    return docs.map((d, i) => ({ day: keys[i], ...(d.data() || {}) }));
  }
  const timer = setInterval(flush, interval).unref();
  return {
    count,
    flush,
    history,
    close() {
      clearInterval(timer);
      return flush();
    },
  };
}
module.exports = { createAnalytics };
