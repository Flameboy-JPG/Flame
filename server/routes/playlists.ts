import { FastifyInstance } from "fastify";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db } from "../data/db";
import { playlists, playlistCollaborators, users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { likeContains } from "../lib/search";
import { LINKS_BLOCKED_HERE_ERROR, linkBlockedOutsideChat } from "../lib/linkAllow";
import { unlock } from "../lib/economy";
import { broadcast } from "../lib/realtime";

interface ClientTrack {
  id: number | string;
  [key: string]: unknown;
}

async function collaboratorIds(playlistId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: playlistCollaborators.userId })
    .from(playlistCollaborators)
    .where(eq(playlistCollaborators.playlistId, playlistId));
  return rows.map((r) => r.userId);
}

async function canEdit(playlistId: string, userId: string): Promise<boolean> {
  const [pl] = await db
    .select({ ownerId: playlists.ownerId })
    .from(playlists)
    .where(eq(playlists.id, playlistId))
    .limit(1);
  if (!pl) return false;
  if (pl.ownerId === userId) return true;
  const [collab] = await db
    .select({ userId: playlistCollaborators.userId })
    .from(playlistCollaborators)
    .where(
      and(
        eq(playlistCollaborators.playlistId, playlistId),
        eq(playlistCollaborators.userId, userId),
      ),
    )
    .limit(1);
  return !!collab;
}

type Collaborator = { userId: string; username: string; display: string; pfp: string };

// One collaborator query for the whole batch: a library of forty playlists was
// forty joins, each a stall of the process (bun:sqlite is synchronous).
async function collaboratorsFor(playlistIds: string[]): Promise<Map<string, Collaborator[]>> {
  const out = new Map<string, Collaborator[]>();
  if (playlistIds.length === 0) return out;
  const rows = await db
    .select({
      playlistId: playlistCollaborators.playlistId,
      userId: users.id,
      username: users.username,
      display: users.display,
      pfp: users.pfp,
    })
    .from(playlistCollaborators)
    .innerJoin(users, eq(playlistCollaborators.userId, users.id))
    .where(inArray(playlistCollaborators.playlistId, playlistIds));
  for (const { playlistId, ...c } of rows) {
    const list = out.get(playlistId);
    if (list) list.push(c);
    else out.set(playlistId, [c]);
  }
  return out;
}

// Built by hand so the stored tracks string goes out as it is, instead of
// being parsed here only for Fastify to stringify it again on every Music
// open. Every write path stores JSON.stringify output; anything that is not an
// array becomes [] as a failed parse did before.
function playlistJson(row: typeof playlists.$inferSelect, collaborators: Collaborator[]): string {
  const t = row.tracksJson;
  const tracks = t.startsWith("[") && t.endsWith("]") ? t : "[]";
  return (
    `{"id":${JSON.stringify(row.id)},"ownerId":${JSON.stringify(row.ownerId)}` +
    `,"name":${JSON.stringify(row.name)},"tracks":${tracks},"isPublic":${!!row.isPublic}` +
    `,"collaborators":${JSON.stringify(collaborators)}` +
    `,"createdAt":${JSON.stringify(row.createdAt)},"updatedAt":${JSON.stringify(row.updatedAt)}}`
  );
}

const JSON_TYPE = "application/json; charset=utf-8";

async function onePlaylistBody(row: typeof playlists.$inferSelect): Promise<string> {
  const collabs = (await collaboratorsFor([row.id])).get(row.id) ?? [];
  return `{"playlist":${playlistJson(row, collabs)}}`;
}

