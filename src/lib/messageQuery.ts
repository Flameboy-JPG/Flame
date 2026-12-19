// The chat search box: plain words plus Discord-style filters. The text is the
// one source of truth; the filter menu and the More filters form only ever
// read it with parseMessageQuery and write it back with serializeMessageQuery.

export const HAS_KINDS = ["link", "image", "gif", "poll", "music"] as const;
export type HasKind = (typeof HAS_KINDS)[number];

export interface MessageFilters {
  words: string[];
  from: string[];
  mentions: string[];
  has: HasKind[];
  before?: string;
  after?: string;
  during?: string;
  author?: "bot" | "user";
  /** A channel name or "all"; unset means the channel being viewed. */
  in?: string;
}

// Same shape as memberQuery's tokenizer: key:"quoted value", "phrase", word.
const TOKEN_RE = /([A-Za-z]+:"[^"]*")|"([^"]*)"|(\S+)/g;

export function emptyFilters(): MessageFilters {
  return { words: [], from: [], mentions: [], has: [] };
}

export function parseMessageQuery(raw: string): MessageFilters {
  const f = emptyFilters();
  for (const m of raw.matchAll(TOKEN_RE)) {
    const token = m[1] ?? m[3];
    if (m[2] !== undefined) {
      if (m[2].trim()) f.words.push(m[2].trim());
      continue;
    }
    const sep = token.indexOf(":");
    const key = sep > 0 ? token.slice(0, sep).toLowerCase() : "";
    const value = sep > 0 ? token.slice(sep + 1).replace(/^"|"$/g, "").trim() : "";
    const name = value.replace(/^[@#]/, "");
    switch (key) {
      case "from":
      case "mentions":
        if (name) f[key].push(name);
        continue;
      case "has": {
        const kind = name.toLowerCase();
        if ((HAS_KINDS as readonly string[]).includes(kind) && !f.has.includes(kind as HasKind))
          f.has.push(kind as HasKind);
        continue;
      }
      case "before":
      case "after":
      case "during":
        if (value) f[key] = value;
        continue;
      case "author":
        if (name === "bot" || name === "user") f.author = name;
        continue;
      case "in":
        if (name) f.in = name.toLowerCase();
        continue;
    }
    // Not a filter: a URL, a time like 12:30, or a typo. FTS drops the
    // punctuation anyway, so it still searches as text.
    f.words.push(token);
  }
  return f;
}

export function serializeMessageQuery(f: MessageFilters): string {
  const quote = (v: string) => (/\s/.test(v) ? `"${v}"` : v);
  return [
    ...f.words.map((w) => (/\s/.test(w) ? `"${w}"` : w)),
    ...f.from.map((u) => `from:@${u}`),
    ...f.mentions.map((u) => `mentions:@${u}`),
    ...f.has.map((h) => `has:${h}`),
    f.during && `during:${quote(f.during)}`,
    f.before && `before:${quote(f.before)}`,
    f.after && `after:${quote(f.after)}`,
    f.author && `author:${f.author}`,
    f.in && `in:${f.in === "all" ? "all" : `#${f.in}`}`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function usesStaffFilters(f: MessageFilters): boolean {
  return (
    f.from.length > 0 ||
    f.mentions.length > 0 ||
    f.has.length > 0 ||
    !!(f.before || f.after || f.during || f.author)
  );
}

// A bare YYYY-MM-DD is a day in the viewer's time zone; `new Date("2026-09-01")`
// would read it as UTC midnight and shift the day for everyone west of it.
function localDay(value: string): Date | null {
  const day = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const d = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function nextDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
}

/** URL params for GET /api/chat/search, or the first date it couldn't read.
 * `before:` means before that day starts, `after:` after it ends (as in
 * Discord), `during:` that whole day. */
export function toSearchParams(
  f: MessageFilters,
  currentRoom: string | null,
): { params: URLSearchParams } | { badDate: string } {
  const p = new URLSearchParams();
  if (f.words.length) p.set("q", f.words.join(" "));
  p.set("in", f.in ?? currentRoom ?? "all");
  for (const u of f.from) p.append("from", u);
  for (const u of f.mentions) p.append("mentions", u);
  for (const h of f.has) p.append("has", h);
  if (f.author) p.set("author", f.author);
  let start: Date | null = null;
  let end: Date | null = null;
  for (const [key, value] of [
    ["before", f.before],
    ["after", f.after],
    ["during", f.during],
  ] as const) {
    if (!value) continue;
    const d = localDay(value);
    if (!d) return { badDate: value };
    const dayOnly = /^\d{4}-\d{1,2}-\d{1,2}$/.test(value);
    if (key === "before") end = d;
    if (key === "after") start = dayOnly ? nextDay(d) : d;
    if (key === "during") {
      start = d;
      end = nextDay(d);
    }
  }
  if (start) p.set("after", start.toISOString());
  if (end) p.set("before", end.toISOString());
  return { params: p };
}
