// Choose one Mozilla translation model for each language into English, and
// record where it is and what it must hash to: npm run update-models
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

const REGISTRY =
  "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json";


async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Prefer released models, then the mid-sized ones: better than "tiny", smaller than "base". */
function score({ architecture, releaseStatus }) {
  const released = releaseStatus?.startsWith("Release") ? 10 : 0;
  return released + ({ "base-memory": 3, tiny: 2, base: 1 }[architecture] ?? 0);
}

const { baseUrl, models } = JSON.parse(await get(REGISTRY));
const languages = {};
const pairs = Object.entries(models).filter(([pair]) => pair.endsWith("-en") && pair !== "hbs-en");
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let next = pairs.pop(); next; next = pairs.pop()) {
      const [pair, choices] = next;
      const { files } = choices.toSorted((a, b) => score(b) - score(a))[0];
      const file = async ({ path }) => ({
        path,
        sha256: createHash("sha256").update(gunzipSync(await get(`${baseUrl}/${path}`))).digest("hex"),
      });
      languages[pair.slice(0, -3)] = {
        model: await file(files.model),
        shortlist: await file(files.lexicalShortlist),
        vocabs: await Promise.all(
          (files.vocab ? [files.vocab] : [files.srcVocab, files.trgVocab]).map(file),
        ),
      };
    }
  }),
);
const ordered = Object.fromEntries(Object.entries(languages).sort(([a], [b]) => (a < b ? -1 : 1)));
await writeFile(
  "src/server/translate/models.json",
  `${JSON.stringify({ baseUrl, languages: ordered }, null, 1)}\n`,
);
console.log(`${Object.keys(ordered).length} languages`);
