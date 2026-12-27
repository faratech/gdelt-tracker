import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

/** Preserve existing permanent links when moving from the old temporary
 * default. SQLite backup includes committed WAL changes. Leave the original
 * untouched and never replace an existing destination. */
export async function newsDirectory(env: NodeJS.ProcessEnv, legacy = join(tmpdir(), "gdelt-tracker-news")): Promise<string> {
  if (env.ARCHIVE_DIR) return env.ARCHIVE_DIR;
  const folder = join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "gdelt-tracker", "news");
  const source = join(legacy, "stories.db");
  const target = join(folder, "stories.db");
  if (!existsSync(source) || existsSync(target)) return folder;
  const dir = lstatSync(legacy);
  const file = lstatSync(source);
  if (!dir.isDirectory() || !file.isFile() || (process.getuid && (file.uid !== process.getuid() || dir.uid !== process.getuid()))) {
    console.warn("Skipped an unowned or linked legacy archive. To use an existing database set ARCHIVE_DIR.");
    return folder;
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(folder, "import-"));
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(source, { readOnly: true });
    const copy = join(work, "stories.db");
    await backup(db, copy);
    // A second start may have created its own database during the backup.
    // Linking the finished file is atomic and never overwrites that database.
    try {
      linkSync(copy, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    db?.close();
    rmSync(work, { recursive: true, force: true });
  }
  return folder;
}
