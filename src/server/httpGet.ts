import http from "node:http";
import https from "node:https";

export interface Reply {
  status: number;
  body: string;
}

export type Get = (url: URL, timeoutMs: number) => Promise<Reply>;

const MAX_BYTES = 5_000_000;

/**
 * Fetch a URL as text. The built-in fetch is not used because it gives up on
 * connecting after a fixed 10 seconds, and GDELT can take longer than that.
 */
export const httpGet: Get = (url, timeoutMs) =>
  new Promise((resolve, reject) => {
    const client = url.protocol === "http:" ? http : https;
    const request = client.get(
      url,
      {
        headers: { "User-Agent": "gdelt-tracker/2.0", Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) request.destroy(new Error("reply was too large"));
          else chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", (error) =>
      reject(error.name === "AbortError" ? new Error(`no reply within ${timeoutMs / 1000} s`) : error),
    );
  });
