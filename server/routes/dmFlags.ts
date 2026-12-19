import type { FastifyInstance } from "fastify";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { conversationMembers, conversations, dmFlags, messages, users } from "../data/schema";
import { PERMISSIONS } from "../lib/permissions";
import { requireActor } from "../lib/requireActor";
import { canModerateUser } from "../lib/moderationHierarchy";
import { writeAuditEvent } from "../lib/auditLog";
import { likeContains } from "../lib/search";
import { reactionsForMessages } from "./chat";

export const FLAG_PAGE_SIZE = 50;
export const CONVERSATION_PAGE_SIZE = 50;
export const MESSAGE_PAGE_DEFAULT = 50;
export const MESSAGE_PAGE_MAX = 100;
export const MAX_NOTE_LEN = 500;
export const MAX_QUERY_LEN = 40;
/** A conversation counts as active for this long after its last message. */
export const ACTIVE_WINDOW_DAYS = 10;

const FLAG_STATUSES = ["open", "dismissed", "actioned"] as const;
type FlagStatus = (typeof FLAG_STATUSES)[number];
const RESOLUTIONS = ["dismissed", "actioned"] as const;

function parseJson<T>(raw: string | null, fallback: T): T {
  try {
    const v = JSON.parse(raw ?? "");
    return v === null || v === undefined ? fallback : (v as T);
  } catch {
    return fallback;
  }
}

/** Keyset cursor "<sortKey>~<id>"; the key is an ISO date or empty, never contains "~". */
function splitCursor(raw: unknown): { key: string; id: string } | null {
  const s = String(raw ?? "");
  const i = s.lastIndexOf("~");
  if (!s || i < 0) return null;
  return { key: s.slice(0, i), id: s.slice(i + 1) };
}

