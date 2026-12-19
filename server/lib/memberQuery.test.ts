import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { parseMemberQuery as browserParse } from "../../src/lib/memberQuery";
import {
  matchesText,
  memberFilterKey,
  memberQueryNeeds,
  memberWhere,
  parseMemberQuery,
  type MemberFilters,
  type MemberQueryContext,
} from "./memberQuery";

// --- a small directory, in memory -----------------------------------------

type Badge = string | { title: string };
type Member = {
  id: string;
  username: string;
  display: string;
  bio: string | null;
  createdAt: string;
  roles?: number[];
  badges?: Badge[];
  online?: boolean;
};

const MEMBERS: Member[] = [
  { id: "1", username: "cherri", display: "Cherri", bio: "", createdAt: "2026-01-01T00:00:00.000Z", roles: [3], badges: ["OWNER"], online: true },
  { id: "2", username: "CherriBot", display: "Cherri Bot", bio: "I am a bot", createdAt: "2025-01-01T00:00:00.000Z", badges: ["BOT"] },
  { id: "3", username: "x8r2", display: "cherri", bio: "hello there", createdAt: "2025-03-10T12:00:00.000Z", roles: [1, 2], online: true },
  { id: "4", username: "testuser_30104", display: "New Display Name", bio: null, createdAt: "2024-12-31T23:59:59.999Z", roles: [2] },
  { id: "5", username: "jose", display: "JOSÉ Ángel", bio: "Ünïcödé bio", createdAt: "2025-06-01T00:00:00.000Z", badges: ["PLUS"], online: true },
  { id: "6", username: "ivan", display: "Привет Мир", bio: "   ", createdAt: "2025-01-01T00:00:00.001Z", badges: [{ title: "Bug Hunter" }] },
  { id: "7", username: "pct", display: "100%_real", bio: "back\\slash under_score 50% off", createdAt: "2025-05-31T23:59:59.999Z", roles: [4] },
  { id: "8", username: "nbsp", display: "Twin", bio: "  ﻿", createdAt: "2023-02-02T02:02:02.020Z", roles: [99] },
  { id: "9", username: "twin2", display: "Twin", bio: "second of two", createdAt: "2026-02-02T02:02:02.020Z", badges: ["premium", { title: "Plus One" }] },
  { id: "10", username: "lower_jose", display: "josé", bio: "привет, мир", createdAt: "2025-01-01T00:00:00.000Z" },
  { id: "11", username: "Mod_Fan", display: "moderator fan", bio: "role:mod is my favourite", createdAt: "2025-02-01T00:00:00.000Z", roles: [1] },
];

// Role 4 has no name and role 99 does not exist: the browser counted neither.
const ROLES = [
  { id: 1, name: "Moderator" },
  { id: 2, name: "Junior Mod" },
  { id: 3, name: "Admin" },
  { id: 4, name: "" },
];
const PLUS = new Set(["PREMIUM", "PLUS", "CHERRI+", "OWNER"]);
const badgeNames = (m: Member) =>
  (m.badges ?? []).map((b) => (typeof b === "string" ? b : b.title).toLowerCase());
const isPlus = (m: Member) =>
  (m.badges ?? []).some((b) => typeof b === "string" && PLUS.has(b.toUpperCase()));

const CTX: MemberQueryContext = {
  roles: ROLES,
  online: MEMBERS.filter((m) => m.online).map((m) => m.id),
  holders: MEMBERS.filter((m) => m.badges?.length).map((m) => ({
    id: m.id,
    names: badgeNames(m),
    plus: isPlus(m),
  })),
};

const mem = drizzle(new Database(":memory:"));
mem.run(sql`CREATE TABLE users (id text PRIMARY KEY NOT NULL, username text collate nocase NOT NULL, display text NOT NULL, bio text, created_at text NOT NULL)`);
mem.run(sql`CREATE UNIQUE INDEX users_username_unique ON users (username)`);
mem.run(sql`CREATE INDEX users_display_idx ON users (display)`);
mem.run(sql`CREATE TABLE user_roles (user_id text NOT NULL, role_id integer NOT NULL, PRIMARY KEY (user_id, role_id))`);
for (const m of MEMBERS) {
  mem.run(sql`INSERT INTO users VALUES (${m.id}, ${m.username}, ${m.display}, ${m.bio}, ${m.createdAt})`);
  for (const r of m.roles ?? []) mem.run(sql`INSERT INTO user_roles VALUES (${m.id}, ${r})`);
}

/** What the route does: the clause, then the leftover words in JS. */
function find(query: string, ctx = CTX): string[] {
  const { where, residual } = memberWhere(parseMemberQuery(query), ctx);
  return mem
    .all<{ id: string; display: string; username: string; bio: string | null }>(
      sql`SELECT u.id, u.display, u.username, u.bio FROM users u WHERE ${where} ORDER BY u.display, u.rowid`,
    )
    .filter((row) => matchesText(row, residual))
    .map((row) => row.id);
}

