// The browser check (the ahki package): a page in a frame that fingerprints
// the browser, scans for extensions and, when asked, shows a GeeTest puzzle;
// the pass it earns is what a sign-up or a flagged sign-in has to carry.
//
// None of the package is in this repository. scripts/ahki-sync.sh clones it
// to vendor/ahki, and it is loaded from there at boot. A server without it (or
// with a copy that does not load) runs with the check off: nothing is asked
// for and nothing is refused.
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { and, gt, inArray } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { db } from "../data/db";
import { deletedAccounts, users } from "../data/schema";
import { CHECK_SECRET } from "./auth";
import type { DeviceContext } from "./devicePayload";
import { activeHardwareBanAny } from "./hardwareBans";
import { cachedIpVerdict, TAMPER_MASK } from "./intelligence";
import { realClientIp } from "./request-ip";

export type CheckPurpose = "signup" | "login" | "sync" | "daily" | "gate" | "wisp";
export const CHECK_PURPOSES: readonly CheckPurpose[] = ["signup", "login", "sync", "daily", "gate", "wisp"];

/** What a verified pass says. `c` is the puzzle that was solved ("" for
 * none), `k` and `x` the browser profile, for profileUsers. */
export interface CheckPass {
  n: string;
  p: CheckPurpose;
  u: string;
  b: string;
  c: string;
  k?: string;
  x?: 0 | 1;
}
type Profile = Pick<CheckPass, "k" | "x">;

export interface StoredChecks {
  checks: Record<string, unknown>[];
  sameProfile: { users: string[]; crowded: boolean };
}

/** The accounts the package's stored checks put on one profile, fingerprint
 * or device id (its `related`), the account asked about among them. */
export interface CheckGroup {
  accounts: { userId: string; at: number }[];
  /** More than the package's crowding limit (ten): a fleet, never a person. */
  crowded: boolean;
  /** Seen on ChromeOS or from a school's network: an image strangers share. */
  fleet: boolean;
}
export interface CheckRelated {
  /** Fingerprint plus an extension set with extensions of its own. */
  profiles: CheckGroup[];
  /** Fingerprint and GPU, whatever the extensions. */
  devices: CheckGroup[];
  /** "did:" binds. */
  binds: (CheckGroup & { bind: string })[];
}

/** One address's gate traffic, from the package's history (gateSources). */
export interface GateSource {
  ip: string;
  asn: string;
  provider: string;
  type: string;
  country: string;
  school: boolean;
  hosting: boolean;
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  ua: string;
  uas: number;
  starts: number;
  checks: number;
  failed: number;
  automated: number;
  bot: string[];
  blocked: number;
  fingerprints: number;
  last: number;
}

export interface CheckRequestHeaders {
  referer?: string;
  path?: string;
  acceptLanguage?: string;
  accept?: string;
  secChUa?: string;
  secChUaPlatform?: string;
  secChUaMobile?: string;
  secFetchSite?: string;
  secFetchMode?: string;
  secFetchDest?: string;
}