export async function playlistsRoutes(fastify: FastifyInstance) {
  
  fastify.get("/api/playlists", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });

    const collabPlaylistIds = (
      await db
        .select({ playlistId: playlistCollaborators.playlistId })
        .from(playlistCollaborators)
        .where(eq(playlistCollaborators.userId, me.id))
    ).map((r) => r.playlistId);

    const rows = await db
      .select()
      .from(playlists)
      .where(
        or(
          eq(playlists.ownerId, me.id),
          ...collabPlaylistIds.map((id) => eq(playlists.id, id)),
        ),
      );

    const collabs = await collaboratorsFor(rows.map((r) => r.id));
    return reply
      .type(JSON_TYPE)
      .send(`{"playlists":[${rows.map((r) => playlistJson(r, collabs.get(r.id) ?? [])).join(",")}]}`);
  });

  
  
  
  
  fastify.get("/api/playlists/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Playlist not found" });
    // Non-owners can only fetch public playlists (collabs can too, since
    // canEdit returns true for them).
    if (row.ownerId !== me.id && !row.isPublic && !(await canEdit(id, me.id)))
      return reply.status(403).send({ error: "This playlist is private" });
    return reply.type(JSON_TYPE).send(await onePlaylistBody(row));
  });

  fastify.post("/api/playlists", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { name, tracks } = (req.body as { name?: string; tracks?: ClientTrack[] }) ?? {};
    if (!name) return reply.status(400).send({ error: "Missing name" });

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    await db.insert(playlists).values({
      id,
      ownerId: me.id,
      name,
      tracksJson: JSON.stringify(tracks ?? []),
      createdAt: now,
      updatedAt: now,
    });
    const [row] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    void unlock(me.id, "first_playlist");
    return reply.type(JSON_TYPE).send(await onePlaylistBody(row));
  });


  fastify.post("/api/playlists/migrate", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { playlists: incoming } =
      (req.body as { playlists?: { name: string; tracks: ClientTrack[] }[] }) ?? {};
    if (!Array.isArray(incoming)) return reply.status(400).send({ error: "Missing playlists" });

    const now = new Date().toISOString();
    const created: string[] = [];
    for (const p of incoming) {
      if (!p?.name) continue;
      const id = crypto.randomUUID();
      await db.insert(playlists).values({
        id,
        ownerId: me.id,
        name: p.name,
        tracksJson: JSON.stringify(p.tracks ?? []),
        createdAt: now,
        updatedAt: now,
      });
      created.push(id);
    }
    return reply.send({ success: true, count: created.length });
  });

  fastify.patch("/api/playlists/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const { name, tracks, isPublic } = (req.body as {
      name?: string;
      tracks?: ClientTrack[];
      isPublic?: boolean;
    }) ?? {};

    // Only the owner can change public/private; collaborators can still edit
    // content but not flip visibility.
    if (typeof isPublic === "boolean") {
      const [pl] = await db
        .select({ ownerId: playlists.ownerId })
        .from(playlists)
        .where(eq(playlists.id, id))
        .limit(1);
      if (!pl) return reply.status(404).send({ error: "Playlist not found" });
      if (pl.ownerId !== me.id)
        return reply.status(403).send({ error: "Only the owner can change visibility" });
    } else if (!(await canEdit(id, me.id))) {
      return reply.status(403).send({ error: "You can't edit this playlist" });
    }

    // A public playlist's name is on its owner's profile and in search, so it
    // follows the chat link rule. Private ones are left alone, and the name is
    // checked again when one is made public. An unchanged name is not, so a
    // client that sends it with every track edit doesn't refetch the link.
    if (typeof name === "string" || isPublic === true) {
      const [cur] = await db
        .select({ name: playlists.name, isPublic: playlists.isPublic })
        .from(playlists)
        .where(eq(playlists.id, id))
        .limit(1);
      const nextName = typeof name === "string" ? name : (cur?.name ?? "");
      const changed = nextName !== cur?.name || (isPublic === true && !cur?.isPublic);
      if (changed && (isPublic ?? cur?.isPublic) && (await linkBlockedOutsideChat(me, nextName)))
        return reply.status(400).send({ error: LINKS_BLOCKED_HERE_ERROR });
    }

    const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (typeof name === "string") patch.name = name;
    if (Array.isArray(tracks)) patch.tracksJson = JSON.stringify(tracks);
    if (typeof isPublic === "boolean") patch.isPublic = isPublic;
    await db.update(playlists).set(patch).where(eq(playlists.id, id));

    const [row] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    return reply.type(JSON_TYPE).send(await onePlaylistBody(row));
  });

  fastify.delete("/api/playlists/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const [pl] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    if (!pl) return reply.status(404).send({ error: "Playlist not found" });
    if (pl.ownerId !== me.id)
      return reply.status(403).send({ error: "Only the owner can delete this playlist" });

    await db.delete(playlists).where(eq(playlists.id, id));
    return reply.send({ success: true });
  });

  // Cheap listing shape for browse/carousel views. Excludes the tracksJson
  // blob (which can be big) but derives count + a preview cover URL from
  // the first track that has artwork.
  function toBrowseRow(row: typeof playlists.$inferSelect, owner: {
    id: string;
    username: string;
    display: string;
    pfp: string;
  } | null) {
    let count = 0;
    let cover: string | null = null;
    try {
      const t = JSON.parse(row.tracksJson) as { artwork?: string }[];
      count = Array.isArray(t) ? t.length : 0;
      cover = t.find((x) => typeof x?.artwork === "string")?.artwork ?? null;
    } catch { /* ignore */ }
    return {
      id: row.id,
      name: row.name,
      trackCount: count,
      cover,
      updatedAt: row.updatedAt,
      owner,
    };
  }

  fastify.get("/api/users/:username/playlists", async (req, reply) => {
    const { username } = req.params as { username: string };
    const [u] = await db
      .select({ id: users.id, username: users.username, display: users.display, pfp: users.pfp })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "User not found" });
    const rows = await db
      .select()
      .from(playlists)
      .where(and(eq(playlists.ownerId, u.id), eq(playlists.isPublic, true)))
      .orderBy(desc(playlists.updatedAt));
    return reply.send(rows.map((r) => toBrowseRow(r, u)));
  });

  fastify.get("/api/playlists/search", async (req, reply) => {
    const q = ((req.query as { q?: string }).q ?? "").trim().toLowerCase();
    if (!q) return reply.send([]);
    const rows = await db
      .select({
        pl: playlists,
        ownerId: users.id,
        ownerUsername: users.username,
        ownerDisplay: users.display,
        ownerPfp: users.pfp,
      })
      .from(playlists)
      .innerJoin(users, eq(users.id, playlists.ownerId))
      .where(
        and(
          eq(playlists.isPublic, true),
          or(
            likeContains(playlists.name, q),
            likeContains(users.username, q),
            likeContains(users.display, q),
          ),
        ),
      )
      .orderBy(desc(playlists.updatedAt))
      .limit(60);
    return reply.send(
      rows.map((r) =>
        toBrowseRow(r.pl, {
          id: r.ownerId,
          username: r.ownerUsername,
          display: r.ownerDisplay,
          pfp: r.ownerPfp,
        }),
      ),
    );
  });

  fastify.post("/api/playlists/:id/collaborators", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const { username } = (req.body as { username?: string }) ?? {};
    if (!username) return reply.status(400).send({ error: "Missing username" });

    const [pl] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    if (!pl) return reply.status(404).send({ error: "Playlist not found" });
    if (pl.ownerId !== me.id)
      return reply.status(403).send({ error: "Only the owner can add collaborators" });

    const [target] = await db
      .select({ id: users.id, username: users.username, display: users.display, pfp: users.pfp })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "User not found" });
    if (target.id === pl.ownerId)
      return reply.status(400).send({ error: "The owner is already on the playlist" });

    const existing = await collaboratorIds(id);
    if (existing.includes(target.id))
      return reply.status(409).send({ error: "Already a collaborator" });

    await db.insert(playlistCollaborators).values({
      playlistId: id,
      userId: target.id,
      addedAt: new Date().toISOString(),
    });
    broadcast(`user:${target.id}`, {
      type: "playlist_shared",
      playlistId: id,
      playlistName: pl.name,
      from: me.username,
    });
    return reply.send({ collaborator: target });
  });

  fastify.delete("/api/playlists/:id/collaborators/:userId", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id, userId } = req.params as { id: string; userId: string };

    const [pl] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
    if (!pl) return reply.status(404).send({ error: "Playlist not found" });
    
    if (pl.ownerId !== me.id && userId !== me.id)
      return reply.status(403).send({ error: "You can't remove this collaborator" });

    await db
      .delete(playlistCollaborators)
      .where(
        and(
          eq(playlistCollaborators.playlistId, id),
          eq(playlistCollaborators.userId, userId),
        ),
      );
    return reply.send({ success: true });
  });
}
