/**
 * Reports (and optionally deletes) rows that point at a parent row which no
 * longer exists.
 *
 * The database has run with `PRAGMA foreign_keys` off, which is SQLite's
 * default, so deletes never cascaded and dangling references accumulated.
 * They are invisible in normal use -- a session for a deleted user simply
 * never matches -- but they block turning enforcement on with any confidence,
 * and they quietly grow.
 *
 *   bun run scripts/fix-fk-orphans.ts            # report only (default)
 *   bun run scripts/fix-fk-orphans.ts --apply    # actually delete
 *   bun run scripts/fix-fk-orphans.ts --apply --db /path/to/cherri.db
 *
 * TAKE A BACKUP FIRST: bun run backup
 */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const dbIdx = args.indexOf("--db");
const DB_PATH = resolve(
  process.cwd(),
  dbIdx >= 0 && args[dbIdx + 1] ? args[dbIdx + 1] : "./server/data/db/cherri.db",
);

// bun:sqlite rejects `{ readonly: false }`, so the flag has to be omitted
// entirely when writing rather than passed as false.
const db = APPLY ? new Database(DB_PATH) : new Database(DB_PATH, { readonly: true });

type Violation = { table: string; rowid: number | null; parent: string; fkid: number };

const scan = () => db.query("PRAGMA foreign_key_check").all() as Violation[];
const group = (rows: Violation[]) => {
  const out = new Map<string, Violation[]>();
  for (const v of rows) {
    const key = `${v.table} -> ${v.parent}`;
    out.set(key, [...(out.get(key) ?? []), v]);
  }
  return out;
};

// Tables whose rows are things a person made and would notice missing, as
// opposed to bookkeeping like sessions or role links.
const CONTENT_TABLES = new Set([
  "messages",
  "playlists",
  "cloud_saves",
  "message_reactions",
  "user_inventory",
  "conversations",
]);

const initial = scan();
if (initial.length === 0) {
  console.log("No foreign key violations.");
  db.close();
  process.exit(0);
}

console.log(`${initial.length} orphaned row(s) across ${group(initial).size} relationship(s):\n`);
for (const [key, rows] of group(initial)) {
  const table = rows[0].table;
  const flag = CONTENT_TABLES.has(table) ? "   <-- user-created content" : "";
  console.log(`  ${String(rows.length).padStart(4)}  ${key}${flag}`);
}

const touchesContent = initial.some((v) => CONTENT_TABLES.has(v.table));
if (touchesContent) {
  console.log(
    "\nSome of these are rows a user made (messages, playlists, saves) whose\n" +
      "author no longer exists. Deleting them removes them from history for good.",
  );
}

if (!APPLY) {
  console.log("\nDry run. Nothing was changed. Re-run with --apply to delete these rows.");
  console.log("Take a backup first: bun run backup");
  db.close();
  process.exit(0);
}

// Delete by rowid, which foreign_key_check hands back, so this cannot touch a
// row that was not reported. Rows whose table is WITHOUT ROWID come back with
// a null rowid and are skipped rather than guessed at.
//
// Repeats until the database stops changing: removing an orphan can orphan
// something else (deleting a playlist whose owner is gone leaves its
// collaborator rows dangling), and those cascades are not in the first scan.
let deleted = 0;
let skipped = 0;
let pass = 0;
const MAX_PASSES = 10;
let remaining = initial.length;

while (pass < MAX_PASSES) {
  pass++;
  const grouped = group(scan());
  if (grouped.size === 0) break;

  let deletedThisPass = 0;
  const tx = db.transaction(() => {
    for (const [key, rows] of grouped) {
      const table = rows[0].table;
      const ids = rows.map((r) => r.rowid).filter((r): r is number => r != null);
      if (ids.length === 0) {
        skipped += rows.length;
        continue;
      }
      const stmt = db.prepare(`DELETE FROM "${table.replace(/"/g, '""')}" WHERE rowid = ?`);
      for (const id of ids) {
        stmt.run(id);
        deleted++;
        deletedThisPass++;
      }
      console.log(`  pass ${pass}: deleted ${ids.length} from ${key}`);
    }
  });
  tx();

  // No progress means everything left has no rowid; another pass would spin.
  if (deletedThisPass === 0) break;
}

remaining = scan().length;
console.log(
  `\ndeleted ${deleted} over ${pass} pass(es), skipped ${skipped} (no rowid), ${remaining} violation(s) remaining`,
);
if (remaining === 0) {
  console.log("Clean. `PRAGMA foreign_keys = ON` can now be enabled in server/data/db.ts,");
  console.log("but smoke-test signup, posting and role changes first -- enforcement turns");
  console.log("what used to be a silently dangling write into a hard error.");
}
db.close();
process.exit(remaining === 0 ? 0 : 1);
