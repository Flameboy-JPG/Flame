/**
 * Remove a string badge from every row that carries it.
 *
 * The v2 -> v3 migration copies users.badges across verbatim (see the `users`
 * move in migrate-v2.ts), so v2's default "USER" badge came with it. v3 has no
 * such badge -- it is not in ASSIGNABLE_BADGES and not in ROLE_BADGES in
 * src/components/Badges.tsx -- so it falls through to the unstyled default and
 * renders as a gray tag on every migrated account.
 *
 *   bun run scripts/strip-badge.ts --badge USER          # report only (default)
 *   bun run scripts/strip-badge.ts --badge USER --apply  # actually write
 *   bun run scripts/strip-badge.ts --badge USER --apply --db /path/to/cherri.db
 *
 * TAKE A BACKUP FIRST: bun run backup
 *
 * Matching is case-insensitive and trims whitespace, because badges are free
 * strings and "user" / "USER " are the same tag to a reader. Custom badges
 * (the object entries) are never touched -- they are matched by id, not name.
 */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const argOf = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const BADGE = argOf("--badge");
if (!BADGE) {
  console.error(
    "usage: bun run scripts/strip-badge.ts --badge <NAME> [--db <path>] [--apply]",
  );
  process.exit(1);
}
const TARGET = BADGE.trim().toLowerCase();

const DB_PATH = resolve(process.cwd(), argOf("--db") ?? "./server/data/db/cherri.db");

// bun:sqlite rejects `{ readonly: false }`, so the flag has to be omitted
// entirely when writing rather than passed as false.
const db = APPLY ? new Database(DB_PATH) : new Database(DB_PATH, { readonly: true });

/** Tables with a `badges` JSON column. Roles are included because a badge set
 * on a role is granted to every member of it, so stripping only users would
 * leave the tag reappearing on read via getEffectiveBadges(). */
const TABLES = [
  { table: "users", label: "username" },
  { table: "roles", label: "name" },
] as const;

let totalHits = 0;

for (const { table, label } of TABLES) {
  const exists = db
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  if (!exists) {
    console.log(`${table}: table not present, skipped`);
    continue;
  }

  // Pre-filtered with LIKE so a 30k-row table is not fully parsed in JS. The
  // LIKE is a coarse net (it would also match a badge merely containing the
  // word); the exact decision is made per-entry after JSON.parse below.
  const rows = db
    .query(`SELECT id, ${label} AS label, badges FROM ${table} WHERE badges LIKE ?`)
    .all(`%${BADGE}%`) as { id: number | string; label: string; badges: string }[];

  const updates: { id: number | string; label: string; next: string }[] = [];

  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.badges);
    } catch {
      console.warn(`  ! ${table}#${row.id} (${row.label}): unparseable badges, skipped`);
      continue;
    }
    if (!Array.isArray(parsed)) continue;

    const kept = parsed.filter(
      (b) => !(typeof b === "string" && b.trim().toLowerCase() === TARGET),
    );
    if (kept.length === parsed.length) continue;

    updates.push({ id: row.id, label: row.label, next: JSON.stringify(kept) });
  }

  totalHits += updates.length;
  console.log(`${table}: ${updates.length} row(s) carry "${BADGE}"`);
  for (const u of updates.slice(0, 10)) console.log(`  - ${u.label} -> ${u.next}`);
  if (updates.length > 10) console.log(`  ... and ${updates.length - 10} more`);

  if (APPLY && updates.length) {
    const stmt = db.prepare(`UPDATE ${table} SET badges = ? WHERE id = ?`);
    // One transaction per table so a failure partway through leaves the column
    // as it was rather than half-stripped.
    db.transaction(() => {
      for (const u of updates) stmt.run(u.next, u.id);
    })();
    console.log(`  wrote ${updates.length} row(s)`);
  }
}

if (!APPLY) {
  console.log(
    totalHits
      ? `\nDry run — nothing written. Re-run with --apply to strip "${BADGE}".`
      : `\nNothing to do: no row carries "${BADGE}".`,
  );
}

db.close();
