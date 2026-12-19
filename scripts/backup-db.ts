/**
 * Takes a consistent snapshot of the SQLite database.
 *
 * Copying cherri.db with cp is not safe: the database runs in WAL mode, so
 * recent commits live in cherri.db-wal and a plain file copy can capture a
 * torn state or silently lose them. VACUUM INTO asks SQLite for a compacted
 * copy that already has the WAL folded in, without blocking writers for more
 * than the length of the copy.
 *
 * Usage:
 *   bun run scripts/backup-db.ts              # write a snapshot, prune old ones
 *   bun run scripts/backup-db.ts --keep 30    # keep the newest 30
 *   bun run scripts/backup-db.ts --out /mnt/backups
 *
 * This only writes to local disk. A backup that lives on the same box as the
 * database does not survive the box dying -- see docs/backups.md for pushing
 * these off-server, which is the part that actually protects you.
 */
import { Database } from "bun:sqlite";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const DB_PATH = resolve(process.cwd(), flag("db", "./server/data/db/cherri.db"));
const OUT_DIR = resolve(process.cwd(), flag("out", "./backups"));
const KEEP = Number(flag("keep", "14"));

if (!Number.isFinite(KEEP) || KEEP < 1) {
  console.error("--keep must be a positive number");
  process.exit(2);
}

await stat(DB_PATH).catch(() => {
  console.error(`No database at ${DB_PATH}`);
  process.exit(1);
});
await mkdir(OUT_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const plain = resolve(OUT_DIR, `cherri-${stamp}.db`);
const gz = `${plain}.gz`;

// Read-only handle: a backup must never be able to modify the source.
const db = new Database(DB_PATH, { readonly: true });
try {
  // VACUUM INTO refuses to overwrite, so the timestamped name is required.
  db.run(`VACUUM INTO '${plain.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

// Verify the snapshot opens and passes an integrity check before we keep it.
// A backup nobody has ever read is not a backup.
const check = new Database(plain, { readonly: true });
let integrity = "unknown";
let tables = 0;
try {
  integrity = String(
    (check.query("PRAGMA integrity_check").get() as Record<string, string>)
      ?.integrity_check ?? "unknown",
  );
  tables = Number(
    (
      check
        .query("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'")
        .get() as { c: number }
    )?.c ?? 0,
  );
} finally {
  check.close();
}
if (integrity !== "ok" || tables === 0) {
  console.error(`Snapshot failed verification (integrity=${integrity}, tables=${tables})`);
  await rm(plain, { force: true });
  process.exit(1);
}

await pipeline(createReadStream(plain), createGzip({ level: 9 }), createWriteStream(gz));
await rm(plain, { force: true });

const { size } = await stat(gz);
console.log(`backup: ${gz} (${(size / 1024).toFixed(0)}KB, ${tables} tables, integrity ok)`);

// Prune oldest, newest-first by filename -- the timestamp sorts lexically.
const existing = (await readdir(OUT_DIR))
  .filter((f) => f.startsWith("cherri-") && f.endsWith(".db.gz"))
  .sort()
  .reverse();
for (const old of existing.slice(KEEP)) {
  await rm(resolve(OUT_DIR, old), { force: true });
  console.log(`pruned: ${old}`);
}
console.log(`retained: ${Math.min(existing.length, KEEP)} of ${existing.length}`);
