/** Only retain durations for a bounded window. Never log queries or clients. */
export class Metrics {
  private requests = 0;
  private errors = 0;
  private readonly durations: number[] = [];

  record(elapsed: number, status: number): void {
    this.durations[this.requests++ % 512] = elapsed;
    if (status >= 500) this.errors++;
  }

  snapshot() {
    const sorted = this.durations.toSorted((a, b) => a - b);
    const value = sorted[Math.ceil(sorted.length * 0.95) - 1];
    return {
      uptimeSeconds: Math.floor(process.uptime()),
      requests: this.requests, errors: this.errors,
      p95Ms: value === undefined ? null : Math.round(value * 10) / 10,
    };
  }
}
