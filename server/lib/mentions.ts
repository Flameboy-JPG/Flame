import { inArray } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { staffUserIds } from "./moderationHierarchy";
import { isMatchRoom } from "./play/thread";
import { pushMentionToUser } from "./pushNotify";
import { broadcast, broadcastMany, isUserOnline, onlineUserIds } from "./realtime";


// The everyone/here branch needs the trailing lookahead: as a plain
// alternation, `everyone` matched first and won inside longer words, so
// "@everyonelse" (or a username like @heretic) parsed as a real @everyone and
// pinged the whole server. Usernames fall through to the second group, which
// is why the token below is `m[1] ?? m[2]`.
const MENTION_RE = /@(?:(everyone|here|staff)(?![A-Za-z0-9_])|([A-Za-z0-9_]+))/g;

/** Does this text contain an @everyone/@here at all? Exported so the send path
 * stamps messages.mentions_everyone using the same tokens that decide who
 * actually gets notified below — the flag drives the chip in the client, and
 * the two must never disagree about what counts as a mention. */
export function hasEveryoneToken(content: string): boolean {
  MENTION_RE.lastIndex = 0;
  for (const m of content.matchAll(MENTION_RE))
    if (m[1] === "everyone" || m[1] === "here") return true;
  return false;
}

/** Same contract for @staff and messages.mentions_staff. */
export function hasStaffToken(content: string): boolean {
  MENTION_RE.lastIndex = 0;
  for (const m of content.matchAll(MENTION_RE)) if (m[1] === "staff") return true;
  return false;
}

/**
 * `text` with each ping of an existing account read as "@user", for the
 * checks that punish the sender for what a message says: someone else's
 * username is not the sender's words, and a new account pinging an admin
 * named after a word the model dislikes was timed out for it. A ping glued
 * to the letters before it is left alone, or an account named "ick" would
 * hide the rest of "d@ick".
 */
export async function withoutMentionedNames(text: string): Promise<string> {
  const names = [...new Set([...text.matchAll(MENTION_RE)].flatMap((m) => m[2] ?? []))];
  if (names.length === 0) return text;
  const rows = await db
    .select({ username: users.username })
    .from(users)
    .where(inArray(users.username, names));
  // Lowercased on both sides: the column compares without case, a Set does not.
  const real = new Set(rows.map((r) => r.username.toLowerCase()));
  return text.replace(MENTION_RE, (whole, _token, name: string | undefined, at: number) =>
    name && real.has(name.toLowerCase()) && !/[\p{L}\p{N}]/u.test(text[at - 1] ?? "") ? "@user" : whole,
  );
}

const PREVIEW_LENGTH = 120;

export function mentionPreview(content: string): string {
  const flat = content.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat;
}

export async function notifyMentions(opts: {
  content: string;
  room: string;
  senderId: string;
  senderName: string;
  canMentionEveryone: boolean;
  canPingStaff?: boolean;
  audience?: string[];
}) {
  // A ping from a match thread would leave an unread nothing can clear and a push link
  // to a room with no page. Threads are for the people already looking at the match.
  if (isMatchRoom(opts.room)) return;
  const tokens = [...opts.content.matchAll(MENTION_RE)].map(
    (m) => m[1] ?? m[2],
  );
  if (tokens.length === 0) return;

  const wantsEveryone =
    tokens.includes("everyone") || tokens.includes("here");
  const wantsStaff = tokens.includes("staff");
  const pinged = new Set<string>();
  const audience = opts.audience ? new Set(opts.audience) : null;
  const base = {
    type: "mention" as const,
    room: opts.room,
    from: opts.senderName,
    preview: mentionPreview(opts.content),
  };

  if (wantsEveryone && opts.canMentionEveryone) {
    // A websocket broadcast cannot reach an offline account, so querying every
    // user and probing thousands of empty subscriber keys only delays the send.
    const targets = opts.audience ?? onlineUserIds();
    for (const uid of targets) {
      if (uid === opts.senderId) continue;
      pinged.add(uid);
    }
    broadcastMany(
      [...pinged].map((uid) => `user:${uid}`),
      { ...base, everyone: true },
    );
  }

  // @staff reaches every staff member, online or not: the point is paging
  // people for an announcement or a raid, and the ones who are not looking
  // are exactly the ones who need the push.
  if (wantsStaff && opts.canPingStaff) {
    const staff = (await staffUserIds()).filter(
      (uid) => uid !== opts.senderId && !pinged.has(uid) && (!audience || audience.has(uid)),
    );
    const live = staff.filter((uid) => isUserOnline(uid));
    for (const uid of staff) pinged.add(uid);
    broadcastMany(
      live.map((uid) => `user:${uid}`),
      { ...base, staff: true },
    );
    for (const uid of staff) {
      if (live.includes(uid)) continue;
      void pushMentionToUser(uid, { ...base, staff: true }).catch(() => {});
    }
  }

  const names = [
    ...new Set(tokens.filter((t) => t !== "everyone" && t !== "here" && t !== "staff")),
  ];
  if (names.length === 0) return;

  const rows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.username, names));
  for (const u of rows) {
    if (u.id === opts.senderId || pinged.has(u.id)) continue;
    if (audience && !audience.has(u.id)) continue;
    if (isUserOnline(u.id)) broadcast(`user:${u.id}`, base);
    else void pushMentionToUser(u.id, base).catch(() => {});
  }
}
