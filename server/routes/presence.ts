import { voiceMuteActive } from "../lib/voiceMute";
import { FastifyInstance } from "fastify";
import { desc, eq, getTableColumns } from "drizzle-orm";
import { db } from "../data/db";
import { banAppeals, users, warnings } from "../data/schema";
import { getUserFromAccessToken, getUserFromTokenString } from "../lib/auth";
import { randomUUID } from "crypto";
import {
  attachSocket,
  clearPresence,
  countOnline,
  idleUserIds,
  onlineUserIds,
  schedulePresenceBroadcast,
  setPresenceEnricher,
  setSocketIdle,
  stampSeen,
  subscribePresence,
  unsubscribePresence,
  touchPresence,
} from "../lib/realtime";
import {
  ACTIVITY_SCOPES,
  type ActivityScope,
  clearActivity,
  getActivitiesFor,
  getScope,
  publicActivities,
  sanitizeActivity,
  setActivity,
  setScope,
  withoutLinks,
} from "../lib/activityPresence";
import { checkChatAccess } from "../lib/chatAccess";
import { clearStatus, logStatus } from "../lib/userActivity";
import {
  AUTO_MUTE_AT,
  AUTOMOD_ISSUER,
  INFRACTION_DAYS,
  SLOWMODE_AT,
  barrierFor,
  infractionActive,
} from "../lib/infractions";
import { BRIEF_MAX_IDS, briefUsers, withMergedBadges, type BriefUser } from "../lib/userBrief";
import { onInvalidate } from "../lib/userCache";
import {
  RELAY_HEADER,
  RELAY_PATH,
  applyRelayedPresence,
  relayKeyOk,
  relayUser,
  relayVisitor,
} from "../lib/presenceRelay";

const VISITOR_COOKIE = "cherri_visitor";
const VISITOR_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The heartbeat on its own, because a ROLE=api worker serves it too: there
 * it only notes who it saw and chat hears about them from the relay. */
