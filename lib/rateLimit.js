/**
 * Creates a lightweight per-IP sliding-window rate limiter with unref'd cleanup.
 */
export function createRateLimiter({ windowMs = 60_000, max = 20 } = {}) {
  const hits = new Map();

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, fresh);
      }
    }
  }, Math.max(windowMs, 10_000));

  cleanupInterval.unref();

  return {
    check(key) {
      if (max <= 0) {
        return { allowed: true, remaining: Infinity, retryAfterSec: 0 };
      }

      const now = Date.now();
      const prev = hits.get(key) || [];
      const active = prev.filter((ts) => now - ts < windowMs);

      if (active.length >= max) {
        const oldest = active[0];
        const retryAfterMs = Math.max(1000, windowMs - (now - oldest));
        hits.set(key, active);
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.ceil(retryAfterMs / 1000),
        };
      }

      active.push(now);
      hits.set(key, active);
      return {
        allowed: true,
        remaining: Math.max(0, max - active.length),
        retryAfterSec: 0,
      };
    },

    close() {
      clearInterval(cleanupInterval);
      hits.clear();
    },
  };
}
