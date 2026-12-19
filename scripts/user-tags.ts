/**
 * Inspect and prune the tags attached to users — both kinds.
 *
 *   bun run scripts/user-tags.ts                              # every tag in use
 *   bun run scripts/user-tags.ts --user x8r2                  # one user (name or id)
 *   bun run scripts/user-tags.ts --user x8r2 --remove DICTATOR
 *   bun run scripts/user-tags.ts --user x8r2 --remove DICTATOR --apply
 *   bun run scripts/user-tags.ts --user x8r2 --remove 21 --apply    # numeric = custom tag id
 *   bun run scripts/user-tags.ts --user x8r2 --remove-all --apply   # every tag they have
 *   bun run scripts/user-tags.ts --orphans [--apply]          # custom tags nobody holds
 *   bun run scripts/user-tags.ts --user x8r2 --db /path/to/cherri.db
 *
 * Dry run by default, like fix-fk-orphans.ts. TAKE A BACKUP FIRST: bun run backup
 *
 * Two different things both render as a tag on a profile, and this handles both:
 *
 *   - string badges  -> users.badges, a JSON array of names. Includes anything
 *     the v2 import carried over ("USER", "DICTATOR"), which is usually what
 *     you are here to remove. --remove matches these by name, case-insensitively.
 *   - custom badges  -> the custom_badges table, linked to a user through
 *     user_custom_badges (a direct grant) or to a role through
 *     role_custom_badges (everyone with that role gets it). --remove matches
 *     these by numeric id.
 *
 * To strip one string badge from *every* user at once, use
 * scripts/strip-badge.ts --badge DICTATOR. This script is per-user.
 *
 * Custom-tag removal unlinks first and only drops the custom_badges row once
 * nothing else points at it. The mod-tools endpoint deletes the row outright,
 * which is fine there because a grant always creates its own row -- but doing
 * that blindly here would yank a role-attached badge away from everyone
 * holding it.
 */
import { Database } from "bun:sqlite";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const ORPHANS = args.includes("--orphans");
const REMOVE_ALL = args.includes("--remove-all");
const argOf = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const USER = argOf("--user");
const REMOVE = argOf("--remove");
const DB_PATH = resolve(process.cwd(), argOf("--db") ?? "./server/data/db/cherri.db");

const db = APPLY ? new Database(DB_PATH) : new Database(DB_PATH, { readonly: true });

/** Names ROLE_BADGES in src/components/Badges.tsx knows how to style. Anything
 * else falls through to the grey default there, which is exactly how imported
 * v2 tags like USER and DICTATOR show up — so "unstyled" is a good proxy for
 * "probably wants pruning". Keep roughly in sync; being out of date only
 * changes a hint in the listing, never what gets deleted. */
const STYLED_BADGES = new Set([
  "OWNER", "PREMIUM", "PLUS", "CHERRI+", "MODERATOR", "ADMIN", "DEVELOPER",
  "DEV", "STAFF", "SUPPORT", "VERIFIED", "BETA", "VIP", "BANNED",
]);

function parseBadgeList(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((b): b is string => typeof b === "string") : [];
  } catch {
    return [];
  }
}

interface TagRow {
  id: number;
  title: string;
  icon: string | null;
  color: string | null;
}

const fmt = (t: TagRow) =>
  `#${t.id} "${t.title}"${t.color ? ` ${t.color}` : ""}${t.icon ? ` [${t.icon}]` : ""}`;

/** Accepts a username (case-insensitive) or a raw user id. */
function findUser(needle: string) {
  return db
    .query(
      "SELECT id, username, display, badges FROM users WHERE id = ? OR lower(username) = lower(?) LIMIT 1",
    )
    .get(needle, needle) as
    | { id: string; username: string; display: string; badges: string }
    | undefined;
}

