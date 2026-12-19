/**
 * Applies the case-insensitive username collation to a database by hand.
 *
 * The server does this itself at boot (see runMigrations), so this is
 * for the case it refuses to: two accounts whose usernames differ only by
 * case. It reports them and changes nothing, so you can rename one side and
 * let the next restart pick it up.
 *
 * Usage:  bun run scripts/migrate-username-nocase.ts [--db path]
 * Back up first: bun run backup
 */
import { Database } from "bun:sqlite";

import {
  UsernameCollisionError,
  migrateUsernameCollation,
} from "../server/data/usernameCollation";

const args = Bun.argv.slice(2);
const dbFlag = args.indexOf("--db");
// Matches server/data/db.ts, so this is cwd-relative: run it from the repo root.
const path = dbFlag >= 0 ? args[dbFlag + 1] : "./server/data/db/cherri.db";

const sqlite = new Database(path);
sqlite.exec("pragma busy_timeout = 5000");

try {
  const result = migrateUsernameCollation(sqlite);
  if (result.status === "already-nocase")
    console.log(`${path}: usernames are already case-insensitive (${result.rows} accounts).`);
  else
    console.log(`${path}: migrated ${result.rows} accounts. Usernames are now case-insensitive.`);
} catch (err) {
  if (err instanceof UsernameCollisionError) {
    console.error("Refusing to migrate — these accounts differ only by case:\n");
    for (const c of err.collisions) console.error(`  ${c.usernames.join("  vs  ")}`);
    console.error("\nRename one side of each pair, then run this again. Nothing was changed.");
    process.exit(1);
  }
  throw err;
} finally {
  sqlite.close();
}
