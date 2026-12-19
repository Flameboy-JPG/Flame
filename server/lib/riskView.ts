import { createHmac } from "crypto";
import { isIP } from "node:net";
import { requireSecret } from "./auth";
import { riskRef } from "./intelligence";
import { LEVEL, moderationLevel, type ModerationSubject } from "./moderationHierarchy";
import { PERMISSIONS, getEffectivePermissions } from "./permissions";
import type { LinkKind } from "./userDevices";

// Everything a risk response says about an account goes through shapeDossier()
// or shapeEvent(): one place decides what each staff tier may see, so a route
// never has to remember which field is owner-only. Raw IPs and raw device ids
// leave this file only at the owner tier.

export type RiskTier = "none" | "mod" | "admin" | "manager" | "owner";
export type RiskBand = "low" | "medium" | "high";
export type LinkStrength = "definitive" | "strong" | "medium";
export type DeviceKind = "did" | "hw" | "fp";
export type MaskKind = "ip" | DeviceKind;

const RANK: Record<RiskTier, number> = { none: 0, mod: 1, admin: 2, manager: 3, owner: 4 };
export const atLeast = (tier: RiskTier, min: RiskTier) => RANK[tier] >= RANK[min];

// A staffer sits in one tier. Managers and owners come from the hierarchy;
// below them, VIEW_RISK is what makes an Admin, and the bits that already let
// someone ban or look up alts make a mod. A trial mod with neither sees nothing.
export function riskTier(subject: ModerationSubject): RiskTier {
  const level = moderationLevel(subject);
  if (level >= LEVEL.ADMINISTRATOR) return "owner";
  if (level === LEVEL.MANAGER) return "manager";
  if (level === LEVEL.STAFF) {
    if (subject.permissions & PERMISSIONS.VIEW_RISK) return "admin";
    if (subject.permissions & (PERMISSIONS.BAN_MEMBERS | PERMISSIONS.VIEW_ALTS)) return "mod";
  }
  return "none";
}

// moderationLevel() reads effective permissions, which a raw session user does
// not carry: handing one in unresolved would read as "no bits" and shape for nobody.
export async function riskTierOf(me: {
  id: string;
  username: string;
  badges?: string | null;
}): Promise<RiskTier> {
  return riskTier({ ...me, permissions: await getEffectivePermissions(me) });
}

// A masked reference lets a manager tell "the same network" from "another one"
// and quote it to the owner, without the value itself. Keyed off the session
// secret so it is stable across restarts and cannot be rebuilt from a list of
// candidate IPs. The kind is in the message so one value never maps to the
// same ref as a different kind of identifier.
const PREFIX: Record<MaskKind, string> = { ip: "net-", did: "dev-", hw: "hw-", fp: "fp-" };
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
let maskSecret: string | null = null;

export function maskRef(value: string, kind: MaskKind): string {
  maskSecret ??= requireSecret("JWT_SECRET", "cherri_jwt_secret_placeholder");
  const digest = createHmac("sha256", maskSecret).update(`risk-mask:${kind}:${value}`).digest();
  let out = "";
  let acc = 0;
  let bits = 0;
  // 5 bytes = 40 bits = 8 base32 characters.
  for (const byte of digest.subarray(0, 5)) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return PREFIX[kind] + out;
}

/** A hardware_bans / user_devices key split into its kind and the bare
 * value the risk tables store, so a ref made from either matches the other. */
export function deviceKey(key: string): { kind: DeviceKind; value: string } {
  if (key.startsWith("did:")) return { kind: "did", value: key.slice(4) };
  if (key.startsWith("hw:")) return { kind: "hw", value: key.slice(3) };
  // Only a 64-hex value is a legacy salted fingerprint. A bare 32-hex id (the
  // library's visitor id, backfilled) or an fb_ fallback is a hardware hash,
  // and must be judged by how many machines share it, like any hw: key.
  if (!/^[0-9a-f]{64}$/.test(key)) return { kind: "hw", value: key };
  return { kind: "fp", value: key };
}

export function maskKey(key: string): string {
  const { kind, value } = deviceKey(key);
  return maskRef(value, kind);
}

export type AllowKind = "ip" | "cidr" | "asn";

export function allowKind(value: string): AllowKind {
  if (/^AS\d+$/i.test(value)) return "asn";
  return value.includes("/") ? "cidr" : "ip";
}

