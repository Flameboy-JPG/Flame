import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { STATEMENT_CACHE_MAX, db, sqlite } from "./db";

test("the same SQL text is compiled once and the cache stays bounded", () => {
  const first = sqlite.prepare("SELECT 1 AS n");
  expect(sqlite.prepare("SELECT 1 AS n")).toBe(first);
  for (let i = 0; i <= STATEMENT_CACHE_MAX; i++) sqlite.prepare(`SELECT ${i} AS filler`);
  expect(sqlite.prepare("SELECT 1 AS n")).not.toBe(first);
});

test("a reused statement gives each call its own parameters and rows", () => {
  const ask = (n: number) => db.all<{ n: number; twice: number }>(sql`SELECT ${n} AS n, ${n} * 2 AS twice`);
  expect(ask(2)).toEqual([{ n: 2, twice: 4 }]);
  expect(ask(5)).toEqual([{ n: 5, twice: 10 }]);
  expect(db.transaction((tx) => tx.all<{ n: number }>(sql`SELECT ${7} AS n`))).toEqual([{ n: 7 }]);
});
