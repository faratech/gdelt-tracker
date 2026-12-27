import { MINUTE } from "../shared/time.ts";

export type GetFile = (url: string) => Promise<Buffer | null>;
export const MAX_FILE = 24 * 1024 ** 2;

/** Limit an ignored Range request too. Only read the release announcement. */
export async function announcement(url: string, request: typeof fetch): Promise<string> {
  const max = 2048;
  const response = await request(url, {
    headers: { Range: `bytes=0-${max - 1}` }, redirect: "error", signal: AbortSignal.timeout(3000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return "";
  }
  const reader = response.body.getReader();
  let prefix = "";
  try {
    while (prefix.length < max) {
      const { value, done } = await reader.read();
      if (done) break;
      prefix += Buffer.from(value.subarray(0, max - prefix.length)).toString("latin1");
    }
  } finally {
    await reader.cancel();
  }
  return prefix;
}

/** An edge cache can retain a pre-publication 404 for an hour. Skip
 * repeated requests while it is fresh, but allow for a different cache. */
export function downloads(request: typeof fetch = fetch, now = Date.now, maxBytes = MAX_FILE): GetFile {
  const misses = new Map<string, number>();
  return async (url) => {
    if ((misses.get(url) ?? 0) > now()) return null;
    misses.delete(url);
    const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(25_000) });
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
      await response.body?.cancel();
      if (response.status !== 404) throw new Error(`GDELT file unavailable (HTTP ${response.status}).`);
      const ttl = Number(/\bmax-age=(\d+)/i.exec(response.headers.get("cache-control") ?? "")?.[1]);
      const age = Number(response.headers.get("age"));
      if (age > 0 && ttl > age) {
        if (misses.size >= 1024) misses.delete(misses.keys().next().value!);
        misses.set(url, now() + Math.min(10 * MINUTE, (ttl - age) * 1000));
      }
      return null;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    for (let size = 0; ; ) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts);
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("GDELT file exceeds the download limit.");
      }
      parts.push(value);
    }
  };
}
export const download = downloads();
