import { formatMinutes } from "../../lib/duration";

// Client copies of the Shaped* types in server/lib/riskView.ts, which this
// side cannot import. Every field a tier may not see is absent or null, so
// nothing here may assume one is there.

export type RiskTier = "mod" | "admin" | "manager" | "owner";
export type RiskBand = "low" | "medium" | "high";
export type LinkStrength = "definitive" | "strong" | "medium";
export type DeviceKind = "did" | "hw" | "fp";

export interface ShapedSignal {
  label: string;
  code?: string;
}

export interface NetworkPrivacy {
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  relay: boolean;
  hosting: boolean;
}

export interface ShapedLink {
  userId: string;
  username: string;
  strength: LinkStrength;
  label: string;
  banned: boolean;
  why?: string[];
  lastSeen?: string | null;
  cleared?: boolean;
}

export interface ShapedDevice {
  kind: DeviceKind;
  ageMs: number | null;
  banned: boolean;
  class: string;
  ref?: string;
  value?: string;
  firstSeen?: string;
  lastSeen?: string;
  accounts?: number;
  fleet?: boolean;
  usable?: boolean;
  platform?: string | null;
  browser?: string | null;
}

export interface ShapedNetwork {
  asn: string | null;
  asnName: string | null;
  asnType: string | null;
  companyType: string | null;
  privacy: NetworkPrivacy | null;
  school: boolean;
  shared: boolean;
  accounts: number;
  firstSeen: string;
  lastSeen: string;
  country: string | null;
  region: string | null;
  ref?: string;
  city?: string | null;
  timezone?: string | null;
  ip?: string;
}

export interface ShapedEvent {
  id: number;
  at: string;
  event: string;
  action: string;
  score: number | null;
  enforced: boolean;
  asn?: string | null;
  userId?: string | null;
  username?: string | null;
  signals?: ShapedSignal[];
  ipRef?: string | null;
  didRef?: string | null;
  hwRef?: string | null;
  fpRef?: string | null;
  ip?: string | null;
  did?: string | null;
  hw?: string | null;
  fp?: string | null;
  detail?: unknown;
  /** Not in the contract yet: the banned accounts a signup was linked to. */
  linkedBanned?: { id: string; username: string }[];
}

export interface ShapedDossier {
  tier: RiskTier;
  user: {
    id: string;
    username: string;
    createdAt: string;
    banned: boolean;
    bannedUntil: string | null;
    watched: boolean;
    watchedUntil: string | null;
    watch: { label: string; signals: ShapedSignal[] } | null;
    probation: boolean;
    trust: string | null;
  };
  score: number | null;
  band: RiskBand | null;
  signals: ShapedSignal[];
  links: ShapedLink[];
  devices: ShapedDevice[] | null;
  networks: ShapedNetwork[] | null;
  networkSummary: { school: boolean; anonymiser: boolean };
  events: ShapedEvent[] | null;
  email: string | null;
}

const RANK: Record<string, number> = { mod: 1, admin: 2, manager: 3, owner: 4 };

/** "none", undefined and anything unknown rank below every tier. */
export const atLeast = (tier: string | null | undefined, min: RiskTier): boolean =>
  (RANK[tier ?? ""] ?? 0) >= RANK[min];

// Status tags. Whole literals so Tailwind finds them.
export const TAG_ROSE = "rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-400";
export const TAG_AMBER = "rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400";
export const TAG_EMERALD = "rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400";
export const TAG_MUTED = "rounded bg-(--bg-3) px-1.5 py-0.5 text-[10px] font-semibold text-(--text-muted)";

export const BAND_TAG: Record<RiskBand, string> = { high: TAG_ROSE, medium: TAG_AMBER, low: TAG_EMERALD };

// Same lines as riskBand() on the server: 50 is where a signup gets watched.
export function bandOf(score: number | null, band: RiskBand | null = null): RiskBand | null {
  if (band) return band;
  if (score === null) return null;
  return score >= 50 ? "high" : score >= 25 ? "medium" : "low";
}