export async function dmFlagsRoutes(fastify: FastifyInstance) {
  fastify.get("/api/mod/dm-flags", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_DM_FLAGS });
    if (!me) return;

    const q = req.query as { status?: string; cursor?: string };
    const status = String(q.status ?? "open").trim();
    if (!(FLAG_STATUSES as readonly string[]).includes(status))
      return reply.status(400).send({ error: "Invalid status" });

    const conds = [eq(dmFlags.status, status)];
    const cur = splitCursor(q.cursor);
    if (cur)
      conds.push(
        or(
          lt(dmFlags.createdAt, cur.key),
          and(eq(dmFlags.createdAt, cur.key), lt(dmFlags.id, cur.id)),
        )!,
      );

    const rows = await db
      .select()
      .from(dmFlags)
      .where(and(...conds))
      .orderBy(desc(dmFlags.createdAt), desc(dmFlags.id))
      .limit(FLAG_PAGE_SIZE + 1);
    const page = rows.slice(0, FLAG_PAGE_SIZE);

    const userIds = [
      ...new Set(page.flatMap((r) => [r.senderId, r.reporterId]).filter((x): x is string => !!x)),
    ];
    const names = new Map<string, string>();
    if (userIds.length)
      for (const u of await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(inArray(users.id, userIds)))
        names.set(u.id, u.username);

    await writeAuditEvent({
      type: "dm_flag.list",
      actor: { id: me.id, username: me.username },
      target: { label: `status:${status}` },
      count: page.length,
      at: new Date().toISOString(),
    });

    const last = page[page.length - 1];
    return reply.send({
      flags: page.map((r) => ({
        id: r.id,
        conversationId: r.conversationId,
        messageId: r.messageId,
        source: r.source,
        labels: parseJson<string[]>(r.labels, []),
        score: r.score,
        excerpt: r.excerpt,
        context: parseJson<unknown[]>(r.contextJson, []),
        imageUrl: r.imageUrl,
        status: r.status,
        reviewedBy: r.reviewedBy,
        reviewedAt: r.reviewedAt,
        createdAt: r.createdAt,
        sender: r.senderId ? { id: r.senderId, username: names.get(r.senderId) ?? null } : null,
        reporter: r.reporterId ? { id: r.reporterId, username: names.get(r.reporterId) ?? null } : null,
      })),
      nextCursor: rows.length > FLAG_PAGE_SIZE && last ? `${last.createdAt}~${last.id}` : null,
    });
  });

  fastify.post("/api/mod/dm-flags/:id/resolve", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_DM_FLAGS });
    if (!me) return;

    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: unknown; note?: unknown };
    const status = String(body.status ?? "").trim() as FlagStatus;
    if (!(RESOLUTIONS as readonly string[]).includes(status))
      return reply.status(400).send({ error: "Status must be dismissed or actioned" });
    const note = String(body.note ?? "").trim();
    if (note.length > MAX_NOTE_LEN)
      return reply.status(400).send({ error: `Note is too long (max ${MAX_NOTE_LEN})` });

    const [flag] = await db.select().from(dmFlags).where(eq(dmFlags.id, String(id))).limit(1);
    if (!flag) return reply.status(404).send({ error: "Flag not found" });

    if (flag.senderId) {
      const access = await canModerateUser(me, flag.senderId);
      if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    }

    const reviewedAt = new Date().toISOString();
    // Guarded on status so two staff resolving at once don't both win.
    const done = await db
      .update(dmFlags)
      .set({ status, reviewedBy: me.id, reviewedAt })
      .where(and(eq(dmFlags.id, flag.id), eq(dmFlags.status, "open")))
      .returning({ id: dmFlags.id });
    if (!done.length) return reply.status(409).send({ error: "Flag already resolved" });

    await writeAuditEvent({
      type: "dm_flag.resolve",
      actor: { id: me.id, username: me.username },
      target: { id: flag.senderId ?? undefined, label: `flag ${flag.id}` },
      changes: status,
      note: note || null,
      at: reviewedAt,
    });
    return reply.send({ success: true, status, reviewedBy: me.id, reviewedAt });
  });

  fastify.get("/api/mod/conversations", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_CONVERSATIONS });
    if (!me) return;

    const q = req.query as { all?: string; q?: string; cursor?: string; deleted?: string };
    const all = q.all === "1";
    const needle = String(q.q ?? "").trim();
    if (needle.length > MAX_QUERY_LEN)
      return reply.status(400).send({ error: `Search is too long (max ${MAX_QUERY_LEN})` });

    // Never-messaged conversations sort last as "" so the cursor stays a plain string.
    const sortKey = sql<string>`coalesce(${conversations.lastMessageAt}, '')`;
    // Closed and declined conversations are where abuse ends up, so staff can
    // list them (deleted=1), but the default list stays the live ones.
    const showDeleted = q.deleted === "1";
    const conds = [showDeleted ? sql`${conversations.deletedAt} is not null` : sql`${conversations.deletedAt} is null`];
    if (!all) {
      const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86_400_000).toISOString();
      conds.push(sql`${conversations.lastMessageAt} >= ${since}`);
    }
    if (needle)
      conds.push(
        inArray(
          conversations.id,
          db
            .select({ id: conversationMembers.conversationId })
            .from(conversationMembers)
            .innerJoin(users, eq(users.id, conversationMembers.userId))
            .where(likeContains(users.username, needle)),
        ),
      );
    const cur = splitCursor(q.cursor);
    if (cur)
      conds.push(
        sql`(${sortKey} < ${cur.key} or (${sortKey} = ${cur.key} and ${conversations.id} < ${cur.id}))`,
      );

    const rows = await db
      .select({
        id: conversations.id,
        kind: conversations.kind,
        name: conversations.name,
        lastMessageAt: conversations.lastMessageAt,
        deletedAt: conversations.deletedAt,
        messageCount: sql<number>`(select count(*) from messages m where m.room = conversations.id)`,
        openFlags: sql<number>`(select count(*) from dm_flags f where f.conversation_id = conversations.id and f.status = 'open')`,
      })
      .from(conversations)
      .where(and(...conds))
      .orderBy(desc(sortKey), desc(conversations.id))
      .limit(CONVERSATION_PAGE_SIZE + 1);
    const page = rows.slice(0, CONVERSATION_PAGE_SIZE);

    const members = new Map<string, { id: string; username: string }[]>();
    if (page.length)
      for (const m of await db
        .select({ cid: conversationMembers.conversationId, id: users.id, username: users.username })
        .from(conversationMembers)
        .innerJoin(users, eq(users.id, conversationMembers.userId))
        .where(inArray(conversationMembers.conversationId, page.map((r) => r.id)))) {
        const list = members.get(m.cid) ?? [];
        list.push({ id: m.id, username: m.username });
        members.set(m.cid, list);
      }

    await writeAuditEvent({
      type: "conversation.list",
      actor: { id: me.id, username: me.username },
      target: { label: `${showDeleted ? "deleted " : ""}${needle ? `member:${needle}` : all ? "all" : `last ${ACTIVE_WINDOW_DAYS} days`}` },
      count: page.length,
      at: new Date().toISOString(),
    });

    const last = page[page.length - 1];
    return reply.send({
      conversations: page.map((r) => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        members: members.get(r.id) ?? [],
        messageCount: Number(r.messageCount),
        lastMessageAt: r.lastMessageAt,
        openFlags: Number(r.openFlags),
        deleted: r.deletedAt != null,
      })),
      nextCursor:
        rows.length > CONVERSATION_PAGE_SIZE && last ? `${last.lastMessageAt ?? ""}~${last.id}` : null,
    });
  });

  fastify.get("/api/mod/conversations/:id/messages", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_CONVERSATIONS });
    if (!me) return;

    const { id } = req.params as { id: string };
    const q = req.query as { before?: string; limit?: string };
    const before = q.before ? Number(q.before) : undefined;
    if (q.before && (before === undefined || !Number.isInteger(before)))
      return reply.status(400).send({ error: "Invalid before" });
    const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || MESSAGE_PAGE_DEFAULT, 1), MESSAGE_PAGE_MAX);

    const [convo] = await db
      .select({ id: conversations.id, kind: conversations.kind, name: conversations.name, deletedAt: conversations.deletedAt })
      .from(conversations)
      // Deleted ones included: a closed or declined conversation is still evidence.
      .where(eq(conversations.id, String(id)))
      .limit(1);
    if (!convo) return reply.status(404).send({ error: "Conversation not found" });

    const memberRows = await db
      .select({ id: users.id, username: users.username })
      .from(conversationMembers)
      .innerJoin(users, eq(users.id, conversationMembers.userId))
      .where(eq(conversationMembers.conversationId, convo.id));

    const rows = await db
      .select()
      .from(messages)
      .where(
        before !== undefined
          ? and(eq(messages.room, convo.id), lt(messages.id, before))
          : eq(messages.room, convo.id),
      )
      .orderBy(desc(messages.id))
      .limit(limit);
    const rx = await reactionsForMessages(rows.map((r) => r.id));

    // Always logged, even for an empty page: the audit trail is who looked, not what they saw.
    await writeAuditEvent({
      type: "conversation.view",
      actor: { id: me.id, username: me.username },
      target: { label: `${convo.id} (${memberRows.map((m) => m.username).join(", ")})` },
      count: rows.length,
      at: new Date().toISOString(),
    });

    return reply.send({
      conversation: { id: convo.id, kind: convo.kind, name: convo.name, members: memberRows, deleted: convo.deletedAt != null },
      messages: rows.reverse().map((r) => ({ ...r, reactions: rx.get(r.id) ?? [] })),
      hasMore: rows.length === limit,
    });
  });
}

