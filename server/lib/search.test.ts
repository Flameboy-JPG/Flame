import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

import { likeContains } from "./search";

const people = sqliteTable("people", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
});

function seed(names: string[]) {
  const sqlite = new Database(":memory:");
  sqlite.exec("create table people (id text primary key, name text not null)");
  const db = drizzle(sqlite, { schema: { people } });
  for (const [i, name] of names.entries())
    sqlite.query("insert into people (id, name) values (?, ?)").run(String(i), name);
  return db;
}

const find = async (db: ReturnType<typeof seed>, needle: string) =>
  (await db.select({ name: people.name }).from(people).where(likeContains(people.name, needle)))
    .map((r) => r.name)
    .sort();

// The bug this helper exists to prevent: the old code escaped % and _ with a
// backslash but never emitted an ESCAPE clause, so SQLite read the backslash
// as a literal character and a search for any name containing an underscore
// matched nothing at all.
test("finds a name containing an underscore", async () => {
  const db = seed(["e2e_15524", "testuser_30104", "plainname"]);

  expect(await find(db, "e2e_15524")).toEqual(["e2e_15524"]);
  expect(await find(db, "user_30104")).toEqual(["testuser_30104"]);
});

test("underscore is literal, not a single-character wildcard", async () => {
  const db = seed(["a_c", "abc", "axc"]);

  expect(await find(db, "a_c")).toEqual(["a_c"]);
});

test("percent is literal, not a wildcard", async () => {
  const db = seed(["100% real", "100 real", "abc"]);

  expect(await find(db, "100%")).toEqual(["100% real"]);
});

test("a backslash in the needle matches itself", async () => {
  const db = seed(["back\\slash", "backslash"]);

  expect(await find(db, "back\\slash")).toEqual(["back\\slash"]);
});

test("a trailing backslash does not produce a dangling escape", async () => {
  const db = seed(["ends with \\", "ends with"]);

  expect(await find(db, "with \\")).toEqual(["ends with \\"]);
});

test("matches case-insensitively on both sides", async () => {
  const db = seed(["CherriBot"]);

  expect(await find(db, "cherribot")).toEqual(["CherriBot"]);
  expect(await find(db, "CHERRIBOT")).toEqual(["CherriBot"]);
});

test("matches a substring anywhere in the value", async () => {
  const db = seed(["New Display Name", "nothing"]);

  expect(await find(db, "display")).toEqual(["New Display Name"]);
});
