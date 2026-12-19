import { sql, type SQL } from "drizzle-orm";

// The members directory's search grammar, answered by the database.
//
// The page used to download every account and filter in the browser with
// src/lib/memberQuery.ts. The parser below is that file's parser, kept
// identical on purpose (memberQuery.test.ts compares the two), and
// memberWhere() turns its result into SQL that matches the same members the
// browser's matchesQuery() did. Everything a user typed is a bound value;
// nothing from the query is ever spliced into the statement.

export const MEMBER_QUERY_MAX = 200;
// Every bare word is up to three LIKEs on each row a search reads, and the
// length cap alone still lets a hundred one-letter words through: that
// measured 175 ms a statement on 66k accounts, against 13 ms for one word.
export const MEMBER_WORDS_MAX = 12;
export const MEMBER_PAGE_SIZE = 24;
export const MEMBER_LIMIT_MAX = 100;
export const MEMBER_PAGE_MAX = 1_000_000;
// "Select all N matching" hands the owner ids, not rows. Above the account
// count on purpose: it bounds the response without stopping a select-all.
export const MEMBER_IDS_MAX = 100_000;

export interface MemberFilters {
  text: string[];
  /** Handles from `@name` terms. Matched against the username in full, never
   * as a substring, so `@cherri` finds cherri and not cherribot. */
  exact: string[];
  roles: string[];
  badges: string[];
  /** true = must be online, false = must be offline, undefined = don't care. */
  online?: boolean;
  plus?: boolean;
  hasRole?: boolean;
  hasBio?: boolean;
  before?: number;
  after?: number;
  /** Filters that parsed but named nothing we understand. */
  unknown: string[];
}