/** The value as the allowlist stores it, or null when it is not one. */
export function validAllowValue(kind: AllowKind, value: string): string | null {
  if (kind === "asn") return /^AS\d{1,10}$/i.test(value) ? value.toUpperCase() : null;
  if (kind === "ip") return isIP(value) !== 0 ? value : null;
  const [addr, bitsRaw, extra] = value.split("/");
  const family = isIP(addr ?? "");
  const bits = Number(bitsRaw);
  if (extra !== undefined || !family || !/^\d{1,3}$/.test(bitsRaw ?? "")) return null;
  // A short prefix is a typo that would let every VPN on earth through.
  return family === 4 ? (bits >= 8 && bits <= 32 ? value : null) : bits >= 16 && bits <= 128 ? value : null;
}

/** Who may add or remove an allowlist entry of this kind: an address names a
 * person's network, so only the owner, who sees addresses, may let one
 * through; a provider is a manager's call. Null when `tier` may. */
export function allowGate(kind: AllowKind, tier: RiskTier): string | null {
  if (kind === "asn") return atLeast(tier, "manager") ? null : "Managers and up";
  return tier === "owner" ? null : "Owner only";
}

/** An ip_allowlist value as a tier may read it: the owner the value, Admin
 * and up an ASN (a provider, not a person), everyone else a `net-` ref. */
export function shapeAllowValue(value: string, tier: RiskTier): string {
  if (tier === "owner") return value;
  if (allowKind(value) === "asn" && atLeast(tier, "admin")) return value;
  return maskRef(value, "ip");
}

// Free text staff typed next to a network (an allowlist note) can carry the
// address itself; below the owner it goes out without one.
export function redactIps(text: string): string {
  return text
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}(?:\/\d{1,3})?(?![\w:])/gi, "[ip]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g, "[ip]");
}

// --- What the endpoint builds -------------------------------------------------

export interface RawDevice {
  kind: DeviceKind;
  value: string;
  firstSeen: string;
  lastSeen: string;
  accounts: number;
  fleet: boolean;
  usable: boolean;
  banned: boolean;
  /** From the did's v7 timestamp; null for hw and fp, which carry none. */
  ageMs: number | null;
  platform: string | null;
  browser: string | null;
}

export interface RawNetwork {
  ip: string;
  firstSeen: string;
  lastSeen: string;
  accounts: number;
  asn: string | null;
  asnName: string | null;
  asnType: string | null;
  companyType: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  privacy: NetworkPrivacy | null;
  school: boolean;
  shared: boolean;
}

export interface NetworkPrivacy {
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  relay: boolean;
  hosting: boolean;
}

export interface RawLink {
  userId: string;
  username: string;
  strength: LinkStrength;
  /** Every way the two accounts are tied, which is what a link signal is
   * matched against. */
  kinds: LinkKind[];
  why: string[];
  banned: boolean;
  lastSeen: string | null;
  /** Staff marked this link as not an alt. Only an owner still sees it. */
  cleared: boolean;
}

export interface RawRiskEvent {
  id: number;
  at: string;
  event: string;
  action: string;
  score: number | null;
  enforced: boolean;
  signals: string[];
  ip: string | null;
  did: string | null;
  hw: string | null;
  fp?: string | null;
  asn?: string | null;
  /** Set on feed rows, where the event is not already under one account. */
  userId?: string | null;
  username?: string | null;
  /** Banned accounts a sign-up linked to (its detail.links), resolved to names. */
  linkedBanned?: { id: string; username: string }[];
  detail: unknown;
}

export interface RawDossier {
  user: {
    id: string;
    username: string;
    createdAt: string;
    banned: boolean;
    bannedUntil: string | null;
    watchedUntil: string | null;
    watchReason: { label: string; linkedUserIds: string[]; signals: string[] } | null;
    probation: boolean;
    trust: string | null;
  };
  /** Latest register or login score. */
  score: number | null;
  /** Latest signals, as signal names (never values). */
  signals: string[];
  devices: RawDevice[];
  networks: RawNetwork[];
  links: RawLink[];
  events: RawRiskEvent[];
  email: string | null;
}

// --- What each tier gets back -------------------------------------------------

/** `code` is the signal name, admin and up; a mod gets the label alone. */
export interface ShapedSignal {
  label: string;
  code?: string;
}

export interface ShapedLink {
  userId: string;
  username: string;
  strength: LinkStrength;
  /** "Definitive match" and so on: the strength as staff read it. */
  label: string;
  banned: boolean;
  /** Admin and up. */
  why?: string[];
  lastSeen?: string | null;
  /** Owner only, the one tier that still sees cleared links. */
  cleared?: boolean;
}

