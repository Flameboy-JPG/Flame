import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "./migrate";

const columnsOf = (table: string) => {
  const sqlite = new Database("./server/data/db/cherri.db");
  try {
    return (sqlite.query(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((c) => c.name);
  } finally {
    sqlite.close();
  }
};

test("adds shop collections and is safe to run twice", async () => {
  await runMigrations();
  await runMigrations();
  expect(columnsOf("shop_items")).toContain("collection_id");
  expect(columnsOf("shop_collections")).toEqual(
    expect.arrayContaining(["id", "name", "starts_at", "ends_at", "sort_order", "created_by", "created_at"]),
  );
});

test("gives every banning role trust and device bans once, and never again", async () => {
  const { backfillSplitPermissions, SPLIT_PERMISSIONS: P } = await import("./migrate");
  const sqlite = new Database(":memory:");
  try {
    sqlite.run("CREATE TABLE roles (id INTEGER PRIMARY KEY, permissions INTEGER NOT NULL DEFAULT 0)");
    sqlite.run(`INSERT INTO roles (id, permissions) VALUES (1, ${P.BAN_MEMBERS}), (2, ${1 << 6})`);
    const perms = (id: number) =>
      (sqlite.query("SELECT permissions FROM roles WHERE id = ?").get(id) as { permissions: number }).permissions;

    expect(backfillSplitPermissions(sqlite)).toBe(true);
    expect(perms(1)).toBe(P.BAN_MEMBERS | P.MANAGE_TRUST | P.MANAGE_NETWORK_BANS);
    expect(perms(2)).toBe(1 << 6);

    // An owner unticks Manage Trust; the next boot leaves it off.
    sqlite.run(`UPDATE roles SET permissions = ${P.BAN_MEMBERS | P.MANAGE_NETWORK_BANS} WHERE id = 1`);
    expect(backfillSplitPermissions(sqlite)).toBe(false);
    expect(perms(1)).toBe(P.BAN_MEMBERS | P.MANAGE_NETWORK_BANS);
  } finally {
    sqlite.close();
  }
});

test("takes off the shop tags an account's custom tags leave no room for", async () => {
  const { sweepNameTagsPastCap } = await import("./migrate");
  const sqlite = new Database(":memory:");
  try {
    sqlite.run("CREATE TABLE user_equipped (user_id TEXT, slot TEXT, item_id TEXT, equipped_at TEXT)");
    sqlite.run("CREATE TABLE custom_badges (id INTEGER PRIMARY KEY)");
    sqlite.run("CREATE TABLE user_custom_badges (user_id TEXT, badge_id INTEGER)");
    sqlite.run("CREATE TABLE role_custom_badges (role_id INTEGER, badge_id INTEGER)");
    sqlite.run("CREATE TABLE roles (id INTEGER PRIMARY KEY, position INTEGER)");
    sqlite.run("CREATE TABLE user_roles (user_id TEXT, role_id INTEGER)");
    sqlite.run("INSERT INTO custom_badges (id) VALUES (1), (2), (3), (4)");
    // Role 10 outranks role 11; only the top role's badges count.
    sqlite.run("INSERT INTO roles (id, position) VALUES (10, 5), (11, 1)");
    sqlite.run("INSERT INTO role_custom_badges VALUES (10, 3), (11, 4)");
    // Badge 99 was deleted: with foreign keys off its grant row stays, and
    // must not count.
    sqlite.run(
      "INSERT INTO user_custom_badges VALUES ('one', 1), ('one', 99), ('two', 1), ('two', 2), ('both', 3)",
    );
    sqlite.run("INSERT INTO user_roles VALUES ('role', 10), ('role', 11), ('both', 10), ('low', 11)");
    for (const u of ["none", "one", "two", "role", "both", "low"])
      sqlite.run(
        `INSERT INTO user_equipped VALUES
          ('${u}', 'name_tag', 'b', '2026-01-02'), ('${u}', 'name_tag', 'a', '2026-01-01'),
          ('${u}', 'name_tag', 'c', '2026-01-02'), ('${u}', 'avatar_decoration', 'deco', '2026-01-01')`,
      );
    sweepNameTagsPastCap(sqlite);
    sweepNameTagsPastCap(sqlite);
    const worn = (u: string) =>
      (
        sqlite
          .query("SELECT item_id FROM user_equipped WHERE user_id = ? ORDER BY slot DESC, equipped_at, item_id")
          .all(u) as { item_id: string }[]
      ).map((r) => r.item_id);
    expect(worn("none")).toEqual(["a", "b", "deco"]);
    expect(worn("one")).toEqual(["a", "deco"]);
    expect(worn("two")).toEqual(["deco"]);
    expect(worn("role")).toEqual(["a", "deco"]);
    // The same badge directly and through the role is one tag.
    expect(worn("both")).toEqual(["a", "deco"]);
    expect(worn("low")).toEqual(["a", "deco"]);
  } finally {
    sqlite.close();
  }
});
