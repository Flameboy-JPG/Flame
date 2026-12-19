import { FastifyInstance, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { AccessToken, WebhookReceiver, type WebhookEvent } from "livekit-server-sdk";
import { db } from "../data/db";
import { channels, users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import {
  PERMISSIONS,
  getEffectivePermissions,
} from "../lib/permissions";
import { requireActor } from "../lib/requireActor";
import { checkChatAccess } from "../lib/chatAccess";
import { formatDuration } from "../lib/modNotices";
import { writeAuditEvent } from "../lib/auditLog";
import { canModerateUser } from "../lib/moderationHierarchy";
import { DISCLOSE_ALL, MAX_MOD_REASON_LENGTH, notifyUser } from "../lib/modActions";
import { postModNotice } from "../lib/modNotices";
import { recordInfraction } from "../lib/infractions";
import { invalidateUser } from "../lib/userCache";
import {
  MAX_VC_MUTE_MINUTES,
  chatMinutesFor,
  expireVoiceMutes,
  isVcMuteReason,
  setVoicePublish,
  vcMuteReason,
  voiceMuteActive,
} from "../lib/voiceMute";
import { applyInfractionBarrier } from "./moderation";
import { VOICE_LOCKED_ERROR, mayUseLockedVoice, voiceChannelRefusal } from "../lib/voiceLock";
import { getLockdown } from "../lib/siteSettings";
import {
  getVoiceParticipants,
  heartbeatVoicePresence,
  joinVoicePresence,
  leaveVoicePresence,
  setOpenVoiceRooms,
  setVoiceServerMuted,
} from "../lib/voicePresence";
import { canViewChannel, filterViewableChannels } from "./chat";
import {
  findTargetRooms,
  getRoomService,
  livekitRoomName,
  voiceChannelNames,
} from "../lib/livekit";

function getLiveKitBrowserUrl(req: FastifyRequest): string | null {
  if (process.env.LIVEKIT_PUBLIC_URL) return process.env.LIVEKIT_PUBLIC_URL;

  const host = req.headers.host;
  if (!host) return process.env.LIVEKIT_URL || null;

  const protoHeader = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  const wsProto = proto === "http" ? "ws" : "wss";
  return `${wsProto}://${host}/livekit`;
}

async function isVoiceMuted(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ voiceMuted: users.voiceMuted, voiceMutedUntil: users.voiceMutedUntil })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  // Checked against the clock, not just the flag: the sweep that clears an
  // expired mute runs every half minute, and a token minted in between must
  // not say muted.
  return !!row && voiceMuteActive(row);
}

// A timeout silences someone in chat; joining a call would just move the
// argument there. Null when they aren't timed out.
async function timeoutError(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ until: users.chatMutedUntil })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const left = row?.until ? new Date(row.until).getTime() - Date.now() : 0;
  if (left <= 0) return null;
  return `You're timed out and can't join voice for another ${formatDuration(left / 60_000)}.`;
}

// Would we still mint this participant's token? Not without an account, not
// from before tokens_valid_after (kick, password reset, deletion request), not
// while banned or timed out, not into a channel its lock or trusted-only
// switch keeps them out of. A token without iat predates the check and fails
// closed, as access tokens do.
async function voiceJoinRefused(
  userId: string,
  metadata: string,
  req: FastifyRequest,
  room: string,
): Promise<boolean> {
  const [row] = await db
    .select({ tokensValidAfter: users.tokensValidAfter })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return true;
  let iat = 0;
  try {
    iat = Number(JSON.parse(metadata).iat) || 0;
  } catch {
    // Unparseable metadata keeps iat at 0.
  }
  if (!(iat > row.tokensValidAfter)) return true;
  if ((await checkChatAccess(userId, req)) || (await timeoutError(userId))) return true;
  const [chan] = await db
    .select({ locked: channels.locked, trustedOnly: channels.trustedOnly })
    .from(channels)
    .where(eq(channels.name, room))
    .limit(1);
  return !!chan && !!(await voiceChannelRefusal(userId, chan));
}

