// Free-form moderation durations: "10m", "2h", "3d", "1w", or a bare number
// in the caller's default unit. Returns whole minutes, or null when the text
// is not a duration. Zero is allowed so "0" can mean "clear".
const UNIT_MINUTES: Record<string, number> = {
  m: 1,
  min: 1,
  mins: 1,
  minute: 1,
  minutes: 1,
  h: 60,
  hr: 60,
  hrs: 60,
  hour: 60,
  hours: 60,
  d: 60 * 24,
  day: 60 * 24,
  days: 60 * 24,
  w: 60 * 24 * 7,
  wk: 60 * 24 * 7,
  week: 60 * 24 * 7,
  weeks: 60 * 24 * 7,
};

export function parseDurationMinutes(
  input: string,
  defaultUnit: "m" | "h" | "d" = "m",
): number | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const unit = match[2] || defaultUnit;
  const perUnit = UNIT_MINUTES[unit];
  if (!perUnit) return null;
  return Math.round(amount * perUnit);
}

export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${trim(m / 60)}h`;
  return `${trim(m / (60 * 24))}d`;
}

function trim(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
}

// The server stores a permanent chat ban as 9999-12-31 (server/routes/
// moderation.ts); a live event may also send null for one. Anything past
// this is permanent.
const PERMANENT_BAN_THRESHOLD_MS = Date.UTC(9000, 0, 1);

/** True while `until` (an ISO timestamp) is in the future. */
export function isBanActive(until: string | null | undefined, now = Date.now()): boolean {
  if (!until) return false;
  const t = new Date(until).getTime();
  return Number.isFinite(t) && t > now;
}

/** True for a ban with no end: null, unparseable, or the 9999 sentinel. */
export function isPermanentBan(until: string | null): boolean {
  if (!until) return true;
  const t = new Date(until).getTime();
  return !Number.isFinite(t) || t > PERMANENT_BAN_THRESHOLD_MS;
}

/** "Banned permanently", "Banned · 6d left", or "Ban expired". */
export function describeBanUntil(until: string | null, now = Date.now()): string {
  if (isPermanentBan(until)) return "Banned permanently";
  const t = new Date(until!).getTime();
  if (t <= now) return "Ban expired";
  return `Banned · ${formatMinutes((t - now) / 60_000)} left`;
}

/** "Timed out · 3h left", or "Timeout expired" once it has run out. */
export function describeTimeoutUntil(until: string | null, now = Date.now()): string {
  const t = until ? new Date(until).getTime() : NaN;
  if (!Number.isFinite(t) || t <= now) return "Timeout expired";
  return `Timed out · ${formatMinutes((t - now) / 60_000)} left`;
}

const REL_SECS = [
  ["y", 31536000],
  ["mo", 2592000],
  ["d", 86400],
  ["h", 3600],
  ["m", 60],
] as const;

/** Compact age like `3h` or `2mo`, for list timestamps. */
export function relTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(1, Math.floor((Date.now() - t) / 1000));
  for (const [unit, s] of REL_SECS) if (diff >= s) return `${Math.floor(diff / s)}${unit}`;
  return `${diff}s`;
}

/** Track position or length as `m:ss`. Minutes are not capped at 59: an
 * album's total reads `72:05`. NaN (an unloaded stream) and negatives are 0:00. */
export function fmtTime(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${sec}`;
}
