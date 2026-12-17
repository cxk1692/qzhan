// Flood shield (2026-11-06: millions of POST /actions getStorefront on aiqq.io; docs/refactor/flood-2026-11-06.md).
// getStorefront reads every product on every call, so a flood of it filled the memory. In normal traffic this does nothing:
// every call is computed fresh, so a change in the admin shows at once. Only while the calls pass hotPerSecond does one
// computed answer per key serve everybody for ttlMs, and calls arriving during the computation wait for that same one.
// Plain code with no imports, so the clock can be faked in tests.
export type FloodShieldOptions = {
  /** more calls than this within one second turn the shield on */
  hotPerSecond: number;
  /** how long one answer is served, and how long the shield stays on after the last busy second */
  ttlMs: number;
  /** different answers kept at once; the oldest goes first */
  maxKeys: number;
  now?: () => number;
};

export function createFloodShield(o: FloodShieldOptions) {
  const now = o.now ?? Date.now;
  let windowAt = 0;
  let inWindow = 0;
  let hotUntil = 0;
  const kept = new Map<string, { at: number; body: Promise<string> }>();
  return {
    /** Count one call. True while the shield is on. */
    hit(): boolean {
      const t = now();
      if (t - windowAt >= 1000) {
        windowAt = t;
        inWindow = 0;
      }
      inWindow++;
      if (inWindow > o.hotPerSecond) hotUntil = t + o.ttlMs;
      if (t < hotUntil) return true;
      kept.clear();
      return false;
    },
    /** The kept answer for this key, or a new one. A failed computation is not kept: the next call tries again. */
    get(key: string, compute: () => Promise<string>): Promise<string> {
      const t = now();
      const had = kept.get(key);
      if (had && t - had.at < o.ttlMs) return had.body;
      kept.delete(key);
      if (kept.size >= o.maxKeys) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
      }
      const entry = { at: t, body: compute() };
      kept.set(key, entry);
      entry.body.catch(() => {
        if (kept.get(key) === entry) kept.delete(key);
      });
      return entry.body;
    },
  };
}