// The part of the package this server calls. Written out here rather than
// imported from it, so the type check does not need the clone to be there.
interface Ahki {
  captcha: boolean;
  start(input: {
    purpose: CheckPurpose;
    userId: string | null;
    bind: string;
    level: number;
    captcha: boolean;
    userAgent: string;
    v?: number;
    ip?: string;
    net?: object | null;
    site?: string;
    headers?: CheckRequestHeaders;
    env?: unknown;
  }): object;
  finish(input: {
    token: unknown;
    results: unknown;
    userId: string | null;
    ip: string;
    userAgent: string;
    headers?: CheckRequestHeaders;
    net?: object | null;
    site?: string;
  }): Promise<
    { status: "success"; pass: string; profile: Profile; gate?: string } | { status: "fail"; reason: string; decoy?: boolean; gate?: string }
  >;
  gateAllowed(cookieHeader: unknown, userAgent?: string, ip?: string, referer?: string): boolean;
  gatePage(
    head: string,
    req?: CheckRequestHeaders & { ip?: string; userAgent?: string; cookie?: string; blocked?: boolean; net?: object | null; site?: string },
  ): string;
  gateResponse?(
    head: string,
    req?: CheckRequestHeaders & { ip?: string; userAgent?: string; cookie?: string; blocked?: boolean; net?: object | null; site?: string },
  ): { html: string; cookie?: string };
  gateDecoyCookie?(userAgent?: string, permanent?: boolean): string;
  isPermanentDecoyReferer?(referer?: string): boolean;
  isFilterVendorReferer?(referer?: string): boolean;
  isDecoyPinned?(input: { ip?: string; bind?: string; cookie?: unknown; referer?: string }): { pinned: boolean; permanent: boolean };
  pinDecoy?(input: { ip?: string; bind?: string; net?: unknown; reason?: string }): boolean;
  verifyPass(pass: unknown, want: { purpose: CheckPurpose; bind: string }): CheckPass | null;
  claim(pass: CheckPass, userId: string): void;
  sameProfile(profile: Profile, exceptUserId?: string): string[];
  lastCaptchaAt(userId: string): number | null;
  forUser(userId: string): StoredChecks;
  asset(name: string): { body: string; type: string } | null;
  list(part?: "deep", format?: "wire" | "wire-legacy"): { body: string | Buffer; version: string; type?: string };
  wire?: {
    contentType: string;
    decodeStartReq(raw: Uint8Array): { data: Record<string, unknown>; legacy: boolean } | Record<string, unknown> | null;
    encodeStartRes(
      res: { status: "challenge" | "blocked"; decoy?: boolean; token?: string; trace?: string; task?: Record<string, unknown> },
      legacy?: boolean,
    ): Uint8Array;
    decodeFinishReq(raw: Uint8Array): { data: Record<string, unknown>; legacy: boolean } | Record<string, unknown> | null;
    encodeFinishRes(res: { status: "success" | "fail"; pass?: string; decoy?: boolean }, legacy?: boolean): Uint8Array;
  };
  blocked(input: {
    bind: string;
    userId: string | null;
    ip: string;
    userAgent: string;
    net?: object | null;
    site?: string;
    headers?: CheckRequestHeaders;
    env?: unknown;
    purpose?: CheckPurpose;
  }): void;
  // Newer than the clone deployed first: optional, so a server on an older
  // copy runs as it did instead of throwing on every gate start.
  related?(of: { userId: string } | { bind: string }): CheckRelated;
  gateAllowedCrawler?(userAgent: string, ip: string): Promise<boolean>;
  gateHeld?(ip: string): boolean;
  gateSources?(hours?: number, limit?: number): Promise<GateSource[] | null>;
  close(): Promise<void>;
}

// Everything about the check fails open: a lookup, a store or a puzzle that
// breaks lets the person through. This is the one place those are written
// down, so they can be found afterwards:
//
//   grep -h "check-fail" logs/*.log
//
// At most a line a minute for each kind of failure, with how many it stands
// for, so an outage reads as a few lines and not a flood.
const failures = new Map<string, { n: number; loggedAt: number }>();
export function checkFailure(what: string, err?: unknown): void {
  // "3 checks not stored" and "40 checks not stored" are one kind.
  const kind = what.replace(/\d+/g, "N");
  const now = Date.now();
  const f = failures.get(kind) ?? { n: 0, loggedAt: 0 };
  f.n++;
  failures.set(kind, f);
  if (now - f.loggedAt < 60_000) return;
  const more = f.n > 1 ? ` (${f.n} since the last line)` : "";
  console.warn(`[check-fail] ${new Date(now).toISOString()} ${what}${more}: ${String(err ?? "").slice(0, 300)}`);
  f.loggedAt = now;
  f.n = 0;
}

const env = (name: string) => (process.env[name] ?? "").trim();

// Loaded with require, and never awaited at the top of this file: pm2 starts
// the server by require()-ing its entry, and a module that awaits at its top
// level cannot be required. The first version of this file did, and every
// process crash-looped on deploy (2026-11-26); check.test.ts loads this file
// the way pm2 does so that cannot come back.
const requireFrom = createRequire(import.meta.url);
let siteMetadata: (indexHtml: string) => string = () => "";