export async function heartbeatRoutes(fastify: FastifyInstance) {
  const relayed = process.env.ROLE === "api";
  // Signed cookies deduplicate anonymous tabs without accepting caller-chosen
  // ids. A body token supports clients that cannot persist cookies.
  fastify.post(
    "/api/presence/heartbeat",
    { config: { rateLimit: { max: 300, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      const suppliedToken = (req.body as { visitorToken?: unknown } | undefined)
        ?.visitorToken;
      const bodyToken =
        typeof suppliedToken === "string" && suppliedToken.length <= 256
          ? suppliedToken
          : null;
      const rawVisitor = req.cookies?.[VISITOR_COOKIE] ?? bodyToken;
      const unsigned = rawVisitor ? req.unsignCookie(rawVisitor) : null;
      const visitorId =
        unsigned?.valid && VISITOR_ID_RE.test(unsigned.value) ? unsigned.value : null;

      if (me) {
        if (relayed) relayUser(me.id, visitorId);
        else {
          if (visitorId) clearPresence(`anon:${visitorId}`);
          if (touchPresence(me.id)) schedulePresenceBroadcast();
        }
      } else {
        const id = visitorId ?? randomUUID();
        const visitorToken = visitorId && rawVisitor ? rawVisitor : reply.signCookie(id);
        if (!visitorId) {
          reply.setCookie(VISITOR_COOKIE, id, {
            path: "/",
            httpOnly: true,
            signed: true,
            secure:
              process.env.MODE === "PROD" || process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 60 * 60 * 24 * 365,
          });
        }
        if (relayed) relayVisitor(id);
        else touchPresence(`anon:${id}`);
        return reply.send({ ok: true, visitorToken });
      }
      return reply.send({ ok: true });
    },
  );
}

export async function presenceRoutes(fastify: FastifyInstance) {
  // Newcomers' rows ride the presence delta: one lookup per flush here instead
  // of every open chat tab asking /api/members/brief at the same moment.
  setPresenceEnricher((ids) => briefUsers(ids, ids.length));
  fastify.get(
    "/api/notify/stream",
    { websocket: true },
    async (socket, req) => {
      const token = (req.query as { token?: string } | undefined)?.token;
      const me = await getUserFromTokenString(token);
      if (!me) return socket.close(1008, "Unauthorized");
      attachSocket(socket, `user:${me.id}`, {
        onClose: () => {
          stampSeen(me.id);
          schedulePresenceBroadcast();
        },
      });
      schedulePresenceBroadcast();
      // Only the chat page renders the online list, so deltas are opt-in;
      // every other page just holds this socket for pings and wallet events.
      socket.on("message", (raw: Buffer | string) => {
        const msg = String(raw);
        if (msg === '{"sub":"presence"}') subscribePresence(socket);
        else if (msg === '{"unsub":"presence"}') unsubscribePresence(socket);
        else if (msg === '{"idle":true}' || msg === '{"idle":false}') {
          setSocketIdle(socket, msg === '{"idle":true}');
          schedulePresenceBroadcast();
        }
      });
    },
  );

  // Chat/social access snapshot for the current user. Used by the chatroom
  // ban screen to decide whether to render the app or a full-page appeal.
  fastify.get("/api/me/chat-status", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const blocked = await checkChatAccess(me.id, req);
    if (blocked) {
      return reply.send({
        banned: true,
        reason: blocked.reason,
        until: blocked.until ?? null,
        appealable: blocked.appealable,
      });
    }
    return reply.send({ banned: false });
  });

  // The caller's own record for the account standing page: what is limiting
  // them now and the infractions behind it. Who issued each one is left out,
  // the same way mod notices never name the moderator.
  fastify.get("/api/me/standing", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const [u] = await db
      .select({
        mutedUntil: users.chatMutedUntil,
        muteReason: users.muteReason,
        voiceMuted: users.voiceMuted,
        voiceMutedUntil: users.voiceMutedUntil,
        mediaRevoked: users.mediaRevoked,
      })
      .from(users)
      .where(eq(users.id, me.id))
      .limit(1);
    // At most one appeal per infraction (unique warning_id), so the join
    // never duplicates a row.
    const rows = await db
      .select({ ...getTableColumns(warnings), appeal: banAppeals.status })
      .from(warnings)
      .leftJoin(banAppeals, eq(banAppeals.warningId, warnings.id))
      .where(eq(warnings.userId, me.id))
      .orderBy(desc(warnings.createdAt));
    const activeCount = rows.filter((r) => infractionActive(r)).length;
    const blocked = await checkChatAccess(me.id, req);
    const timedOut = !!u?.mutedUntil && new Date(u.mutedUntil).getTime() > Date.now();
    return reply.send({
      infractions: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        reason: r.reason,
        createdAt: r.createdAt,
        active: infractionActive(r),
        excused: !!r.excusedAt,
        automatic: r.issuedBy === AUTOMOD_ISSUER,
        appeal: r.appeal,
      })),
      activeCount,
      windowDays: INFRACTION_DAYS,
      slowmodeAt: SLOWMODE_AT,
      autoMuteAt: AUTO_MUTE_AT,
      slowmodeSeconds: barrierFor(activeCount).slowmodeSeconds,
      timeout: timedOut ? { until: u!.mutedUntil, reason: u!.muteReason ?? null } : null,
      ban: blocked
        ? { until: blocked.until ?? null, reason: blocked.reason, appealable: blocked.appealable }
        : null,
      voiceMuted: !!u && voiceMuteActive(u),
      mediaRevoked: !!u?.mediaRevoked,
    });
  });

  // The snapshot every chat tab fetches when its socket opens. One string
  // per 2s for all of them: after a restart they all open at once.
  const PRESENCE_TTL_MS = 2_000;
  let presenceSnapshot: { at: number; json: string } | null = null;
  fastify.get("/api/presence", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!presenceSnapshot || Date.now() - presenceSnapshot.at > PRESENCE_TTL_MS) {
      const online = onlineUserIds();
      presenceSnapshot = {
        at: Date.now(),
        json: JSON.stringify({ online, idle: idleUserIds(online) }),
      };
    }
    return reply.type("application/json").send(presenceSnapshot.json);
  });

  const COUNT_TTL_MS = 5_000;
  let cachedCount = { at: 0, value: 0 };
  fastify.get(
    "/api/presence/count",
    // Per IP, and a school network is one IP: the old 20/min budget was
    // exhausted by a handful of home pages.
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (_req, reply) => {
      const now = Date.now();
      if (now - cachedCount.at >= COUNT_TTL_MS) {
        cachedCount = { at: now, value: countOnline() };
      }
      return reply
        .header("Cache-Control", `public, max-age=${COUNT_TTL_MS / 1000}`)
        .send({ count: cachedCount.value });
    },
  );

  await heartbeatRoutes(fastify);

  // A worker's batch of heartbeats (lib/presenceRelay.ts). Anything without
  // the key gets the same 404 as a path that does not exist.
  fastify.post(
    RELAY_PATH,
    { config: { rateLimit: false }, bodyLimit: 4 * 1024 * 1024 },
    async (req, reply) => {
      if (!relayKeyOk(req.headers[RELAY_HEADER])) return reply.status(404).send({ error: "Not found" });
      return { ok: true, applied: applyRelayedPresence(req.body) };
    },
  );


  // Who is online (all of them) plus a fill of other accounts, so the sidebar
  // has names for everyone it shows. One serialized snapshot per 5s for every
  // caller: the sidebar of every chat tab asks for this, and building it per
  // request (a 1000-row query plus badge joins) was one of the heavier
  // things the process did.
  const MEMBER_ONLINE_LIMIT = 5000;
  const MEMBER_FILL_LIMIT = 1000;
  const SNAPSHOT_TTL_MS = 5_000;
  const FILL_TTL_MS = 60_000;
  let snapshot: { at: number; json: string } | null = null;
  let fill: { at: number; rows: BriefUser[] } | null = null;
  onInvalidate(() => {
    snapshot = null;
    fill = null;
  });

  const fillRows = async (): Promise<BriefUser[]> => {
    if (fill && Date.now() - fill.at < FILL_TTL_MS) return fill.rows;
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        badges: users.badges,
        plusUntil: users.plusUntil,
        stripeStatus: users.stripeStatus,
        stripePeriodEnd: users.stripePeriodEnd,
      })
      .from(users)
      .limit(MEMBER_FILL_LIMIT);
    const merged = await withMergedBadges(rows);
    fill = {
      at: Date.now(),
      rows: merged.map(({ id, username, display, pfp, badges }) => ({ id, username, display, pfp, badges })),
    };
    return fill.rows;
  };

  fastify.get(
    "/api/members",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!snapshot || Date.now() - snapshot.at > SNAPSHOT_TTL_MS) {
      const onlineIds = onlineUserIds().slice(0, MEMBER_ONLINE_LIMIT);
      const online: (BriefUser & { online: boolean })[] = (
        await briefUsers(onlineIds, MEMBER_ONLINE_LIMIT)
      ).map((u) => ({ ...u, online: true }));
      const seen = new Set(online.map((u) => u.id));
      const out: (BriefUser & { online: boolean })[] = online;
      for (const u of await fillRows()) {
        if (out.length >= MEMBER_ONLINE_LIMIT + MEMBER_FILL_LIMIT) break;
        if (seen.has(u.id)) continue;
        out.push({ ...u, online: false });
      }
      snapshot = { at: Date.now(), json: JSON.stringify(out) };
    }
    return reply.type("application/json").send(snapshot.json);
  },
  );

  // Names, avatars and badges for specific ids: what the chat page asks for
  // when a message author or a newly-online user is not in its member list.
  // Replaces refetching the whole list (or, before that, every account).
  fastify.get(
    "/api/members/brief",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const raw = String((req.query as { ids?: string }).ids ?? "");
      const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
      if (ids.length > BRIEF_MAX_IDS)
        return reply.status(400).send({ error: `At most ${BRIEF_MAX_IDS} ids per request` });
      return reply.send({ users: await briefUsers(ids) });
    },
  );

  fastify.post(
    "/api/presence/activity",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const body = (req.body ?? {}) as { activity?: unknown };
      if (body.activity == null) {
        clearStatus(me.id);
        await clearActivity(me.id);
        return reply.send({ ok: true, activity: null });
      }
      const activity = sanitizeActivity(body.activity);
      if (!activity) return reply.status(400).send({ error: "Invalid activity" });
      // Before setActivity, which drops it for scope "nobody": the staff log
      // records everyone.
      logStatus(me.id, activity);
      const shown = withoutLinks(activity);
      await setActivity(me.id, shown);
      return reply.send({ ok: true, activity: shown });
    },
  );

  fastify.get("/api/presence/activity", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const raw = (req.query as { userIds?: string }).userIds ?? "";
    const ids = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 200);
    if (!ids.length) return reply.send({ activities: {} });
    const activities = await getActivitiesFor(me.id, ids);
    return reply.send({ activities });
  });

  // Statuses shown to everyone, for the chat sidebar's strangers (friends and
  // your own arrive by push). One string per 5 s for every caller; it replaced
  // each open chat tab asking about every newly online id at the same moment.
  const PUBLIC_ACTIVITY_TTL_MS = 5_000;
  let publicActivity: { at: number; json: string } | null = null;
  fastify.get(
    "/api/presence/activity/public",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      if (!publicActivity || Date.now() - publicActivity.at > PUBLIC_ACTIVITY_TTL_MS) {
        const at = Date.now();
        publicActivity = { at, json: JSON.stringify({ at, activities: await publicActivities() }) };
      }
      return reply.type("application/json").send(publicActivity.json);
    },
  );

  fastify.get("/api/presence/scope", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    return reply.send({ scope: await getScope(me.id) });
  });

  fastify.post(
    "/api/presence/scope",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { scope } = (req.body ?? {}) as { scope?: ActivityScope };
      if (!scope || !ACTIVITY_SCOPES.includes(scope)) {
        return reply.status(400).send({ error: "Invalid scope" });
      }
      await setScope(me.id, scope);
      return reply.send({ ok: true, scope });
    },
  );
}
