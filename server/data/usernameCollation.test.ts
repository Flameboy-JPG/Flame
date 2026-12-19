import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";

import {
  UsernameCollisionError,
  findUsernameCollisions,
  migrateUsernameCollation,
} from "./usernameCollation";

// A cut-down copy of the real users table: the same drizzle-generated quoting,
// the same trailing block of ALTER-added columns, and a username_style column
// that a careless "username" match would corrupt.
const USERS_DDL = `CREATE TABLE \`users\` (
\t\`id\` text PRIMARY KEY NOT NULL,
\t\`username\` text NOT NULL,
\t\`display\` text NOT NULL,
\t\`created_at\` text NOT NULL
, coins INTEGER NOT NULL DEFAULT 0, username_style TEXT, username_changed_at text)`;

function fixture(usernames: string[]) {
  const sqlite = new Database(":memory:");
  sqlite.exec(USERS_DDL);
  sqlite.exec("CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`)");
  // A second table holding user ids, to prove the rebuild leaves neighbours alone.
  sqlite.exec("CREATE TABLE sessions (token text primary key, user_id text not null)");
  for (const [i, name] of usernames.entries()) {
    sqlite
      .query("insert into users (id, username, display, created_at, coins, username_style) values (?,?,?,?,?,?)")
      .run(`u${i}`, name, `${name} display`, "2026-01-01", i * 10, `style-${i}`);
    sqlite.query("insert into sessions (token, user_id) values (?,?)").run(`t${i}`, `u${i}`);
  }
  return sqlite;
}

const names = (sqlite: Database) =>
  sqlite
    .query("select username from users order by id")
    .all()
    .map((r) => (r as { username: string }).username);

test("lookups stop caring about case", () => {
  const sqlite = fixture(["cherri", "CherriBot"]);

  migrateUsernameCollation(sqlite);

  const found = sqlite.query("select username from users where username = ?").get("CHERRI");
  expect(found).toEqual({ username: "cherri" });
  expect(sqlite.query("select username from users where username = ?").get("cherribot")).toEqual({
    username: "CherriBot",
  });
});

test("capitalization is preserved exactly as typed", () => {
  const sqlite = fixture(["CherriBot", "x8R2"]);

  migrateUsernameCollation(sqlite);

  expect(names(sqlite)).toEqual(["CherriBot", "x8R2"]);
});

test("a differently-cased duplicate is now rejected", () => {
  const sqlite = fixture(["cherri"]);

  migrateUsernameCollation(sqlite);

  expect(() =>
    sqlite
      .query("insert into users (id, username, display, created_at) values (?,?,?,?)")
      .run("u9", "CHERRI", "d", "2026-01-01"),
  ).toThrow();
});

test("every row and column survives the rebuild", () => {
  const sqlite = fixture(["alpha", "beta", "gamma"]);
  const before = sqlite.query("select * from users order by id").all();

  const result = migrateUsernameCollation(sqlite);

  expect(result.rows).toBe(3);
  expect(sqlite.query("select * from users order by id").all()).toEqual(before);
});

test("neighbouring tables are untouched", () => {
  const sqlite = fixture(["alpha", "beta"]);

  migrateUsernameCollation(sqlite);

  expect(sqlite.query("select count(*) c from sessions").get()).toEqual({ c: 2 });
});

test("the username_style column is not mistaken for username", () => {
  const sqlite = fixture(["alpha"]);

  migrateUsernameCollation(sqlite);

  const ddl = sqlite.query("select sql from sqlite_master where name='users'").get() as {
    sql: string;
  };
  expect(ddl.sql).toContain("username_style TEXT");
  expect(ddl.sql).toContain("username_changed_at text");
  // Exactly one column gained the collation.
  expect(ddl.sql.match(/collate nocase/gi)?.length).toBe(1);
});

test("the unique index comes back", () => {
  const sqlite = fixture(["alpha"]);

  migrateUsernameCollation(sqlite);

  const idx = sqlite
    .query("select name from sqlite_master where type='index' and tbl_name='users'")
    .all()
    .map((r) => (r as { name: string }).name);
  expect(idx).toContain("users_username_unique");
});

test("running it twice is a no-op the second time", () => {
  const sqlite = fixture(["alpha", "beta"]);

  expect(migrateUsernameCollation(sqlite).status).toBe("migrated");
  const second = migrateUsernameCollation(sqlite);

  expect(second.status).toBe("already-nocase");
  expect(names(sqlite)).toEqual(["alpha", "beta"]);
});

// --- the collision gate ---------------------------------------------------

test("existing case-collisions are reported, not guessed at", () => {
  const sqlite = fixture(["User", "user", "unique_one"]);

  const collisions = findUsernameCollisions(sqlite);

  expect(collisions).toEqual([{ lower: "user", usernames: ["User", "user"] }]);
});

test("a collision aborts the migration and leaves the table alone", () => {
  const sqlite = fixture(["User", "user"]);

  expect(() => migrateUsernameCollation(sqlite)).toThrow(UsernameCollisionError);

  // Still the original binary-collation table, with both rows intact.
  expect(names(sqlite)).toEqual(["User", "user"]);
  const ddl = sqlite.query("select sql from sqlite_master where name='users'").get() as {
    sql: string;
  };
  expect(ddl.sql).not.toContain("collate nocase");
});

test("a clean table reports no collisions", () => {
  expect(findUsernameCollisions(fixture(["alpha", "Beta"]))).toEqual([]);
});
