import { sqlite } from "../data/db";

/**
 * Deletes refresh sessions past their expiry. Nothing ever removed them, so
 * the table held every session since launch (21k rows for a few thousand
 * users), each one a candidate on every token lookup. Once a day is plenty:
 * an expired row is refused by findRefreshSession either way.
 */
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export async function sweepExpiredSessions(now = new Date()): Promise<number> {
  // Raw statement: drizzle's bun-sqlite delete does not surface the change
  // count, and the count is the only thing worth logging here.
  const result = sqlite.run("DELETE FROM sessions WHERE expires_at < ?", [now.toISOString()]);
  return Number(result.changes ?? 0);
}

/** Expired or used verification links older than a week; the live ones are
 * still needed, and a week keeps recent ones around for support questions. */
export const EMAIL_VERIFY_KEEP_DAYS = 7;

export function pruneEmailVerifications(now = new Date()): number {
  const cutoff = new Date(now.getTime() - EMAIL_VERIFY_KEEP_DAYS * 86_400_000).toISOString();
  const result = sqlite.run(
    "DELETE FROM email_verifications WHERE created_at < ? AND (used_at IS NOT NULL OR expires_at < ?)",
    [cutoff, now.toISOString()],
  );
  return Number(result.changes ?? 0);
}

export function startSessionSweep(): void {
  const run = () =>
    sweepExpiredSessions()
      .then((n) => {
        if (n > 0) console.log(`[sessions] removed ${n} expired sessions`);
        pruneEmailVerifications();
      })
      .catch((err) => console.error("[sessions] sweep failed", err));
  run();
  const timer = setInterval(run, SWEEP_INTERVAL_MS);
  timer.unref?.();
}
