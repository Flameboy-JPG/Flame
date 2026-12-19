// When the shell's browser check runs, apart from the code that runs it: that
// code needs a document, and this is the part worth a test.

// Bumped when every browser should be checked again in view (a new kind of
// data to collect).
export const CHECK_VERSION = 1;
export const INTERVAL_MS = 24 * 60 * 60_000;
const VERSION = CHECK_VERSION;

/** What the shell's check does on this run: nothing, out of sight, or in
 * view. `last` is the stored stamp, "<version>:<account id>:<when>". */
export function checkPlan(
  last: string,
  who: string,
  now: number,
  opts: { portable: boolean; storage: boolean; fromTimer: boolean },
): "skip" | "quiet" | "shown" {
  // A CDN copy has no gate and checks accounts only. On a site the gate's
  // check is the light one, so every browser that got through, signed in or
  // not, also gets the deep one here (the whole extension list and the timing
  // probes) once a day; without storage that would be every load, so not then.
  if (!who && (opts.portable || !opts.storage)) return "skip";
  const [version, lastWho, lastAt] = last.split(":");
  const current = version === String(VERSION);
  const mine = current && lastWho === who;
  const fresh = current && now - (Number(lastAt) || 0) < INTERVAL_MS;
  if (mine && fresh) return "skip";
  // A site (not a CDN copy) is behind the gate, which checks every browser in
  // view before the app loads: what is left here is the deep report, out of
  // sight, which also ties the browser to the account. A CDN copy has no gate
  // and shows it once per account after an update; without storage every load
  // would be a first one, so those stay quiet.
  return !opts.portable || opts.fromTimer || !opts.storage || mine ? "quiet" : "shown";
}