function directTags(userId: string): TagRow[] {
  return db
    .query(
      `SELECT b.id, b.title, b.icon, b.color
         FROM user_custom_badges ub
         JOIN custom_badges b ON b.id = ub.badge_id
        WHERE ub.user_id = ?
        ORDER BY b.id`,
    )
    .all(userId) as TagRow[];
}

/** Tags the user gets from a role rather than directly. Shown so it is obvious
 * why a tag this script "cannot remove" is still on their profile. */
function roleTags(userId: string): (TagRow & { role: string })[] {
  return db
    .query(
      `SELECT b.id, b.title, b.icon, b.color, r.name AS role
         FROM user_roles ur
         JOIN role_custom_badges rb ON rb.role_id = ur.role_id
         JOIN custom_badges b ON b.id = rb.badge_id
         JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ?
        ORDER BY b.id`,
    )
    .all(userId) as (TagRow & { role: string })[];
}

function linkCount(badgeId: number): number {
  const u = db
    .query("SELECT count(*) c FROM user_custom_badges WHERE badge_id = ?")
    .get(badgeId) as { c: number };
  const r = db
    .query("SELECT count(*) c FROM role_custom_badges WHERE badge_id = ?")
    .get(badgeId) as { c: number };
  return u.c + r.c;
}

/** Unlink from the user, then drop the badge row if it is now unreferenced. */
function removeFromUser(userId: string, badgeId: number) {
  db.query("DELETE FROM user_custom_badges WHERE user_id = ? AND badge_id = ?").run(
    userId,
    badgeId,
  );
  if (linkCount(badgeId) === 0) {
    db.query("DELETE FROM custom_badges WHERE id = ?").run(badgeId);
    return true;
  }
  return false;
}

// --- orphan mode ------------------------------------------------------------
if (ORPHANS) {
  const orphans = db
    .query(
      `SELECT b.id, b.title, b.icon, b.color
         FROM custom_badges b
        WHERE NOT EXISTS (SELECT 1 FROM user_custom_badges u WHERE u.badge_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM role_custom_badges r WHERE r.badge_id = b.id)
        ORDER BY b.id`,
    )
    .all() as TagRow[];
  console.log(`${orphans.length} tag(s) held by nobody`);
  for (const t of orphans) console.log("  ", fmt(t));
  if (APPLY && orphans.length) {
    const stmt = db.prepare("DELETE FROM custom_badges WHERE id = ?");
    db.transaction(() => {
      for (const t of orphans) stmt.run(t.id);
    })();
    console.log(`\ndeleted ${orphans.length} orphaned tag(s)`);
  } else if (orphans.length) {
    console.log("\nDry run — nothing written. Re-run with --apply to delete.");
  }
  db.close();
  process.exit(0);
}