/** "Score 62 · high", or "High risk" from an older server, which sent a mod the band alone. */
export function scoreText(score: number | null, band: RiskBand | null): string {
  const b = bandOf(score, band);
  if (score !== null) return `Score ${score}${b ? ` · ${b}` : ""}`;
  return b ? `${b[0].toUpperCase()}${b.slice(1)} risk` : "No score yet";
}

const DEVICE_KINDS: Record<string, string> = { did: "Browser", hw: "Hardware", fp: "Legacy id" };
export const deviceKindLabel = (kind: string): string => DEVICE_KINDS[kind] ?? kind;

/** "unique", "fleet" or "shared N", as riskView sends it. */
export function deviceClassLabel(cls: string): string {
  if (cls === "unique") return "Unique";
  if (cls === "fleet") return "Fleet";
  const n = /^shared (\d+)$/.exec(cls)?.[1];
  return n ? `Shared by ${n}` : cls;
}

export const ageLabel = (ms: number | null): string | null =>
  ms === null || !Number.isFinite(ms) ? null : `${formatMinutes(ms / 60_000)} old`;

const NETWORK_TYPES: Record<string, string> = {
  education: "School",
  isp: "ISP",
  business: "Business",
  hosting: "Hosting",
  government: "Government",
};

/** One badge for what kind of network it is. School wins: it is the one that changes what staff may do. */
export function networkTypeLabel(n: Pick<ShapedNetwork, "school" | "asnType" | "companyType">): string | null {
  if (n.school) return "School";
  const type = (n.asnType || n.companyType || "").toLowerCase();
  return type ? (NETWORK_TYPES[type] ?? type[0].toUpperCase() + type.slice(1)) : null;
}

const PRIVACY: [keyof NetworkPrivacy, string][] = [
  ["vpn", "VPN"],
  ["proxy", "Proxy"],
  ["tor", "Tor"],
  ["relay", "Relay"],
  ["hosting", "Hosting"],
];

export const privacyTags = (p: NetworkPrivacy | null | undefined): string[] =>
  p ? PRIVACY.filter(([k]) => p[k]).map(([, label]) => label) : [];

export const geoLabel = (n: Pick<ShapedNetwork, "country" | "region"> & { city?: string | null }): string =>
  [n.city, n.region, n.country].filter(Boolean).join(", ");

export const STRENGTH: Record<LinkStrength, { label: string; tag: string }> = {
  definitive: { label: "Same browser", tag: TAG_ROSE },
  strong: { label: "Strong", tag: TAG_AMBER },
  medium: { label: "Medium", tag: TAG_MUTED },
};

const accounts = (n: number) => `${n} account${n === 1 ? "" : "s"}`;

/** The dossier's answer in a sentence, from the links alone. A cleared link
 * is staff saying "not an alt", so it is not counted against the account. */
export function dossierSummary(links: ShapedLink[]): string {
  const live = links.filter((l) => !l.cleared);
  const sameBanned = live.filter((l) => l.banned && l.strength !== "medium");
  if (sameBanned.length) {
    const [first, ...rest] = sameBanned;
    return rest.length
      ? `Probably the same person as @${first.username} and ${rest.length} other banned ${rest.length === 1 ? "account" : "accounts"}.`
      : `Probably the same person as @${first.username}, who is banned.`;
  }
  if (!live.length) return "No sign of other accounts.";
  const n = live.length;
  const banned = live.filter((l) => l.banned).length;
  const tail =
    banned === 0
      ? n === 1 ? "It is not banned." : "None are banned."
      : banned === n
        ? n === 1 ? "It is banned." : "All are banned."
        : `${banned} ${banned === 1 ? "is" : "are"} banned.`;
  return `Linked to ${accounts(n)}. ${tail}`;
}