// Three shapes, in priority order: a filter whose value is quoted
// (role:"junior mod"), a bare quoted phrase (always literal text), and a run
// of non-space characters. The first alternative has to come first or \S+
// would eat `role:"junior` and leave `mod"` stranded.
const TOKEN_RE = /([A-Za-z]+:"[^"]*")|"([^"]*)"|(\S+)/g;

function parseDate(raw: string): number | null {
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : null;
}

function parseBool(raw: string): boolean | undefined {
  const v = raw.toLowerCase();
  if (v === "yes" || v === "true" || v === "1") return true;
  if (v === "no" || v === "false" || v === "0") return false;
  return undefined;
}

export function parseMemberQuery(input: string): MemberFilters {
  const f: MemberFilters = { text: [], exact: [], roles: [], badges: [], unknown: [] };
  for (const m of input.matchAll(TOKEN_RE)) {
    // A bare quoted phrase is always literal text — `"role:mod"` searches for
    // that string rather than filtering.
    if (m[2] !== undefined) {
      if (m[2]) f.text.push(m[2].toLowerCase());
      continue;
    }
    const token = m[1] ?? m[3] ?? "";
    if (!token) continue;

    // `@name` asks for that exact handle. Checked before the key:value split
    // so a handle is never mistaken for a filter. A lone `@` is dropped rather
    // than recorded as an empty handle, which would match nobody and silently
    // empty the results while the user is still typing.
    if (token.startsWith("@")) {
      const handle = token.slice(1).toLowerCase();
      if (handle) f.exact.push(handle);
      continue;
    }

    const colon = token.indexOf(":");
    if (colon <= 0) {
      f.text.push(token.toLowerCase());
      continue;
    }

    const key = token.slice(0, colon).toLowerCase();
    // Strip quotes from the value half of key:"some value".
    const value = token.slice(colon + 1).replace(/^"|"$/g, "");
    const lower = value.toLowerCase();

    switch (key) {
      case "role":
        f.roles.push(lower);
        break;
      case "badge":
        f.badges.push(lower);
        break;
      case "is":
        if (lower === "online") f.online = true;
        else if (lower === "offline") f.online = false;
        else if (lower === "plus" || lower === "premium") f.plus = true;
        else if (lower === "free") f.plus = false;
        else if (lower === "staff") f.hasRole = true;
        else f.unknown.push(token);
        break;
      case "has":
        if (lower === "role") f.hasRole = true;
        else if (lower === "bio") f.hasBio = true;
        else f.unknown.push(token);
        break;
      case "no":
        if (lower === "role") f.hasRole = false;
        else if (lower === "bio") f.hasBio = false;
        else f.unknown.push(token);
        break;
      case "online": {
        const b = parseBool(lower);
        if (b === undefined) f.unknown.push(token);
        else f.online = b;
        break;
      }
      case "before": {
        const t = parseDate(value);
        if (t === null) f.unknown.push(token);
        else f.before = t;
        break;
      }
      case "after": {
        const t = parseDate(value);
        if (t === null) f.unknown.push(token);
        else f.after = t;
        break;
      }
      default:
        f.unknown.push(token);
    }
  }
  return f;
}

/** One cache key per meaning: `  cherri ` and `cherri` share a count. */
export function memberFilterKey(f: MemberFilters): string {
  return JSON.stringify({ ...f, unknown: undefined });
}

/**
 * What the SQL cannot read from the users table. The caller loads only the
 * parts memberQueryNeeds() asks for and passes [] for the rest.
 */
export type MemberQueryContext = {
  /** Every role. Names are matched here, in JS, so `role:` folds case the way
   * the browser did. */
  roles: { id: number; name: string }[];
  /** The server's own online set. */
  online: string[];
  /** Everyone whose merged badge list is not empty: lowercased badge names,
   * and whether one of them is a Plus badge. */
  holders: { id: string; names: string[]; plus: boolean }[];
};

export function memberQueryNeeds(f: MemberFilters): Record<keyof MemberQueryContext, boolean> {
  return {
    roles: f.roles.length > 0 || f.hasRole !== undefined,
    online: f.online !== undefined,
    holders: f.badges.length > 0 || f.plus !== undefined,
  };
}

// One bound value however long the list is: Bun's SQLite binding wraps its
// parameter count at 65,536, and the online set alone can pass that.
const idList = (ids: (string | number)[]): SQL =>
  sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`;

const NON_ASCII = /[\u0080-\uffff]/;
// GLOB for "has a character outside ASCII".
const HAS_NON_ASCII = "*[^\u0001-\u007f]*";
// What String.prototype.trim() strips. SQLite's own trim() takes spaces only.
const JS_WHITESPACE =
  "\t\n\v\f\r                  　﻿";

// created_at is always Date#toISOString(), which sorts as text the way it
// sorts as a time, but only inside years 0000 to 9999: outside them the
// string grows a sign. A bound past either end becomes a string that sorts
// before or after every stored value.
function isoBound(t: number): string {
  if (t < -62_167_219_200_000) return "";
  if (t > 253_402_300_799_999) return "~";
  return new Date(t).toISOString();
}

/**
 * The WHERE clause for a parsed query, over `users u`.
 *
 * `residual` is the bare words SQL could not match exactly: SQLite folds case
 * for A to Z only, so a word with any other letter (`josé`, `привет`) would
 * miss `JOSÉ`. The clause then only narrows to rows that contain a non-ASCII
 * character at all, and the caller finishes with matchesText() in JS.
 *
 * Known gap, the one place this differs from the browser's filter: an ASCII
 * word does not match through U+0130 (İ) or U+212A (the Kelvin sign), the
 * two non-ASCII capitals JS lowercases to an ASCII letter.
 */
export function memberWhere(
  f: MemberFilters,
  ctx: MemberQueryContext,
): { where: SQL; residual: string[] } {
  const conds: SQL[] = [];
  const residual: string[] = [];

  for (const word of f.text) {
    if (NON_ASCII.test(word)) {
      residual.push(word);
      continue;
    }
    // LIKE, not instr(lower(col)): the same ASCII-only folding at half the
    // cost, because it does not build a lowered copy of every bio it reads.
    const like = `%${word.replace(/[\\%_]/g, "\\$&")}%`;
    conds.push(
      sql`(u.display LIKE ${like} ESCAPE '\\' OR u.username LIKE ${like} ESCAPE '\\' OR u.bio LIKE ${like} ESCAPE '\\')`,
    );
  }
  if (residual.length)
    conds.push(
      sql`(u.display GLOB ${HAS_NON_ASCII} OR u.username GLOB ${HAS_NON_ASCII} OR u.bio GLOB ${HAS_NON_ASCII})`,
    );

  // Several @handles OR together, the same way repeating role: or badge: does.
  // NOCASE is the column's own collation, so this is a seek on its unique index.
  if (f.exact.length)
    conds.push(
      sql`u.username COLLATE NOCASE IN (${sql.join(f.exact.map((h) => sql`${h}`), sql`, `)})`,
    );

  // A role with an empty name never counted in the browser, where role names
  // were looked up and the blanks dropped; a membership row whose role is gone
  // did not either.
  const named = ctx.roles.filter((r) => r.name);
  const holdsOneOf = (roles: { id: number }[]): SQL =>
    sql`u.id IN (SELECT ur.user_id FROM user_roles ur WHERE ur.role_id IN ${idList(roles.map((r) => r.id))})`;
  // Role and badge names match on substring so `role:mod` finds "Moderator"
  // without anyone having to type it exactly.
  if (f.roles.length)
    conds.push(holdsOneOf(named.filter((r) => f.roles.some((v) => r.name.toLowerCase().includes(v)))));
  if (f.hasRole !== undefined)
    conds.push(f.hasRole ? holdsOneOf(named) : sql`NOT ${holdsOneOf(named)}`);

  if (f.badges.length)
    conds.push(
      sql`u.id IN ${idList(
        ctx.holders
          .filter((h) => f.badges.some((b) => h.names.some((n) => n.includes(b))))
          .map((h) => h.id),
      )}`,
    );
  if (f.plus !== undefined)
    conds.push(
      sql`u.id ${f.plus ? sql`IN` : sql`NOT IN`} ${idList(ctx.holders.filter((h) => h.plus).map((h) => h.id))}`,
    );

  if (f.online !== undefined)
    conds.push(sql`u.id ${f.online ? sql`IN` : sql`NOT IN`} ${idList(ctx.online)}`);

  if (f.hasBio !== undefined)
    conds.push(
      sql`coalesce(trim(u.bio, ${JS_WHITESPACE}), '') ${f.hasBio ? sql`<>` : sql`=`} ''`,
    );

  if (f.before !== undefined) conds.push(sql`u.created_at < ${isoBound(f.before)}`);
  if (f.after !== undefined) conds.push(sql`u.created_at > ${isoBound(f.after)}`);

  return { where: conds.length ? sql.join(conds, sql` AND `) : sql`1`, residual };
}

/** The browser's bare-word test, for the words memberWhere() handed back. */
export function matchesText(
  row: { display: string; username: string; bio: string | null },
  words: string[],
): boolean {
  return words.every(
    (word) =>
      row.display.toLowerCase().includes(word) ||
      row.username.toLowerCase().includes(word) ||
      (row.bio?.toLowerCase().includes(word) ?? false),
  );
}
