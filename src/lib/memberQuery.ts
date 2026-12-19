// Search grammar for the members directory.
//
// A query is a mix of bare words (matched against display name, handle and
// bio), `@handle` terms (an exact handle match, no substrings) and `key:value`
// filters. Everything is ANDed; repeating a filter ORs its values, so
// `role:mod role:admin` finds users with either. Values may be quoted to
// include spaces: role:"Junior Mod".
//
// Only the parser lives here. The filtering runs on the server, which holds one
// page at a time: the mod panel parses with this and sends structured params
// to /api/mod/members, and the members directory sends the raw text to
// /api/users/list, where server/lib/memberQuery.ts keeps the same parser (its
// test compares the two) and builds the SQL.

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