export type DeviceClass = "unique" | "fleet" | `shared ${number}`;

export interface ShapedDevice {
  kind: DeviceKind;
  ageMs: number | null;
  banned: boolean;
  class: DeviceClass;
  /** Admin and up. */
  platform?: string | null;
  browser?: string | null;
  /** Admin and up: `dev-xxxxxxxx`, `hw-…`, `fp-…`. */
  ref?: string;
  firstSeen?: string;
  lastSeen?: string;
  accounts?: number;
  fleet?: boolean;
  usable?: boolean;
  /** Owner only. */
  value?: string;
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
  /** Manager and up. */
  ref?: string;
  city?: string | null;
  timezone?: string | null;
  /** Owner only. */
  ip?: string;
}

export interface ShapedEvent {
  id: number;
  /** What a refused visitor is shown (riskRef): the id in base 32, so it
   * names the row and nothing else. */
  ref: string;
  at: string;
  event: string;
  action: string;
  score: number | null;
  enforced: boolean;
  asn?: string | null;
  userId?: string | null;
  username?: string | null;
  linkedBanned?: { id: string; username: string }[];
  /** Manager and up. */
  signals?: ShapedSignal[];
  ipRef?: string | null;
  didRef?: string | null;
  hwRef?: string | null;
  fpRef?: string | null;
  /** Owner only. */
  ip?: string | null;
  did?: string | null;
  hw?: string | null;
  fp?: string | null;
  detail?: unknown;
}

export interface ShapedDossier {
  tier: Exclude<RiskTier, "none">;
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
  /** Admin and up, both. */
  score: number | null;
  band: RiskBand | null;
  signals: ShapedSignal[];
  links: ShapedLink[];
  /** Null for a mod: no device data at all. Length is the device count. */
  devices: ShapedDevice[] | null;
  /** Null for a mod. */
  networks: ShapedNetwork[] | null;
  /** All false for a mod. */
  networkSummary: { school: boolean; anonymiser: boolean };
  /** Null for a mod. */
  events: ShapedEvent[] | null;
  /** Admin and manager: the domain, no `@`. Owner: the whole address. */
  email: string | null;
}

// Watching starts at a medium score: 50 is the register-time watch line.
export function riskBand(score: number | null): RiskBand | null {
  if (score === null) return null;
  return score >= 50 ? "high" : score >= 25 ? "medium" : "low";
}

const SIGNAL_LABELS: Record<string, string> = {
  banned_device: "Device is banned",
  ip_banned: "Network closed after ban evasion",
  ip_hw_banned: "Device blocked on this network after ban evasion",
  network_ban_burst: "Active ban-evasion burst on this network",
  linked_banned_did: "Same browser as a banned account",
  linked_banned_fp: "Same device profile as a banned account",
  linked_banned_hw_net: "Same computer and network as a banned account",
  linked_banned_hw_asn: "Same computer and provider as a banned account",
  linked_banned_net: "Same home network as a banned account",
  linked_past_did: "Same browser as a formerly banned account",
  linked_shared_did: "Shares a busy browser with a banned account",
  linked_live_did: "Same browser as a banned account and a live one",
  banned_hw: "Computer under an automatic ban",
  linked_banned_ext: "Same browser profile and extensions as a banned account",
  linked_banned_tm: "Same browser fingerprint and graphics as a banned account",
  no_check: "Signed up without the browser check",
  tamper: "Browser looks automated or altered",
  no_input: "Form sent without typing",
  // Sign-up counts, not links: the accounts they count need not be listed.
  multi_account_did: "Several sign-ups from one browser in a day",
  high_activity_hw: "Several sign-ups from one computer in a day",
  high_activity_ip: "Several sign-ups from one network in an hour",
  username_like_banned: "Username resembles a banned account",
  tz_mismatch: "Browser time zone differs from the network's",
  relay: "iCloud Private Relay",
  cloud_hosting: "Signed up from a cloud or VPS provider",
  no_gpu_accel: "Signed up without GPU acceleration",
  did_missing: "No device id sent",
  fresh_did: "Brand-new device id",
  ip_unchecked: "Network could not be checked",
  // Coin moves refused by coinGuard, not sign-up signals.
  coin_banned: "Tried to move coins while banned",
  coin_linked: "Tried to move coins to a linked account",
  coin_linked_did: "Same browser as the account it sent coins to",
  coin_linked_fp: "Same legacy device id as the account it sent coins to",
  coin_linked_hw_net: "Same computer and network as the account it sent coins to",
  coin_linked_net: "Same home network as the account it sent coins to",
  coin_linked_ext: "Same browser profile as the account it sent coins to",
  coin_linked_tm: "Same browser fingerprint as the account it sent coins to",
  coin_watched: "Tried to move coins while watched",
  coin_too_new: "Tried to move coins as a new account",
  coin_unearned: "Tried to move more coins than it has sent channel messages",
  coin_fan_in: "Coins from many new accounts",
  coin_daily_limit: "Over a young account's daily gift limit",
};

