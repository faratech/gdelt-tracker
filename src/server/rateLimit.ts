/** Fixed windows in start order. A hit never extends a window. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  private readonly capacity: number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now, capacity = 100_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.capacity = capacity;
  }

  /** Count one request. Returns seconds to wait, or 0 if it is allowed. */
  hit(client: string): number {
    const now = this.now();
    let window = this.windows.get(client);
    if (!window || now - window.start >= this.windowMs) {
      // Bound maintenance on the request path even after a long idle period.
      // Delete then reinsert renewed keys so the oldest window stays first.
      if (window) this.windows.delete(client);
      let budget = 16;
      for (const [key, oldest] of this.windows) {
        const left = oldest.start + this.windowMs - now;
        if (left > 0) {
          if (this.windows.size >= this.capacity) return Math.ceil(left / 1000);
          break;
        }
        this.windows.delete(key);
        if (--budget === 0) break;
      }
      window = { start: now, count: 0 };
      this.windows.set(client, window);
    }
    window.count++;
    if (window.count <= this.limit) return 0;
    return Math.max(1, Math.ceil((window.start + this.windowMs - now) / 1000));
  }

}