async function resolveChannelRoom(
  room: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const [chan] = await db.select().from(channels).where(eq(channels.name, room)).limit(1);
  if (!chan || chan.kind !== "voice") return { ok: false, status: 404, error: "Voice channel not found" };
  const perms = await getEffectivePermissions({ id: userId });
  if (!(await canViewChannel(userId, perms, chan.name))) return { ok: false, status: 403, error: "Forbidden" };
  const refusal = await voiceChannelRefusal(userId, chan, perms);
  if (refusal) return { ok: false, status: 403, error: refusal };
  return { ok: true };
}

export async function voiceRoutes(fastify: FastifyInstance) {
  // Gives the microphone back when a timed VC mute runs out.
  const muteSweep = setInterval(() => {
    void expireVoiceMutes().catch((err) => console.error("[voice] mute sweep failed", err));
  }, 30_000);
  muteSweep.unref?.();
  fastify.addHook("onClose", async () => clearInterval(muteSweep));

  // What a member with no roles or permissions may view is what everyone may
  // view; only those rooms' rosters ride the voice_rooms_changed push.
  setOpenVoiceRooms(async (names) => {
    const voice = new Set(await voiceChannelNames());
    return filterViewableChannels("", 0, names.filter((n) => voice.has(n)));
  });
  fastify.post("/api/voice/token", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const blocked = await checkChatAccess(user.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    const timedOut = await timeoutError(user.id);
    if (timedOut) return reply.status(403).send({ error: timedOut });
    if ((await getLockdown()).voiceLocked && !(await mayUseLockedVoice(user.id)))
      return reply.status(403).send({ error: VOICE_LOCKED_ERROR });

    const body = req.body as { kind?: string; room?: string };
    const room = String(body.room || "").trim();
    if (!room) return reply.status(400).send({ error: "room required" });

    const resolved = await resolveChannelRoom(room, user.id);
    if (!resolved.ok) return reply.status(resolved.status).send({ error: resolved.error });

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    const url = getLiveKitBrowserUrl(req);
    if (!apiKey || !apiSecret || !url) return reply.status(503).send({ error: "Voice is not configured" });
    const voiceMuted = await isVoiceMuted(user.id);

    const at = new AccessToken(apiKey, apiSecret, {
      identity: user.id,
      name: user.display || user.username,
      // iat is what the webhook holds against tokens_valid_after, since a
      // LiveKit token can't be revoked. No canUpdateOwnMetadata grant, so the
      // participant can't rewrite it.
      metadata: JSON.stringify({ pfp: user.pfp || "", iat: Math.floor(Date.now() / 1000) }),
      // A fresh one is minted on every join and LiveKit refreshes it for
      // anyone still connected, so long calls survive; the SDK default of 6h
      // let a kicked user rejoin on the token they already had.
      ttl: "10m",
    });
    at.addGrant({
      roomJoin: true,
      room: livekitRoomName(room),
      // A server mute used to live only in LiveKit, so rejoining minted a
      // fresh token that could publish again: the mute "sometimes worked".
      canPublish: !voiceMuted,
      canSubscribe: true,
      canPublishData: true,
    });

    return reply.send({
      token: await at.toJwt(),
      url,
      // Screen sharing is free for everyone (previously Plus-only).
      canScreenShare: true,
    });
  });

  fastify.post("/api/voice/join", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const blocked = await checkChatAccess(user.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    const timedOut = await timeoutError(user.id);
    if (timedOut) return reply.status(403).send({ error: timedOut });
    if ((await getLockdown()).voiceLocked && !(await mayUseLockedVoice(user.id)))
      return reply.status(403).send({ error: VOICE_LOCKED_ERROR });
    const body = req.body as { kind?: string; room?: string };
    const room = String(body.room || "").trim();
    if (!room) return reply.status(400).send({ error: "room required" });

    const resolved = await resolveChannelRoom(room, user.id);
    if (!resolved.ok) return reply.status(resolved.status).send({ error: resolved.error });

    joinVoicePresence(room, {
      userId: user.id,
      username: user.display || user.username,
      pfp: user.pfp,
      serverMuted: await isVoiceMuted(user.id),
    });
    return reply.send({ ok: true });
  });

  fastify.post("/api/voice/heartbeat", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { room } = req.body as { room?: string };
    if (!room) return reply.status(400).send({ error: "room required" });
    const ok = heartbeatVoicePresence(room, user.id);
    return reply.send({ ok });
  });

  fastify.post("/api/voice/leave", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { room } = req.body as { room?: string };
    if (!room) return reply.status(400).send({ error: "room required" });
    leaveVoicePresence(room, user.id);
    return reply.send({ ok: true });
  });

  fastify.get(
    "/api/voice/rooms",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const perms = await getEffectivePermissions(user);
    const voiceChannels = (await voiceChannelNames()).map((name) => ({ name }));
    const viewable = await filterViewableChannels(
      user.id,
      perms,
      voiceChannels.map((c) => c.name),
    );
    const rooms = voiceChannels
      .filter((c) => viewable.has(c.name))
      .map((c) => ({ name: c.name, participants: getVoiceParticipants(c.name) }));
    return reply.send({ rooms });
  },
  );

  // --- Voice moderation (disconnect / server-mute) -------------------------
  // Both take MUTE_MEMBERS, so trial mods can handle a call. The mod passes a
  // userId and findTargetRooms asks LiveKit which rooms they are in.

  fastify.post("/api/voice/mod/disconnect", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MUTE_MEMBERS });
    if (!me) return;

    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const targetAccess = await canModerateUser(me, userId);
    if (!targetAccess.allowed)
      return reply.status(targetAccess.status).send({ error: targetAccess.error });

    const svc = getRoomService();
    if (!svc) return reply.status(503).send({ error: "Voice is not configured" });
    const rooms = await findTargetRooms(svc, userId);
    if (rooms.length === 0) return reply.status(404).send({ error: "Not in any voice room" });
    try {
      for (const r of rooms) await svc.removeParticipant(livekitRoomName(r), userId);
    } catch (e) {
      req.log.warn({ err: e }, "livekit removeParticipant failed");
      return reply.status(502).send({ error: "LiveKit rejected the request" });
    }
    const room = rooms[0];
    for (const r of rooms) leaveVoicePresence(r, userId);
    const [target] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    await writeAuditEvent({
      type: "voice.disconnected",
      actor: { id: me.id, username: me.username },
      target: { id: userId, username: target?.username },
      at: new Date().toISOString(),
      room,
    });
    return reply.send({ ok: true });
  });

  // A VC mute takes the microphone and the chat together, for a set time or for
  // good, and is an infraction like any other timeout (its reason reads
  // "VC mute: …"). Lifting it lifts both halves. The body is
  // { userId, muted?, minutes?, reason?, room? }: `minutes` blank or 0 is
  // permanent, `muted: false` lifts.
  fastify.post("/api/voice/mod/mute", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MUTE_MEMBERS });
    if (!me) return;

    const { userId, muted, minutes, reason, room } =
      (req.body as {
        userId?: string;
        muted?: boolean;
        minutes?: number;
        reason?: string;
        room?: string;
      }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const wantMuted = muted !== false;
    const targetAccess = await canModerateUser(me, userId);
    if (!targetAccess.allowed)
      return reply.status(targetAccess.status).send({ error: targetAccess.error });

    const svc = getRoomService();
    if (!svc) return reply.status(503).send({ error: "Voice is not configured" });

    const cleanReason = String(reason ?? "").trim().slice(0, MAX_MOD_REASON_LENGTH);
    if (wantMuted && !cleanReason)
      return reply.status(400).send({ error: "A reason is required" });
    const mins = Math.min(Math.max(Number(minutes) || 0, 0), MAX_VC_MUTE_MINUTES);
    const vcUntil = wantMuted && mins > 0 ? new Date(Date.now() + mins * 60_000).toISOString() : null;

    const [before] = await db
      .select({
        voiceMuted: users.voiceMuted,
        voiceMutedUntil: users.voiceMutedUntil,
        chatUntil: users.chatMutedUntil,
        muteReason: users.muteReason,
        username: users.username,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!before) return reply.status(404).send({ error: "User not found" });
    const wasVcMuted = voiceMuteActive(before);
    const chatLive =
      !!before.chatUntil && new Date(before.chatUntil).getTime() > Date.now();

    // Stored first: it holds even if they aren't in a call right now, and
    // it's what the next voice token is minted from.
    if (wantMuted) {
      const chatMins = chatMinutesFor(mins > 0 ? mins : null);
      const chatUntil = new Date(Date.now() + chatMins * 60_000).toISOString();
      // The chat half only ever lengthens: a moderator's longer timeout, and
      // the reason they gave for it, both stand.
      const setChat = !chatLive || (before.chatUntil ?? "") < chatUntil;
      await db
        .update(users)
        .set({
          voiceMuted: true,
          voiceMutedUntil: vcUntil,
          ...(setChat
            ? { chatMutedUntil: chatUntil, muteReason: vcMuteReason(cleanReason), mutedBy: me.id }
            : {}),
        })
        .where(eq(users.id, userId));
      invalidateUser(userId);
      // One infraction per mute: tightening a mute already in force is a
      // correction, as with chat timeouts.
      if (!wasVcMuted) {
        await recordInfraction({
          userId,
          kind: "mute",
          reason: vcMuteReason(cleanReason),
          issuedBy: me.username,
        });
        await applyInfractionBarrier(me, userId);
      }
      notifyUser(userId, {
        type: "muted",
        until: setChat ? chatUntil : before.chatUntil,
        reason: setChat ? vcMuteReason(cleanReason) : before.muteReason,
      });
      if (before.username && DISCLOSE_ALL.announce)
        await postModNotice("muted", before.username, {
          minutes: mins > 0 ? mins : chatMins,
          reason: vcMuteReason(cleanReason),
          room,
        });
    } else {
      await db
        .update(users)
        .set({
          voiceMuted: false,
          voiceMutedUntil: null,
          // The chat half of a VC mute comes off with it; any other timeout
          // is the staff's own and stays.
          ...(chatLive && isVcMuteReason(before.muteReason)
            ? { chatMutedUntil: null, muteReason: null, mutedBy: null }
            : {}),
        })
        .where(eq(users.id, userId));
      invalidateUser(userId);
      if (chatLive && isVcMuteReason(before.muteReason))
        notifyUser(userId, { type: "unmuted" });
    }

    const inVoice = await setVoicePublish(userId, !wantMuted);
    const [target] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    await writeAuditEvent({
      type: wantMuted ? "voice.muted" : "voice.unmuted",
      actor: { id: me.id, username: me.username },
      target: { id: userId, username: target?.username },
      at: new Date().toISOString(),
      duration: wantMuted ? (mins > 0 ? formatDuration(mins) : "permanent") : undefined,
      reason: wantMuted ? cleanReason : undefined,
    });
    return reply.send({ ok: true, muted: wantMuted, inVoice, until: vcUntil });
  });

  // LiveKit reports every join here, and joins we'd no longer mint a token
  // for are thrown out: a token handed out before a kick, ban or deletion
  // otherwise keeps working until it expires.
  await fastify.register(async (scope) => {
    // The signature covers a hash of the exact body, so keep it raw.
    scope.addContentTypeParser(
      "application/webhook+json",
      { parseAs: "string" },
      (_req, body, done) => done(null, body),
    );
    scope.post("/api/voice/webhook", { config: { rateLimit: false } }, async (req, reply) => {
      const apiKey = process.env.LIVEKIT_API_KEY;
      const apiSecret = process.env.LIVEKIT_API_SECRET;
      if (!apiKey || !apiSecret) return reply.status(503).send({ error: "Voice is not configured" });
      let event: WebhookEvent;
      try {
        event = await new WebhookReceiver(apiKey, apiSecret).receive(
          typeof req.body === "string" ? req.body : "",
          req.headers.authorization,
        );
      } catch {
        return reply.status(401).send({ error: "Invalid webhook signature" });
      }
      const room = event.room?.name ?? "";
      const participant = event.participant;
      const prefix = livekitRoomName("");
      // The instance is shared with cherri-v2, whose rooms aren't ours to police.
      if (
        event.event !== "participant_joined" ||
        !participant?.identity ||
        !room.startsWith(prefix) ||
        !(await voiceJoinRefused(
          participant.identity,
          participant.metadata,
          req,
          room.slice(prefix.length),
        ))
      )
        return reply.send({ ok: true, removed: false });
      try {
        await getRoomService()?.removeParticipant(room, participant.identity);
      } catch (e) {
        // Already gone is fine; anything else is logged and the join stands.
        req.log.warn({ err: e }, "livekit removeParticipant failed");
      }
      leaveVoicePresence(room.slice(prefix.length), participant.identity);
      return reply.send({ ok: true, removed: true });
    });
  });
}
