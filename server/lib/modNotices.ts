import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "../data/db";
import { channelPostRoles, channelViewRoles, channels } from "../data/schema";
import { postAsCherribot } from "./cherribot";

// Public notices posted into chat when someone is timed out, warned, banned,
// kicked, excused or let back in. They name the member and the outcome only:
// who did it is for the audit feed, so a moderator does not end up as the
// target of the next argument. `by` is only ever CherriBot, which names
// itself so an automatic action isn't read as a staff member's call.

export type ModNoticeKind =
  | "muted"
  | "unmuted"
  | "warned"
  | "banned"
  | "unbanned"
  | "kicked"
  | "excused";

export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (m < 60) return unit(m, "minute");
  if (m < 60 * 24) {
    const h = m / 60;
    return unit(Number.isInteger(h) ? h : Math.round(h * 10) / 10, "hour");
  }
  const d = m / (60 * 24);
  return unit(Number.isInteger(d) ? d : Math.round(d * 10) / 10, "day");
}

export function modNoticeText(
  kind: ModNoticeKind,
  username: string,
  opts: { minutes?: number; days?: number; reason?: string | null; by?: string } = {},
): string {
  const who = `@${username}`;
  const reason = opts.reason?.trim() ? ` Reason: ${opts.reason.trim()}` : "";
  const by = opts.by ? ` by ${opts.by}` : "";
  switch (kind) {
    case "muted":
      return `🔇 ${who} was timed out for ${formatDuration(opts.minutes ?? 0)}${by}.${reason}`;
    case "unmuted":
      return `🔊 ${who}'s timeout was lifted.`;
    case "warned":
      return `⚠️ ${who} was warned${by}.${reason}`;
    case "banned":
      return opts.days && opts.days > 0
        ? `🔨 ${who} was banned for ${formatDuration(opts.days * 60 * 24)}${by}.${reason}`
        : `🔨 ${who} was permanently banned${by}.${reason}`;
    case "unbanned":
      return `🕊️ ${who} was unbanned.`;
    case "kicked":
      return `👢 ${who} was kicked.${reason}`;
    case "excused":
      return `✅ ${who} had an infraction excused.`;
  }
}

/** "10 seconds", "0.5 seconds", "2 minutes", "1.5 hours". */
export function formatSeconds(seconds: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const s = Math.max(0, seconds);
  if (s < 60) return unit(Math.round(s * 100) / 100, "second");
  if (s < 3600) return unit(Math.round((s / 60) * 10) / 10, "minute");
  return unit(Math.round((s / 3600) * 10) / 10, "hour");
}

/** CherriBot's line when a channel's slowmode changes; `seconds` 0 is off. */
export function slowmodeNoticeText(seconds: number): string {
  return seconds > 0
    ? `🐢 Slowmode is on: one message every ${formatSeconds(seconds)}.`
    : "🐇 Slowmode is off.";
}

// Posts in the channel itself, whatever its lock or post roles: unlike a
// member notice this is about that channel, so it belongs there. Never fails
// the change that triggered it.
export async function postSlowmodeNotice(channel: string, seconds: number): Promise<void> {
  try {
    await postAsCherribot(channel, slowmodeNoticeText(seconds));
  } catch (err) {
    console.error("[mod] slowmode notice post failed", err);
  }
}

type NoticeCandidate = { name: string; locked: boolean; restricted: boolean };

// A notice only goes where members can talk back. Locked channels and ones
// with post roles (announcements, rules, the log channels) are read-only for
// most people, view roles hide a channel from them altogether (the staff
// channels are public but view-gated), and the bot's access bypass would
// otherwise put mod notices there whenever a moderator happened to be
// looking at one.
export function pickNoticeRoom(
  requested: string | null | undefined,
  candidates: NoticeCandidate[],
): string | null {
  const open = candidates.filter((c) => !c.locked && !c.restricted);
  const wanted = String(requested ?? "").trim();
  // #general before the first channel: staff reorder channels, and once
  // #suggest-games sat above it every ban made from the mod panel went there.
  return (
    open.find((c) => c.name === wanted)?.name ??
    open.find((c) => c.name === "general")?.name ??
    open[0]?.name ??
    null
  );
}

// The channel the moderator was looking at if it is an open public text
// channel; otherwise #general, where everyone lands. Null when
// there is nowhere open to post, e.g. a fresh install.
export async function resolveNoticeRoom(requested?: string | null): Promise<string | null> {
  const rows = await db
    .select({
      name: channels.name,
      locked: channels.locked,
      restricted: sql<number>`exists (select 1 from ${channelPostRoles} where ${channelPostRoles.channelName} = ${channels.name})
        or exists (select 1 from ${channelViewRoles} where ${channelViewRoles.channelName} = ${channels.name})
        or ${channels.viewTag} is not null`,
    })
    .from(channels)
    .where(and(eq(channels.kind, "text"), eq(channels.private, false)))
    .orderBy(asc(channels.position), asc(channels.createdAt));
  return pickNoticeRoom(
    requested,
    rows.map((r) => ({ name: r.name, locked: r.locked, restricted: !!r.restricted })),
  );
}

// Never lets a failed post fail the moderation action itself: the ban or
// timeout is already applied by the time this runs.
export async function postModNotice(
  kind: ModNoticeKind,
  username: string,
  opts: {
    minutes?: number;
    days?: number;
    reason?: string | null;
    room?: string | null;
    by?: string;
  } = {},
): Promise<void> {
  try {
    const room = await resolveNoticeRoom(opts.room);
    if (!room) return;
    await postAsCherribot(room, modNoticeText(kind, username, opts));
  } catch (err) {
    console.error("[mod] notice post failed", err);
  }
}