const EVENTS: Record<string, string> = {
  register: "Signup",
  register_blocked: "Signup blocked",
  login: "Login",
  device: "Device check",
  text_block: "Message blocked",
  text_flag: "Message flagged",
  autoban: "Automatic ban",
  watch: "Watched",
  unwatch: "Watch cleared",
  autoban_undone: "Autoban undone",
  ip_ban: "Network closed",
  ip_hw_ban: "Device closed on network",
  coin_block: "Coins blocked",
  chess_flag: "Chess flagged",
};

const COIN_BLOCKS: Record<string, string> = {
  banned: "Banned",
  linked: "Linked account",
  watched: "Watched",
  too_new: "New account",
  fan_in: "Many new senders",
  daily_limit: "Daily limit",
};

export const coinBlockLabel = (code: string | null): string =>
  (code && COIN_BLOCKS[code]) ?? "Blocked";

const COIN_MOVES: Record<string, string> = {
  gift_coins: "Coin gift",
  gift_item: "Item gift",
  versus: "1v1 stake",
  stake: "Playables stake",
};

export const coinMoveLabel = (move: string | null): string =>
  (move && COIN_MOVES[move]) ?? "Coin move";

const humanize = (code: string): string => {
  const text = code.replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : code;
};

export const eventLabel = (event: string): string => EVENTS[event] ?? humanize(event);

// In log mode the server records what it would have done and does nothing,
// which staff must not read as a block that happened.
export function actionLabel(action: string, enforced: boolean): string {
  const text = humanize(action);
  return !enforced && action !== "allow" && action !== "log" ? `${text} · logged only` : text;
}

// The server sends null for an event whose detail has no kind.
export const autobanKindLabel = (kind: string | null | undefined): string =>
  kind === "llm" ? "AI check" : kind === "slur" ? "Slur filter" : kind ? humanize(kind) : "Automatic";

/** A watch row's signals may come as names or as shaped signals. */
export const signalLabel = (s: string | ShapedSignal): string => (typeof s === "string" ? humanize(s) : s.label);

/** The identifiers an event carries: raw for an owner, refs for a manager, none below. */
export function eventRefs(e: ShapedEvent): string[] {
  const raw = [e.ip, e.did, e.hw, e.fp].filter((v): v is string => !!v);
  if (raw.length) return raw;
  return [e.ipRef, e.didRef, e.hwRef, e.fpRef].filter((v): v is string => !!v);
}

/** The ref a blocked visitor is shown, when the server sends it. */
export function blockRef(e: ShapedEvent): string | null {
  const d = e.detail as { ref?: unknown } | null | undefined;
  return d && typeof d.ref === "string" ? d.ref : null;
}

export type SignupItem =
  | { kind: "row"; row: ShapedEvent }
  | { kind: "group"; asn: string; rows: ShapedEvent[] };

// A wave of blocked signups from one provider reads as one line instead of a
// screen of identical rows. Only runs of two or more consecutive rows group,
// so the order of the feed is kept.
export function groupByAsn(rows: ShapedEvent[]): SignupItem[] {
  const out: SignupItem[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    const asn = row.asn;
    if (asn && last) {
      if (last.kind === "group" && last.asn === asn) {
        last.rows.push(row);
        continue;
      }
      if (last.kind === "row" && last.row.asn === asn) {
        out[out.length - 1] = { kind: "group", asn, rows: [last.row, row] };
        continue;
      }
    }
    out.push({ kind: "row", row });
  }
  return out;
}

/** "12 from AS16509 over 40m". */
export function groupLabel(g: { asn: string; rows: ShapedEvent[] }): string {
  const times = g.rows.map((r) => Date.parse(r.at)).filter(Number.isFinite);
  const span = times.length > 1 ? Math.max(...times) - Math.min(...times) : 0;
  return `${g.rows.length} from ${g.asn} over ${formatMinutes(span / 60_000)}`;
}

/** For a poll setter: the previous value when nothing changed, so readers do not re-render. */
export const keepIfSame = <T>(prev: T, next: T): T =>
  prev !== null && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