// --- the oracle -----------------------------------------------------------
// The filter the browser ran over the whole directory until the search moved
// here (matchesQuery in src/lib/memberQuery.ts), unchanged. The server has to
// return what this returns, in the order /api/users/list always used.

function browserMatches(m: Member, f: MemberFilters): boolean {
  const roleNames = (m.roles ?? [])
    .map((id) => ROLES.find((r) => r.id === id)?.name.toLowerCase())
    .filter((n): n is string => Boolean(n));
  for (const word of f.text) {
    const hit =
      m.display.toLowerCase().includes(word) ||
      m.username.toLowerCase().includes(word) ||
      (m.bio?.toLowerCase().includes(word) ?? false);
    if (!hit) return false;
  }
  if (f.exact.length && !f.exact.includes(m.username.toLowerCase())) return false;
  if (f.roles.length && !f.roles.some((r) => roleNames.some((n) => n.includes(r)))) return false;
  if (f.badges.length && !f.badges.some((b) => badgeNames(m).some((n) => n.includes(b))))
    return false;
  if (f.online !== undefined && Boolean(m.online) !== f.online) return false;
  if (f.plus !== undefined && isPlus(m) !== f.plus) return false;
  if (f.hasRole !== undefined && roleNames.length > 0 !== f.hasRole) return false;
  if (f.hasBio !== undefined && Boolean(m.bio?.trim()) !== f.hasBio) return false;
  if (f.before !== undefined || f.after !== undefined) {
    const created = new Date(m.createdAt).getTime();
    if (!Number.isFinite(created)) return false;
    if (f.before !== undefined && created >= f.before) return false;
    if (f.after !== undefined && created <= f.after) return false;
  }
  return true;
}

const byDisplay = [...MEMBERS].sort((a, b) =>
  Buffer.compare(Buffer.from(a.display), Buffer.from(b.display)),
);
const oracle = (query: string) =>
  byDisplay.filter((m) => browserMatches(m, browserParse(query))).map((m) => m.id);

const QUERIES = [
  "",
  "   ",
  "cherri",
  "CHERRI",
  "bot",
  "@cherri",
  "@CHERRI",
  "@cherribot",
  "@cherri @x8r2",
  "@nobody",
  "@",
  '"@cherri"',
  "@testuser_30104",
  "@cherri is:online",
  "@cherribot is:online",
  "new name",
  "name new",
  "new missing",
  "x8r2 hello",
  '"display name"',
  '"name display"',
  '"role:mod"',
  "role:mod",
  "role:MOD",
  'role:"junior mod"',
  "role:admin role:junior",
  "role:nothing",
  "role:",
  "has:role",
  "no:role",
  "is:staff",
  "badge:plus",
  "badge:bug",
  'badge:"bug hunter"',
  "badge:bot badge:owner",
  "badge:",
  "badge:nothing",
  "is:plus",
  "is:premium",
  "is:free",
  "is:online",
  "is:offline",
  "online:yes",
  "online:0",
  "online:maybe",
  "has:bio",
  "no:bio",
  "has:cheese",
  "after:2025-01-01",
  "before:2025-01-01",
  "after:2025-01-01 before:2025-06-01",
  "after:2025-01-01T00:00:00.000Z",
  "before:2025-01-01T00:00:00.001Z",
  "after:+275000-01-01",
  "before:+275000-01-01",
  "after:-000001-01-01",
  "before:-000001-01-01",
  "after:whenever",
  "josé",
  "JOSÉ",
  "ángel",
  "é",
  "привет",
  "ПРИВЕТ",
  "мир привет",
  "мир cherri",
  "ünï",
  "josé is:online",
  "josé no:role bio",
  "100%",
  "%",
  "_",
  "\\",
  "50%",
  "under_score",
  "under-score",
  "%_",
  "foo:bar",
  "is:nope cherri",
  "role:mod is:online has:bio",
  "bot is:offline",
  ":x",
  "twin",
  "twin has:bio",
  "'; DROP TABLE users; --",
  "' OR 1=1 --",
  'role:"x\') OR 1=1 --"',
  "@' OR '1'='1",
];

test("every query finds the members the browser's filter found, in the same order", () => {
  for (const q of QUERIES) expect([q, find(q)]).toEqual([q, oracle(q)]);
});

test("the parser is the browser's parser", () => {
  for (const q of QUERIES) expect(parseMemberQuery(q)).toEqual(browserParse(q));
});

// --- the cases the browser's tests pinned, spelled out ---------------------

test("no query is the whole directory by display name, ties in insertion order", () => {
  expect(find("")).toEqual(["7", "1", "2", "5", "4", "8", "9", "3", "10", "11", "6"]);
});