// --- no user: overview ------------------------------------------------------
if (!USER) {
  // String badges first: this is the audit that finds imported v2 junk.
  const counts = new Map<string, number>();
  for (const r of db.query("SELECT badges FROM users").all() as { badges: string }[])
    for (const b of parseBadgeList(r.badges)) {
      const k = b.trim();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  console.log(`string badges in users.badges — ${sorted.length} distinct:`);
  if (sorted.length === 0) console.log("   (none)");
  for (const [name, n] of sorted) {
    const unstyled = !STYLED_BADGES.has(name.trim().toUpperCase());
    console.log(
      `   ${name.padEnd(16)} ${String(n).padStart(6)} user(s)${unstyled ? "   <- unstyled, renders grey" : ""}`,
    );
  }
  if (sorted.some(([n]) => !STYLED_BADGES.has(n.trim().toUpperCase())))
    console.log(
      "\n   Strip one from everyone: bun run scripts/strip-badge.ts --badge <NAME> --apply",
    );

  const rows = db
    .query(
      `SELECT u.id, u.username, count(*) n
         FROM user_custom_badges ub
         JOIN users u ON u.id = ub.user_id
        GROUP BY u.id
        ORDER BY n DESC, u.username`,
    )
    .all() as { id: string; username: string; n: number }[];
  console.log(`\ncustom tags granted directly — ${rows.length} user(s):`);
  if (rows.length === 0) console.log("   (none)");
  for (const r of rows) {
    console.log(`   ${r.username} (${r.n})`);
    for (const t of directTags(r.id)) console.log("       ", fmt(t));
  }
  console.log("\nInspect one user with --user <name>, then --remove <name|id> --apply.");
  db.close();
  process.exit(0);
}

// --- single user ------------------------------------------------------------
const user = findUser(USER);
if (!user) {
  console.error(`No user matching "${USER}".`);
  process.exit(1);
}

const direct = directTags(user.id);
const viaRole = roleTags(user.id);

console.log(`${user.username}${user.display ? ` (${user.display})` : ""}  ${user.id}`);

const stringBadges = parseBadgeList(user.badges);
if (stringBadges.length === 0 && user.badges.trim() && user.badges.trim() !== "[]")
  console.log("  ! users.badges is not a valid JSON array — leaving it alone");

console.log(`\n  string badges: ${stringBadges.length || "(none)"}`);
for (const b of stringBadges)
  console.log(
    "    ",
    b,
    STYLED_BADGES.has(b.trim().toUpperCase()) ? "" : "  <- unstyled, renders grey",
  );

console.log(`\n  custom tags, granted directly: ${direct.length || "(none)"}`);
for (const t of direct) console.log("    ", fmt(t));

console.log(`\n  custom tags from roles (remove the role, or the role's badge): ${viaRole.length || "(none)"}`);
for (const t of viaRole) console.log("    ", `${fmt(t)} via @${t.role}`);

if (!REMOVE_ALL && !REMOVE) {
  db.close();
  process.exit(0);
}

// A numeric --remove is a custom-tag id; anything else is a string badge name.
// Matching is case-insensitive and trimmed, because badges are free text and
// "dictator" / "DICTATOR " are the same tag to anyone reading the profile.
const wantsNumericId = REMOVE !== undefined && /^\d+$/.test(REMOVE.trim());
const needle = REMOVE?.trim().toLowerCase();

const tagTargets = REMOVE_ALL
  ? direct
  : wantsNumericId
    ? direct.filter((t) => String(t.id) === REMOVE!.trim())
    : [];

const stringTargets = REMOVE_ALL
  ? stringBadges
  : wantsNumericId
    ? []
    : stringBadges.filter((b) => b.trim().toLowerCase() === needle);

if (tagTargets.length === 0 && stringTargets.length === 0) {
  console.log(
    `\nNothing to remove: ${
      REMOVE_ALL
        ? "they have no string badges and no direct custom tags"
        : `"${REMOVE}" is not a string badge or a direct custom tag on this user`
    }.`,
  );
  db.close();
  process.exit(0);
}

console.log("\nwould remove:");
for (const b of stringTargets) console.log("   string badge", JSON.stringify(b));
for (const t of tagTargets) console.log("   custom tag  ", fmt(t));

if (!APPLY) {
  console.log("\nDry run — nothing written. Re-run with --apply.");
  db.close();
  process.exit(0);
}

let dropped = 0;
db.transaction(() => {
  if (stringTargets.length) {
    const removing = new Set(stringTargets.map((b) => b.trim().toLowerCase()));
    const kept = stringBadges.filter((b) => !removing.has(b.trim().toLowerCase()));
    db.query("UPDATE users SET badges = ? WHERE id = ?").run(
      JSON.stringify(kept),
      user.id,
    );
  }
  for (const t of tagTargets) if (removeFromUser(user.id, t.id)) dropped++;
})();

console.log(
  `\nremoved ${stringTargets.length} string badge(s) and ${tagTargets.length} custom tag(s) from ${user.username}` +
    (dropped ? `; ${dropped} badge row(s) deleted as unreferenced` : ""),
);
console.log(
  "Note: connected clients cache badges — they refresh on reload, or immediately " +
    "if the user is edited through mod tools (which broadcasts user_meta).",
);

db.close();
