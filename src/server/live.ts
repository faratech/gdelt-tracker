import type { ServerResponse } from "node:http";

/** One shared check while readers are connected. Only send a version, never
 * story data. Each reader gets their section through the normal filtered API. */
export class EditionStream {
  private readonly readers = new Set<ServerResponse>();
  private readonly current: () => string;
  private timer?: NodeJS.Timeout;
  private last = "";
  private quiet = 0;

  constructor(current: () => string) {
    this.current = current;
  }

  subscribe(res: ServerResponse): void {
    // A 204 asks EventSource to stop retrying. These readers still poll.
    if (this.readers.size >= 2000) {
      res.writeHead(204).end();
      return;
    }
    const version = this.current();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    this.readers.add(res);
    res.once("close", () => {
      this.readers.delete(res);
      if (!this.readers.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    });
    // This first event also covers a change between the list request and
    // opening the stream, or while the tab was in the background.
    res.write(`retry: 10000\ndata: ${version}\n\n`);
    if (!this.timer) {
      this.last = version;
      this.quiet = 0;
      this.timer = setInterval(() => this.tick(), 1000).unref();
    }
  }

  private tick(): void {
    let version: string;
    try {
      version = this.current();
    } catch {
      // Don't take down the server if the archive is temporarily busy.
      return;
    }
    // Repeating the version doubles as a heartbeat and repairs a missed fetch.
    if (version === this.last && ++this.quiet < 20) return;
    this.last = version;
    this.quiet = 0;
    const message = `data: ${version}\n\n`;
    for (const reader of this.readers) {
      if (reader.writableNeedDrain) reader.destroy();
      else reader.write(message);
    }
  }
}
