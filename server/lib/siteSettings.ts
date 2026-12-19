import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { siteSettings } from "../data/schema";
import { FILTER_ACTIONS, type FilterAction } from "./wordFilter";

export const MAX_SIGNUP_PAUSE_MINUTES = 60 * 24;

// "log" records what the risk checks (lib/intelligence.ts) would do without
// doing it; "enforce" acts. Anything else reads as log, so a bad value can
// only ever make the checks gentler.
export const RISK_MODES = ["log", "enforce"] as const;
export type RiskMode = (typeof RISK_MODES)[number];

// Who may use direct messages. Anything but an exact "staff" or "everyone"
// reads as off, so a bad stored value can only ever close DMs.
export const DM_ACCESS_MODES = ["off", "staff", "everyone"] as const;
export type DmAccess = (typeof DM_ACCESS_MODES)[number];

export function parseDmAccess(raw: unknown): DmAccess {
  return raw === "staff" || raw === "everyone" ? raw : "off";
}

// Who may use Playables, read the same way: a bad stored value can only close it.
export const PLAY_ACCESS_MODES = ["off", "staff", "everyone"] as const;
export type PlayAccess = (typeof PLAY_ACCESS_MODES)[number];

export const SIGNUPS_PAUSED_MESSAGE =
  "Sign-ups are paused for a little while. Please try again later.";

export type Lockdown = {
  chatLocked: boolean;
  /** Voice channels only; chatLocked does not touch them. */
  voiceLocked: boolean;
  signupsPausedUntil: string | null;
  /** Off means the manager word list is kept but not enforced on send. */
  wordFilterEnabled: boolean;
  /** Default action for words that don't set their own. */
  wordFilterAction: FilterAction;
  /** Custom refusal text; null shows the built-in message. */
  wordFilterMessage: string | null;
  /** Off stops CherriBot's automatic spam timeouts and filter-spam bans. */
  automodEnabled: boolean;
  riskMode: RiskMode;
  dmAccess: DmAccess;
  playAccess: PlayAccess;
};

// Pure so the expiry rule is testable without a database.
export function signupsPaused(
  until: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!until) return false;
  const at = new Date(until).getTime();
  return Number.isFinite(at) && at > now;
}

// 0 means "resume now". Anything unusable is 0 too, so a bad value from the
// wire can only ever lift a pause, never start an unbounded one.
export function clampPauseMinutes(input: unknown): number {
  const n = Number(input);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), MAX_SIGNUP_PAUSE_MINUTES);
}

// Read on every send and every sign-up. One row, so the cache is a single
// value; setLockdown() below is the only writer and drops it.
const LOCKDOWN_TTL_MS = 30_000;
let lockdownCache: { at: number; value: Lockdown } | null = null;

export async function getLockdown(): Promise<Lockdown> {
  if (lockdownCache && Date.now() - lockdownCache.at < LOCKDOWN_TTL_MS)
    return lockdownCache.value;
  const value = await loadLockdown();
  lockdownCache = { at: Date.now(), value };
  return value;
}

export function invalidateLockdown(): void {
  lockdownCache = null;
}

async function loadLockdown(): Promise<Lockdown> {
  const [row] = await db
    .select({
      chatLocked: siteSettings.chatLocked,
      voiceLocked: siteSettings.voiceLocked,
      signupsPausedUntil: siteSettings.signupsPausedUntil,
      wordFilterEnabled: siteSettings.wordFilterEnabled,
      wordFilterAction: siteSettings.wordFilterAction,
      wordFilterMessage: siteSettings.wordFilterMessage,
      automodEnabled: siteSettings.automodEnabled,
      riskMode: siteSettings.riskMode,
      dmAccess: siteSettings.dmAccess,
      playAccess: siteSettings.playAccess,
    })
    .from(siteSettings)
    .where(eq(siteSettings.id, 1))
    .limit(1);
  return {
    chatLocked: !!row?.chatLocked,
    voiceLocked: !!row?.voiceLocked,
    signupsPausedUntil: signupsPaused(row?.signupsPausedUntil)
      ? (row?.signupsPausedUntil ?? null)
      : null,
    // No row yet means nobody has touched any setting: the filter is on.
    wordFilterEnabled: row ? !!row.wordFilterEnabled : true,
    wordFilterAction: (FILTER_ACTIONS as readonly string[]).includes(row?.wordFilterAction ?? "")
      ? (row!.wordFilterAction as FilterAction)
      : "block",
    wordFilterMessage: row?.wordFilterMessage?.trim() || null,
    automodEnabled: row ? !!row.automodEnabled : true,
    riskMode: row?.riskMode === "enforce" ? "enforce" : "log",
    dmAccess: parseDmAccess(row?.dmAccess),
    playAccess: parseDmAccess(row?.playAccess),
  };
}

export async function setLockdown(
  patch: Partial<Lockdown>,
  actorId: string,
): Promise<Lockdown> {
  const next = { ...(await getLockdown()), ...patch };
  const stamp = { updatedBy: actorId, updatedAt: new Date().toISOString() };
  await db
    .insert(siteSettings)
    .values({ id: 1, ...next, ...stamp })
    .onConflictDoUpdate({ target: siteSettings.id, set: { ...next, ...stamp } });
  invalidateLockdown();
  return next;
}
