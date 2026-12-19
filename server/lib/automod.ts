// CherriBot's spam sense. Pure bookkeeping over in-memory windows: the chat
// routes report what happened and act on the verdict. A restart forgets every
// window, which only ever lets someone off, never punishes twice.

// Tuning knobs. Staff are exempt before any of this runs.
export const SPAM_BURST_COUNT = 6;
export const SPAM_BURST_WINDOW_MS = 8_000;
export const SPAM_REPEAT_COUNT = 4;
export const SPAM_REPEAT_WINDOW_MS = 30_000;
export const FILTER_SPAM_COUNT = 5;
export const FILTER_SPAM_WINDOW_MS = 60_000;
// Single letters and short words ("a", "b", "lol", "yo") repeated as different
// messages: neither the burst nor the repeat rule sees them, because each one
// is unique and they arrive slower than a burst.
export const SHORT_SPAM_MAX_LENGTH = 4;
export const SHORT_SPAM_COUNT = 6;
export const SHORT_SPAM_WINDOW_MS = 20_000;
// Links the link rule refused: a warning on the third, then a timeout.
export const LINK_STRIKE_WARN_AT = 3;
export const LINK_STRIKE_WINDOW_MS = 24 * 60 * 60_000;
export const LINK_TIMEOUT_MINUTES = 180;
export const AUTOMOD_TIMEOUT_MINUTES = 10;
export const AUTOMOD_WARN_WINDOW_MS = 60 * 60_000;

export type SpamKind = "burst" | "repeat" | "short";

const sent = new Map<string, { at: number; text: string }[]>();
const filterHits = new Map<string, number[]>();
const warned = new Map<string, number>();
const shortSent = new Map<string, { at: number; id: number }[]>();
const blockedLinks = new Map<string, number[]>();

// Case and spacing are the cheapest way to dodge an exact-repeat check.
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** Records a message that was just posted. Returns why it tips the sender
 * into spam, or null. A verdict clears their window, so the requests racing
 * in behind it can't fire a second timeout. */
export function noteMessage(userId: string, content: string, now = Date.now()): SpamKind | null {
  const keep = Math.max(SPAM_BURST_WINDOW_MS, SPAM_REPEAT_WINDOW_MS);
  const text = normalize(content);
  const list = (sent.get(userId) ?? []).filter((s) => now - s.at < keep);
  list.push({ at: now, text });
  const burst = list.filter((s) => now - s.at < SPAM_BURST_WINDOW_MS).length >= SPAM_BURST_COUNT;
  const repeat =
    !!text &&
    list.filter((s) => s.text === text && now - s.at < SPAM_REPEAT_WINDOW_MS).length >=
      SPAM_REPEAT_COUNT;
  if (burst || repeat) {
    sent.delete(userId);
    return burst ? "burst" : "repeat";
  }
  sent.set(userId, list);
  return null;
}

/**
 * Records a short message that was just posted (`id` is its row). Returns the
 * ids of the short messages in the window once there are enough of them, so
 * the caller can clear them away; null otherwise. Anything longer than
 * SHORT_SPAM_MAX_LENGTH is ignored here: it is not what this rule is for.
 */
export function noteShortMessage(
  userId: string,
  content: string,
  id: number,
  now = Date.now(),
): number[] | null {
  const text = normalize(content);
  if (!text || text.length > SHORT_SPAM_MAX_LENGTH) return null;
  const list = (shortSent.get(userId) ?? []).filter((s) => now - s.at < SHORT_SPAM_WINDOW_MS);
  list.push({ at: now, id });
  if (list.length >= SHORT_SPAM_COUNT) {
    shortSent.delete(userId);
    return list.map((s) => s.id);
  }
  shortSent.set(userId, list);
  return null;
}

/** Records a link the link rule refused. "warn" on the third within a day,
 * "mute" on every one after that, null before. */
export function noteBlockedLink(userId: string, now = Date.now()): "warn" | "mute" | null {
  const list = (blockedLinks.get(userId) ?? []).filter((at) => now - at < LINK_STRIKE_WINDOW_MS);
  list.push(now);
  blockedLinks.set(userId, list);
  if (list.length === LINK_STRIKE_WARN_AT) return "warn";
  return list.length > LINK_STRIKE_WARN_AT ? "mute" : null;
}

/** Records a word-filter hit. True once they have spammed filtered words,
 * which clears their window for the same reason as above. */
export function noteFilterHit(userId: string, now = Date.now()): boolean {
  const list = (filterHits.get(userId) ?? []).filter((at) => now - at < FILTER_SPAM_WINDOW_MS);
  list.push(now);
  if (list.length >= FILTER_SPAM_COUNT) {
    filterHits.delete(userId);
    return true;
  }
  filterHits.set(userId, list);
  return false;
}

