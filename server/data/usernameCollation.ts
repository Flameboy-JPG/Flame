/**
 * Makes usernames case-insensitive: `User` and `user` become the same account
 * name rather than two, while each account keeps the capitalization its owner
 * typed.
 *
 * The whole change is one column collation. SQLite compares text with BINARY
 * by default, so `where username = 'User'` missed an account stored as 'user',
 * and the unique index happily allowed both to exist. Declaring the column
 * COLLATE NOCASE fixes the unique constraint and every `=` comparison against
 * it at once — which matters here because username lookups are spread across
 * roughly twenty-five call sites in two parallel route trees (the Fastify
 * routes and the in-progress Hono port), and editing each one would leave the
 * next new one to get it wrong again.
 *
 * SQLite cannot ALTER a column's collation, so the table has to be rebuilt.
 * That is the documented procedure, not a trick: create the replacement, copy,
 * drop, rename, recreate indexes — all inside one transaction.
 *
 * NOCASE folds ASCII A-Z only, which is exactly the alphabet USERNAME_REGEX
 * allows (`[a-zA-Z0-9_]`), so there are no Unicode edge cases to worry about.
 *
 * Applied automatically by runMigrations() at boot, and runnable by
 * hand through scripts/migrate-username-nocase.ts.
 */
import { Database } from "bun:sqlite";

const TEMP_TABLE = "users_nocase_migration";

export interface UsernameCollision {
  /** The lowercased name the collision is on. */
  lower: string;
  /** Every stored username that folds to it. */
  usernames: string[];
}

export interface CollationResult {
  status: "migrated" | "already-nocase";
  rows: number;
}

/**
 * Thrown rather than picking a winner. Which of two colliding accounts gets to
 * keep the name is a judgement call about real people's accounts, so it stops
 * and hands the list back.
 */
export class UsernameCollisionError extends Error {
  readonly collisions: UsernameCollision[];

  constructor(collisions: UsernameCollision[]) {
    super(
      `${collisions.length} username(s) differ only by case; rename one side before migrating: ` +
        collisions.map((c) => c.usernames.join(" / ")).join(", "),
    );
    this.name = "UsernameCollisionError";
    this.collisions = collisions;
  }
}

/** Accounts whose usernames are already ambiguous under a case-insensitive rule. */
export function findUsernameCollisions(sqlite: Database): UsernameCollision[] {
  return sqlite
    .query(
      `select lower(username) as lower, group_concat(username, char(31)) as joined
         from users
        group by lower(username)
       having count(*) > 1
        order by lower(username)`,
    )
    .all()
    .map((row) => {
      const { lower, joined } = row as { lower: string; joined: string };
      return { lower, usernames: joined.split("\x1f").sort() };
    });
}

/** The users column definition, from its name up to the next column. */
function usernameColumnDef(ddl: string): string | null {
  // \b after "username" keeps username_style and username_changed_at out of it,
  // since `_` is a word character and so is not a boundary.
  return ddl.match(/(?:`username`|"username"|\busername\b)\s+text\b[^,)]*/i)?.[0] ?? null;
}

function isAlreadyNocase(ddl: string): boolean {
  const col = usernameColumnDef(ddl);
  return col !== null && /collate\s+nocase/i.test(col);
}

function withNocaseUsername(ddl: string): string {
  return ddl.replace(
    /((?:`username`|"username"|\busername\b)\s+text\b)/i,
    "$1 collate nocase",
  );
}

/**
 * Rebuilds `users` with a NOCASE username column. Idempotent: a table that
 * already has the collation is left alone.
 *
 * Throws UsernameCollisionError if two accounts already differ only by case —
 * the new unique index could not hold both, and choosing between them is not
 * this script's call.
 */
export function migrateUsernameCollation(sqlite: Database): CollationResult {
  const table = sqlite
    .query("select sql from sqlite_master where type = 'table' and name = 'users'")
    .get() as { sql: string } | null;
  if (!table) throw new Error("No users table in this database.");

  const rows = (sqlite.query("select count(*) as n from users").get() as { n: number }).n;
  if (isAlreadyNocase(table.sql)) return { status: "already-nocase", rows };

  const collisions = findUsernameCollisions(sqlite);
  if (collisions.length) throw new UsernameCollisionError(collisions);

  const newTableDdl = withNocaseUsername(table.sql).replace(
    /^create table\s+(`users`|"users"|\busers\b)/i,
    `CREATE TABLE \`${TEMP_TABLE}\``,
  );
  // Belt and braces: if either rewrite missed, stop before touching any data.
  if (!isAlreadyNocase(newTableDdl))
    throw new Error(`Could not add COLLATE NOCASE to the username column of: ${table.sql}`);
  if (!newTableDdl.includes(TEMP_TABLE))
    throw new Error(`Could not rename the table in: ${table.sql}`);

  // Indexes we have to put back by hand. sqlite_autoindex_* entries are
  // implicit (PRIMARY KEY) and have a null sql — SQLite recreates those itself.
  const indexes = sqlite
    .query(
      "select sql from sqlite_master where type = 'index' and tbl_name = 'users' and sql is not null",
    )
    .all()
    .map((r) => (r as { sql: string }).sql);

  // Foreign keys are off on this database, but be explicit: the drop below
  // would otherwise be refused by any child row pointing at a user.
  const fkWasOn = (sqlite.query("pragma foreign_keys").get() as { foreign_keys: number })
    .foreign_keys;
  sqlite.exec("pragma foreign_keys = off");
  // Keep RENAME from rewriting other tables' references to `users`; they
  // already name the table we are about to recreate under that same name.
  sqlite.exec("pragma legacy_alter_table = on");

  try {
    sqlite.exec("begin immediate");
    sqlite.exec(newTableDdl);
    sqlite.exec(`insert into ${TEMP_TABLE} select * from users`);

    const copied = (
      sqlite.query(`select count(*) as n from ${TEMP_TABLE}`).get() as { n: number }
    ).n;
    if (copied !== rows) throw new Error(`Copied ${copied} of ${rows} users; rolling back.`);

    sqlite.exec("drop table users");
    sqlite.exec(`alter table ${TEMP_TABLE} rename to users`);
    // Each index is recreated from its original SQL. An index over a NOCASE
    // column inherits that collation, so users_username_unique becomes the
    // case-insensitive constraint we are after without being rewritten.
    for (const sql of indexes) sqlite.exec(sql);

    const after = (sqlite.query("select count(*) as n from users").get() as { n: number }).n;
    if (after !== rows) throw new Error(`Ended with ${after} of ${rows} users; rolling back.`);

    sqlite.exec("commit");
  } catch (err) {
    sqlite.exec("rollback");
    throw err;
  } finally {
    sqlite.exec("pragma legacy_alter_table = off");
    if (fkWasOn) sqlite.exec("pragma foreign_keys = on");
  }

  return { status: "migrated", rows };
}
