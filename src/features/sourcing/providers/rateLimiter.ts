/**
 * A token-bucket rate limiter. `acquire()` resolves when a token is available,
 * WAITING (not failing) when the bucket is empty — so callers pace themselves to
 * `perMinute` instead of bursting past a provider's limit and getting 429s.
 *
 * The bucket starts full (`burst`, default = perMinute) and refills continuously,
 * so a fresh limiter lets an initial burst through, then settles to the steady
 * rate. It is PER-PROCESS: correct for a single worker; a multi-process
 * deployment would need a shared (e.g. Redis) limiter to keep a GLOBAL cap. See
 * docs/09-enrichment-service-plan.md.
 */
export interface RateLimiter {
  acquire(): Promise<void>;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const createRateLimiter = (opts: {
  perMinute: number;
  burst?: number;
}): RateLimiter => {
  const capacity = opts.burst ?? opts.perMinute;
  const refillPerMs = opts.perMinute / 60_000; // tokens added per millisecond
  let tokens = capacity;
  let lastRefill = Date.now();

  const refill = (): void => {
    const now = Date.now();
    tokens = Math.min(capacity, tokens + (now - lastRefill) * refillPerMs);
    lastRefill = now;
  };

  const acquire = async (): Promise<void> => {
    // Refill, take a token if one's available, else wait for one to accrue and
    // retry. The refill+check+decrement runs synchronously (no await between), so
    // concurrent callers can't over-draw the bucket.
    for (;;) {
      refill();
      if (tokens >= 1) {
        tokens -= 1;
        return;
      }
      const waitMs = Math.ceil((1 - tokens) / refillPerMs);
      await sleep(waitMs);
    }
  };

  return { acquire };
};