/** What a spam verdict earns: a private warning the first time, a timeout
 * if they were already warned within the window. Every strike restarts the
 * window, so someone who keeps at it stays on notice. */
export function spamStrike(userId: string, now = Date.now()): "warn" | "timeout" {
  const last = warned.get(userId);
  warned.set(userId, now);
  return last !== undefined && now - last < AUTOMOD_WARN_WINDOW_MS ? "timeout" : "warn";
}

// No "CherriBot:" prefix: the notice already says "by CherriBot", and the
// setter (users.muted_by, warnings.issued_by, the audit actor) records it.
export function spamReason(kind: SpamKind): string {
  if (kind === "burst") return `Spam (${SPAM_BURST_COUNT} messages in ${SPAM_BURST_WINDOW_MS / 1000}s)`;
  if (kind === "short")
    return `Spam (${SHORT_SPAM_COUNT} very short messages in ${SHORT_SPAM_WINDOW_MS / 1000}s)`;
  return `Spam (same message ${SPAM_REPEAT_COUNT} times in ${SPAM_REPEAT_WINDOW_MS / 1000}s)`;
}

export const LINK_WARN_REASON = `Posting blocked links (${LINK_STRIKE_WARN_AT} attempts)`;
export const LINK_MUTE_REASON = "Repeatedly posting blocked links";

export const FILTER_SPAM_REASON = "Spamming filtered words";

/* ------------------------------------------------------------ chat walls -- */

// A wall is a message built to fill the screen. The client draws a message at
// its full height (and a code block too, so a fence is no way around this),
// which makes each of these thousands of pixels tall inside 2000 characters.
/** At least this many lines, with fewer than WALL_MAX_VISIBLE_PER_LINE visible
 * characters per line on average: blank lines, one letter or emoji a line.
 * Lyrics, lists, code and ASCII art run far denser than that. */
export const WALL_MIN_LINES = 40;
export const WALL_MAX_VISIBLE_PER_LINE = 3;
/** Combining marks stacked on one letter. Vietnamese, Thai, Arabic, Hebrew and
 * Devanagari stay under five; zalgo generators stack dozens. */
export const WALL_MAX_STACKED_MARKS = 8;
/** One unit of up to WALL_REPEAT_MAX_UNIT characters ("a", "😂", "ha")
 * repeated with no space into a run this long. 500 wraps to a screenful on a
 * phone; a long "aaaa" or "hahaha" in honest text is a fraction of it. */
export const WALL_REPEAT_MIN_RUN = 500;
export const WALL_REPEAT_MAX_UNIT = 4;

export type WallKind = "lines" | "zalgo" | "repeat";

// Glyphs that draw nothing, used to make a "blank" line that \s does not see.
const INVISIBLE = /[\s\u00ad\u115f\u1160\u180e\u200b-\u200f\u2060-\u2064\u2800\u3164\uffa0\ufeff]/gu;
const LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/;
const STACKED = new RegExp(`\\p{M}{${WALL_MAX_STACKED_MARKS},}`, "u");
const REPEATED = new RegExp(`(\\S{1,${WALL_REPEAT_MAX_UNIT}}?)\\1{20,}`, "gu");

/** Why `text` is a chat wall, or null. Pure and regex only; the caller has
 * already capped the length. */
export function isWall(text: string): WallKind | null {
  const lines = text.split(LINE_BREAK).length;
  if (lines >= WALL_MIN_LINES) {
    const visible = [...text.replace(INVISIBLE, "")].length;
    if (visible / lines < WALL_MAX_VISIBLE_PER_LINE) return "lines";
  }
  if (STACKED.test(text)) return "zalgo";
  for (const m of text.matchAll(REPEATED)) if ([...m[0]].length >= WALL_REPEAT_MIN_RUN) return "repeat";
  return null;
}

export function resetAutomod(): void {
  sent.clear();
  filterHits.clear();
  warned.clear();
  shortSent.clear();
  blockedLinks.clear();
}

// Someone who stops posting leaves a stale window behind; drop those.
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [id, list] of sent)
    if (!list.some((s) => now - s.at < SPAM_REPEAT_WINDOW_MS)) sent.delete(id);
  for (const [id, list] of filterHits)
    if (!list.some((at) => now - at < FILTER_SPAM_WINDOW_MS)) filterHits.delete(id);
  for (const [id, at] of warned) if (now - at >= AUTOMOD_WARN_WINDOW_MS) warned.delete(id);
  for (const [id, list] of shortSent)
    if (!list.some((s) => now - s.at < SHORT_SPAM_WINDOW_MS)) shortSent.delete(id);
  for (const [id, list] of blockedLinks)
    if (!list.some((at) => now - at < LINK_STRIKE_WINDOW_MS)) blockedLinks.delete(id);
}, 5 * 60_000);
sweep.unref?.();