function load(): Ahki | null {
  const dir = env("AHKI_DIR") || path.join(process.cwd(), "vendor", "ahki");
  try {
    // A computed path: the bundler and the type checker must not follow it.
    const entry = path.join(dir, "server", "index.ts");
    const mod = requireFrom(entry) as { createAhki(config: object): Ahki; siteMetadata(indexHtml: string): string };
    siteMetadata = mod.siteMetadata;
    return mod.createAhki({
      secret: CHECK_SECRET,
      // Its own file: a morning of checks never waits on, or holds, the write
      // lock chat shares with everything else.
      dbPath: env("AHKI_DB") || (process.env.NODE_ENV === "test" ? ":memory:" : "./server/data/db/ahki.db"),
      geetest: env("GEETEST_ID")
        ? {
            id: env("GEETEST_ID"),
            validateUrl: env("GEETEST_VALIDATE_URL"),
            validateKey: env("GEETEST_VALIDATE_KEY"),
            apiServer: env("GEETEST_API_SERVER") || undefined,
            script: env("GEETEST_SCRIPT") || undefined,
            types: env("GEETEST_TYPES").split(",").map((t) => t.trim()).filter(Boolean),
          }
        : null,
      // The history of every check. Unset, only the latest row per browser
      // profile is kept, in the file above.
      clickhouse: env("CLICKHOUSE_URL")
        ? {
            url: env("CLICKHOUSE_URL"),
            user: env("CLICKHOUSE_USER") || undefined,
            password: env("CLICKHOUSE_PASSWORD") || undefined,
            database: env("CLICKHOUSE_DB") || "ahki",
          }
        : null,
      onFailure: checkFailure,
      // The gate in front of the sites (routes/check.ts, and Caddy asks it).
      // Its privacy and terms links open these once the visitor is through.
      gate: {
        hours: Number(env("AHKI_GATE_HOURS")) || 24,
        mount: "/api/t",
        legal: { privacy: "/legal?doc=privacy", terms: "/legal?doc=terms" },
      },
      // Production enforces a minimum elapsed time between start and finish to
      // block raw HTTP scripts; tests run start/finish synchronously.
      minGateMs: process.env.NODE_ENV === "test" ? 0 : undefined,
    });
  } catch (err) {
    checkFailure(`browser check is off, package not loaded from ${dir}`, err);
    return null;
  }
}

const ahki = load();
/** The package, or null when this server runs without it. */
export const checks = (): Ahki | null => ahki;

// Both sites use a sticky educational cover from the package's
// lists/gate-meta.json on the gate page so <title>, link previews and the
// decoy study page always match one topic; each site's own index metadata is
// revealed only once the visitor passes the gate.
const SITE_INDEX: Record<string, string | null> = { cherri: null, fern: null };
const heads = new Map<string, { mtimeMs: number; head: string }>();

/** The metadata of a site's own index.html, read again whenever a deploy
 * replaces the file. Empty when the build is not there. */
export function siteHead(site: string): string {
  const index = site in SITE_INDEX ? SITE_INDEX[site] : SITE_INDEX.cherri;
  if (!index) return "";
  const file = path.join(process.cwd(), index);
  try {
    const { mtimeMs } = statSync(file);
    const hit = heads.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.head;
    const head = siteMetadata(readFileSync(file, "utf8"));
    heads.set(file, { mtimeMs, head });
    return head;
  } catch {
    return "";
  }
}

// A build that knows the check sends `chk` on every sign-up and sign-in, empty
// until it has a pass, and is asked for one. A build from before sends
// nothing and is let through until CHECK_REQUIRED=1: the portable copies on
// the mirrors trail a deploy by hours, and nobody on them could sign up.
const REQUIRED = env("CHECK_REQUIRED") === "1";
export function wantsPass(body: unknown): boolean {
  return !!ahki && (REQUIRED || (!!body && typeof body === "object" && "chk" in body));
}

/** What a pass is tied to: this browser's device id, or its address when it
 * has none yet. */
export function checkBind(req: FastifyRequest, ctx: Pick<DeviceContext, "did">): string {
  return ctx.did ? `did:${ctx.did}` : `ip:${realClientIp(req)}`;
}

/** The pass in `raw`, if it was made for this purpose and this browser and,
 * where puzzles are on, a puzzle was solved for it. */