// What a mod may read of the signals: why this account is tied to a banned one.
const isLinkSignal = (code: string) =>
  code === "banned_device" || code === "banned_hw" || code.startsWith("linked_");

function humanize(code: string): string {
  const text = code.replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The signal codes a tier may read, for lists that label them client-side. */
export function signalCodes(codes: string[], tier: RiskTier): string[] {
  return atLeast(tier, "admin") ? codes : codes.filter(isLinkSignal);
}

// Which kind of link each "linked to a banned account" signal comes from.
// Signals are written at sign-up and never redone, while the list of links is
// worked out again on every view, so the two drift apart.
const SIGNAL_LINK: Record<string, LinkKind> = {
  linked_banned_did: "did",
  linked_past_did: "did",
  linked_shared_did: "did",
  linked_live_did: "did",
  linked_banned_fp: "fp",
  linked_banned_hw_net: "hw_net",
  linked_banned_hw_asn: "hw_asn",
  linked_banned_net: "net",
  linked_banned_ext: "ext",
  linked_banned_tm: "tm",
};

/** The signals minus any that claim a link the reader cannot see. A mod never
 * sees a possible match and nobody below the owner sees a cleared one, so
 * "Same home network as a banned account" over "No linked accounts found" was
 * a verdict with nothing behind it. */
function backedSignals(codes: string[], links: RawLink[]): string[] {
  const kinds = new Set(links.flatMap((l) => l.kinds));
  return codes.filter((c) => {
    const kind = SIGNAL_LINK[c];
    return !kind || kinds.has(kind);
  });
}

export function shapeSignals(codes: string[], tier: RiskTier): ShapedSignal[] {
  if (!atLeast(tier, "admin"))
    return codes.filter(isLinkSignal).map((c) => ({ label: SIGNAL_LABELS[c] ?? humanize(c) }));
  return codes.map((c) => ({ label: SIGNAL_LABELS[c] ?? humanize(c), code: c }));
}

const STRENGTH_LABELS: Record<LinkStrength, string> = {
  definitive: "Definitive match",
  strong: "Strong match",
  medium: "Possible match",
};

function shapeLink(l: RawLink, tier: RiskTier): ShapedLink {
  const out: ShapedLink = {
    userId: l.userId,
    username: l.username,
    strength: l.strength,
    label: STRENGTH_LABELS[l.strength],
    banned: l.banned,
  };
  if (atLeast(tier, "admin")) {
    out.why = l.why;
    out.lastSeen = l.lastSeen;
  }
  if (tier === "owner") out.cleared = l.cleared;
  return out;
}

function deviceClass(d: RawDevice): DeviceClass {
  if (d.fleet) return "fleet";
  return d.accounts > 1 ? `shared ${d.accounts}` : "unique";
}

function shapeDevice(d: RawDevice, tier: RiskTier): ShapedDevice {
  const out: ShapedDevice = {
    kind: d.kind,
    ageMs: d.ageMs,
    banned: d.banned,
    class: deviceClass(d),
  };
  // An admin may ban a device from the dossier, and the ref is what that
  // sends: it names the device without being it.
  if (atLeast(tier, "admin")) {
    out.platform = d.platform;
    out.browser = d.browser;
    out.ref = maskRef(d.value, d.kind);
  }
  // The owner asked for managers to see "pretty much a full view": everything
  // about a device but the identifier itself.
  if (atLeast(tier, "manager")) {
    out.firstSeen = d.firstSeen;
    out.lastSeen = d.lastSeen;
    out.accounts = d.accounts;
    out.fleet = d.fleet;
    out.usable = d.usable;
  }
  if (tier === "owner") out.value = d.value;
  return out;
}

function shapeNetwork(n: RawNetwork, tier: RiskTier): ShapedNetwork {
  const out: ShapedNetwork = {
    asn: n.asn,
    asnName: n.asnName,
    asnType: n.asnType,
    companyType: n.companyType,
    privacy: n.privacy,
    school: n.school,
    shared: n.shared,
    accounts: n.accounts,
    firstSeen: n.firstSeen,
    lastSeen: n.lastSeen,
    country: n.country,
    region: n.region,
  };
  if (atLeast(tier, "manager")) {
    out.ref = maskRef(n.ip, "ip");
    out.city = n.city;
    out.timezone = n.timezone;
  }
  if (tier === "owner") out.ip = n.ip;
  return out;
}

// Hosting counts: signups from a datacenter are refused for the same reason.
function anonymiser(n: RawNetwork): boolean {
  const p = n.privacy;
  return !!p && (p.vpn || p.proxy || p.tor || p.relay || p.hosting);
}

export function shapeEvent(e: RawRiskEvent, tier: RiskTier): ShapedEvent | null {
  if (!atLeast(tier, "admin")) return null;
  const out: ShapedEvent = {
    id: e.id,
    ref: riskRef(e.id),
    at: e.at,
    event: e.event,
    action: e.action,
    score: e.score,
    enforced: e.enforced,
  };
  if (e.asn !== undefined) out.asn = e.asn;
  if (e.userId !== undefined) out.userId = e.userId;
  if (e.username !== undefined) out.username = e.username;
  if (e.linkedBanned !== undefined) out.linkedBanned = e.linkedBanned;
  if (atLeast(tier, "manager")) {
    out.signals = shapeSignals(e.signals, tier);
    out.ipRef = e.ip ? maskRef(e.ip, "ip") : null;
    out.didRef = e.did ? maskRef(e.did, "did") : null;
    out.hwRef = e.hw ? maskRef(e.hw, "hw") : null;
    out.fpRef = e.fp ? maskRef(e.fp, "fp") : null;
  }
  if (tier === "owner") {
    out.ip = e.ip;
    out.did = e.did;
    out.hw = e.hw;
    out.fp = e.fp ?? null;
    out.detail = e.detail;
  }
  return out;
}

function shapeEmail(email: string | null, tier: RiskTier): string | null {
  if (!email || !atLeast(tier, "admin")) return null;
  if (tier === "owner") return email;
  const at = email.lastIndexOf("@");
  return at > 0 && at < email.length - 1 ? email.slice(at + 1).toLowerCase() : null;
}

export function shapeDossier(
  raw: RawDossier,
  tier: RiskTier,
  now: number = Date.now(),
): ShapedDossier | null {
  if (tier === "none") return null;
  const admin = atLeast(tier, "admin");
  const u = raw.user;
  const watchedUntil = u.watchedUntil ? Date.parse(u.watchedUntil) : NaN;

  // A mod reads the strong links only; cleared ones are the owner's to review.
  const seen = raw.links
    .filter((l) => tier === "owner" || !l.cleared)
    .filter((l) => admin || l.strength !== "medium");
  const links = seen.map((l) => shapeLink(l, tier));

  // Staff asked that a mod see alt detection only: the links and the link
  // signals. The band, the watch reason, probation, trust and the network
  // flags start at admin. They go out false or null rather than missing,
  // because older clients read `probation` and `networkSummary` unguarded.
  // `watched` stays: the Watch / Clear watch buttons pick by it, and a mod's
  // profile view already shows the watch from /api/mod/status.
  return {
    tier,
    user: {
      id: u.id,
      username: u.username,
      createdAt: u.createdAt,
      banned: u.banned,
      bannedUntil: u.bannedUntil,
      watched: watchedUntil > now,
      watchedUntil: admin ? u.watchedUntil : null,
      watch:
        admin && u.watchReason
          ? { label: u.watchReason.label, signals: shapeSignals(backedSignals(u.watchReason.signals, seen), tier) }
          : null,
      probation: admin && u.probation,
      trust: admin ? u.trust : null,
    },
    score: admin ? raw.score : null,
    band: admin ? riskBand(raw.score) : null,
    signals: shapeSignals(backedSignals(raw.signals, seen), tier),
    links,
    devices: admin ? raw.devices.map((d) => shapeDevice(d, tier)) : null,
    networks: admin ? raw.networks.map((n) => shapeNetwork(n, tier)) : null,
    networkSummary: {
      school: admin && raw.networks.some((n) => n.school),
      anonymiser: admin && raw.networks.some(anonymiser),
    },
    events: admin
      ? raw.events.map((e) => shapeEvent(e, tier)).filter((e): e is ShapedEvent => e !== null)
      : null,
    email: shapeEmail(raw.email, tier),
  };
}
