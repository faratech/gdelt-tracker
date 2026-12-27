/** Run as the service account with an operator-reviewed JSON document
 * on stdin. A dry run never replaces the public article. */
import { readFileSync, statSync } from "node:fs";
import { correctEdition } from "../src/server/desk/correction.ts";
import { Editions } from "../src/server/desk/editions.ts";
import { Publishers } from "../src/server/desk/publisher.ts";
import { paragraphsOf } from "../src/shared/reports.ts";

const [, , database, action] = process.argv;
if (!database || !statSync(database).isFile() || (action && action !== "--publish")) {
  throw new Error("Usage: node scripts/correct-report.ts /path/to/reports.db [--publish] < revision.json");
}
const { id, version, revision, sourceIds } = JSON.parse(readFileSync(0, "utf8"));
if (typeof id !== "string" || !Number.isInteger(version) || !revision) throw new Error("Specify the story ID, version and revision.");
const db = new Editions(database);
try {
  const old = db.get(id);
  if (!old || old.report.version !== version) throw new Error("Review the current edition before correcting it.");
  const reader = new Publishers();
  const next = await correctEdition(old, revision, (a) => reader.read(a.url, a.title), Date.now(), sourceIds);
  const report = next.report;
  if (revision.summary && !report.summary) throw new Error("Revise the proposed summary.");
  if (revision.location && !report.location) throw new Error("Verify the proposed location.");
  if (action === "--publish" && !db.save(next, old.report.updatedAt)) throw new Error("Another edition has superseded this one.");
  console.log(action ? "Published" : "Validated only", id, "edition", report.version, paragraphsOf(report).map((p) => p.text).join(" ").split(" ").length, "body words");
} finally {
  db.close();
}