test("@handle matches the username in full, whatever its case, and never the display name", () => {
  expect(find("@cherri")).toEqual(["1"]);
  expect(find("@CherriBot")).toEqual(["2"]);
  expect(find("@cherri @x8r2")).toEqual(["1", "3"]);
  expect(find("@cherri is:offline")).toEqual([]);
});

test("a bare @ constrains nothing", () => {
  expect(find("@")).toEqual(find(""));
});

test("bare words AND across fields; a quoted phrase must be contiguous", () => {
  expect(find("x8r2 hello")).toEqual(["3"]);
  expect(find("name new")).toEqual(["4"]);
  expect(find('"name display"')).toEqual([]);
  expect(find('"role:mod"')).toEqual(["11"]);
});

test("LIKE wildcards in a word are literal", () => {
  expect(find("%")).toEqual(["7"]);
  expect(find("_")).toEqual(["7", "4", "10", "11"]);
  expect(find("\\")).toEqual(["7"]);
});

test("a word with a non-ASCII letter still folds case, through the JS pass", () => {
  const { residual } = memberWhere(parseMemberQuery("josé cherri"), CTX);
  expect(residual).toEqual(["josé"]);
  expect(find("josé")).toEqual(["5", "10"]);
  expect(find("ПРИВЕТ")).toEqual(["10", "6"]);
});

test("the one known gap: an ASCII word does not match through İ or the Kelvin sign", () => {
  mem.run(sql`INSERT INTO users VALUES ('gap', 'gap', ${"Kelvin İ"}, NULL, '2020-01-01T00:00:00.000Z')`);
  try {
    expect("Kelvin".toLowerCase().includes("kelvin")).toBe(true);
    expect(find("kelvin")).toEqual([]);
    expect(find("elvin")).toEqual(["gap"]);
  } finally {
    mem.run(sql`DELETE FROM users WHERE id = 'gap'`);
  }
});

test("roles match by name substring, across every role held, and blank or missing roles do not count", () => {
  expect(find("role:mod")).toEqual(["4", "3", "11"]);
  expect(find("role:admin role:junior")).toEqual(["1", "4", "3"]);
  expect(find("has:role")).toEqual(["1", "4", "3", "11"]);
  expect(find("no:role")).toEqual(["7", "2", "5", "8", "9", "10", "6"]);
});

test("badge and plus filters read the merged badge list", () => {
  expect(find("badge:plus")).toEqual(["5", "9"]);
  expect(find("is:plus")).toEqual(["1", "5", "9"]);
  expect(find("is:free").length).toBe(MEMBERS.length - 3);
});

test("presence comes from the online set it is given", () => {
  expect(find("is:online")).toEqual(["1", "5", "3"]);
  expect(find("is:online", { ...CTX, online: ["6"] })).toEqual(["6"]);
  expect(find("is:offline", { ...CTX, online: [] }).length).toBe(MEMBERS.length);
});

test("has:bio ignores a bio that is only whitespace, as String#trim does", () => {
  expect(find("no:bio")).toEqual(["1", "4", "8", "6"]);
});

test("date bounds are exclusive at the millisecond", () => {
  expect(find("after:2025-01-01 before:2025-06-01")).toEqual(["7", "3", "11", "6"]);
});

test("a hostile query is only ever a value", () => {
  expect(find("'; DROP TABLE users; --")).toEqual([]);
  expect(find("")).toHaveLength(MEMBERS.length);
});

// --- planning --------------------------------------------------------------

const plan = (query: string, tail = "ORDER BY u.display, u.rowid LIMIT 24") =>
  mem
    .all<{ detail: string }>(
      sql`EXPLAIN QUERY PLAN SELECT u.id FROM users u WHERE ${memberWhere(parseMemberQuery(query), CTX).where} ${sql.raw(tail)}`,
    )
    .map((row) => row.detail)
    .join(" | ");

test("an unfiltered page reads the display index in order and sorts nothing", () => {
  expect(plan("")).toBe("SCAN u USING INDEX users_display_idx");
});

test("@handle is a seek on the username index", () => {
  expect(plan("@cherri")).toContain("SEARCH u USING INDEX users_username_unique (username=?)");
});

test("the context is only needed for the filters that read it", () => {
  expect(memberQueryNeeds(parseMemberQuery("cherri @x has:bio after:2025-01-01"))).toEqual({
    roles: false,
    online: false,
    holders: false,
  });
  expect(memberQueryNeeds(parseMemberQuery("no:role is:offline is:free"))).toEqual({
    roles: true,
    online: true,
    holders: true,
  });
});

test("the cache key ignores spacing and unknown filters, not meaning", () => {
  const key = (q: string) => memberFilterKey(parseMemberQuery(q));
  expect(key("  cherri   is:online ")).toBe(key("cherri is:online"));
  expect(key("cherri foo:bar")).toBe(key("cherri"));
  expect(key("cherri")).not.toBe(key("@cherri"));
  expect(key("is:online")).not.toBe(key("is:offline"));
});