export function checkPass(req: FastifyRequest, raw: unknown, purpose: CheckPurpose, ctx: Pick<DeviceContext, "did">): CheckPass | null {
  const pass = ahki?.verifyPass(raw, { purpose, bind: checkBind(req, ctx) }) ?? null;
  return pass && (pass.c || !ahki?.captcha) ? pass : null;
}

/** How hard a puzzle a sign-up gets: 0 for most people, 1 for a browser that
 * hides or misreports itself, 2 for one under a device ban. Only what is
 * already known and cheap to read: the full assessment runs at the sign-up. */
export async function checkLevel(req: FastifyRequest, ctx: DeviceContext): Promise<number> {
  try {
    if (ctx.did && (await activeHardwareBanAny([`did:${ctx.did}`]))) return 2;
    const p = (await cachedIpVerdict(realClientIp(req)))?.privacy;
    // A banned hardware hash is level 1, not 2: a fleet shares one.
    if (ctx.hw && (await activeHardwareBanAny([`hw:${ctx.hw}`]))) return 1;
    if (!ctx.payload || !ctx.did || ctx.payload.x & TAMPER_MASK || p?.vpn || p?.proxy || p?.tor || p?.relay || p?.hosting) return 1;
  } catch {
    // A lookup that failed is not a reason for a harder puzzle.
  }
  return 0;
}

export const DAILY_CHECK_MS = 24 * 60 * 60_000;
export const DAILY_CHECK = { error: "Finish the browser check to keep going.", check: "daily" } as const;
// Only an account that has solved one is remembered, until that puzzle is a
// day old: the solve may have been answered by another process, so "not yet"
// is read from the store each time, and that stops the moment they solve it.
const solvedUntil = new Map<string, number>();

/** Whether a feature behind the daily puzzle (the assistant, AI playlists)
 * has to send this account to solve one first: puzzles are on, the build can
 * show one (wantsPass), and its last solve is more than a day old. Any puzzle
 * counts, so someone who signed up an hour ago is not asked twice. */
export function dailyCheckDue(userId: string, body: unknown, now = Date.now()): boolean {
  if (!ahki?.captcha || !wantsPass(body)) return false;
  if ((solvedUntil.get(userId) ?? 0) > now) return false;
  try {
    const at = ahki.lastCaptchaAt(userId) ?? 0;
    if (now - at >= DAILY_CHECK_MS) return true;
    // ponytail: dropping the lot at 50k costs one indexed read per account.
    if (solvedUntil.size > 50_000) solvedUntil.clear();
    solvedUntil.set(userId, at + DAILY_CHECK_MS);
  } catch (err) {
    // The store being unreadable must not take the feature down with it.
    checkFailure("daily puzzle lookup failed, feature left open", err);
  }
  return false;
}

const NO_RELATED: CheckRelated = { profiles: [], devices: [], binds: [] };

/** What the stored checks tie to an account, or to one browser ("did:..."
 * bind), for the alt links (lib/userDevices.ts). Nothing when the check is
 * off, the copy is older, or its store cannot be read. */
export function checkRelated(of: { userId: string } | { bind: string }): CheckRelated {
  try {
    return ahki?.related?.(of) ?? NO_RELATED;
  } catch (err) {
    checkFailure("related checks not read, no links from the check", err);
    return NO_RELATED;
  }
}

/** Accounts on the same browser profile that are banned right now. */
export async function bannedOnProfile(profile: Profile, exceptUserId = ""): Promise<string[]> {
  try {
    const ids = ahki?.sameProfile(profile, exceptUserId) ?? [];
    if (!ids.length) return [];
    const nowIso = new Date().toISOString();
    const [rows, deletedRows] = await Promise.all([
      db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, ids), gt(users.chatBannedUntil, nowIso))),
      db
        .select({ id: deletedAccounts.userId })
        .from(deletedAccounts)
        .where(and(inArray(deletedAccounts.userId, ids), gt(deletedAccounts.chatBannedUntil, nowIso))),
    ]);
    return [...new Set([...rows.map((r) => r.id), ...deletedRows.map((r) => r.id)])];
  } catch (err) {
    checkFailure("profile lookup failed, no link raised", err);
    return [];
  }
}
