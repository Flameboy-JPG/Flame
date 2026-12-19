import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { getUserFromAccessToken, getUserFromTokenString } from "../lib/auth";
import { attachSocket, broadcast } from "../lib/realtime";
import {
  canControl,
  boundPartyQueue,
  createParty,
  endParty,
  getParty,
  isSyncedCommand,
  joinParty,
  leaveParty,
  partyRoster,
  type PartyMusicSnapshot,
} from "../lib/parties";

function partyKey(id: string) {
  return `party:${id}`;
}

export async function partyRoutes(fastify: FastifyInstance) {
  fastify.post("/api/party/create", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const body = (req.body as { music?: PartyMusicSnapshot }) ?? {};
    const music: PartyMusicSnapshot = {
      current: body.music?.current ?? null,
      queue: body.music?.queue ?? [],
      index: body.music?.index ?? 0,
      playing: body.music?.playing ?? false,
      progress: body.music?.progress ?? 0,
      duration: body.music?.duration ?? 0,
    };

    const id = randomUUID();
    const party = createParty(
      id,
      {
        userId: user.id,
        username: user.username,
        avatarUrl: user.pfp,
        joinedAt: Date.now(),
      },
      music,
    );
    return reply.send(partyRoster(party));
  });

  fastify.get("/api/party/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.status(404).send({ error: "Party not found" });
    return reply.send({ ...partyRoster(party), music: party.music });
  });

  fastify.post("/api/party/:id/join", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.status(404).send({ error: "Party not found" });

    joinParty(party, {
      userId: user.id,
      username: user.username,
      avatarUrl: user.pfp,
      joinedAt: Date.now(),
    });
    const roster = partyRoster(party);
    broadcast(partyKey(id), { type: "roster", ...roster });
    return reply.send({ ...roster, music: party.music });
  });

  fastify.post("/api/party/:id/leave", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.send({ ok: true });

    const outcome = leaveParty(party, user.id);
    if (outcome === "ended") {
      broadcast(partyKey(id), { type: "ended" });
    } else {
      broadcast(partyKey(id), { type: "roster", ...partyRoster(party) });
    }
    return reply.send({ ok: true });
  });

  fastify.post("/api/party/:id/open-control", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.status(404).send({ error: "Party not found" });
    if (party.hostId !== user.id)
      return reply.status(403).send({ error: "Only the host can do that" });

    const body = req.body as { openControl?: boolean };
    party.openControl = !!body?.openControl;
    broadcast(partyKey(id), { type: "roster", ...partyRoster(party) });
    return reply.send({ ok: true });
  });

  
  
  fastify.post("/api/party/:id/position", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.status(404).send({ error: "Party not found" });
    if (party.hostId !== user.id) return reply.send({ ok: true });

    const body = req.body as { seconds?: number; playing?: boolean };
    if (typeof body?.seconds === "number") party.music.progress = body.seconds;
    if (typeof body?.playing === "boolean") party.music.playing = body.playing;
    broadcast(partyKey(id), {
      type: "position",
      seconds: party.music.progress,
      playing: party.music.playing,
    });
    return reply.send({ ok: true });
  });

  fastify.post("/api/party/:id/control", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const party = getParty(id);
    if (!party) return reply.status(404).send({ error: "Party not found" });
    if (!canControl(party, user.id))
      return reply.status(403).send({ error: "Only the host can control playback" });

    const command = req.body as { type?: string; [key: string]: unknown };
    if (!command?.type || !isSyncedCommand(command.type))
      return reply.status(400).send({ error: "Unsupported command" });

    
    switch (command.type) {
      case "cherri:music:play":
        party.music.current = (command as { track?: PartyMusicSnapshot["current"] }).track ?? party.music.current;
        if ("queue" in command) {
          party.music.queue = boundPartyQueue(command.queue);
        }
        party.music.playing = true;
        break;
      case "cherri:music:pause":
        party.music.playing = false;
        break;
      case "cherri:music:resume":
        party.music.playing = true;
        break;
      case "cherri:music:seek":
        party.music.progress = (command as { seconds?: number }).seconds ?? party.music.progress;
        break;
      default:
        break;
    }

    broadcast(partyKey(id), { type: "sync", command });
    return reply.send({ ok: true });
  });

  fastify.get(
    "/api/party/:id/stream",
    { websocket: true },
    async (socket, req) => {
      const { id } = req.params as { id: string };
      const token = (req.query as { token?: string })?.token;
      const user = await getUserFromTokenString(token);
      if (!user) return socket.close(1008, "Unauthorized");
      const party = getParty(id);
      if (!party || !party.members.has(user.id))
        return socket.close(1008, "Not a party member");

      attachSocket(socket, partyKey(id), {
        onClose: () => {
          const p = getParty(id);
          if (!p || !p.members.has(user.id)) return;
          const outcome = leaveParty(p, user.id);
          if (outcome === "ended") {
            broadcast(partyKey(id), { type: "ended" });
          } else {
            broadcast(partyKey(id), { type: "roster", ...partyRoster(p) });
          }
        },
      });
    },
  );
}



export { endParty };
