import type { FastifyReply, FastifyRequest } from "fastify";
import { getUserFromAccessToken } from "./auth";
import { can, getEffectivePermissions, isOwner } from "./permissions";

export type Actor = NonNullable<Awaited<ReturnType<typeof getUserFromAccessToken>>>;

// Shared auth+permission gate: keeps a handler down to "check access, do the
// thing" instead of repeating the 401/403 dance. Pass no `perm` for routes any
// authed user may call (e.g. filing a report); pass `owner: true` for actions
// gated on ADMINISTRATOR (coin adjustments, the bulk account routes) rather
// than a specific bit.
//
// It has already replied when it returns null, so the caller only returns.
// The bodies are fixed ("Unauthorized", "Missing permission", "Owner only"):
// a route whose 403 says anything else keeps its own check.
export async function requireActor(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: { perm?: number; owner?: boolean } = {},
): Promise<Actor | null> {
  const me = await getUserFromAccessToken(req);
  if (!me) {
    reply.status(401).send({ error: "Unauthorized" });
    return null;
  }
  if (opts.owner) {
    if (!(await isOwner(me))) {
      reply.status(403).send({ error: "Owner only" });
      return null;
    }
    return me;
  }
  if (opts.perm !== undefined && !can(await getEffectivePermissions(me), opts.perm)) {
    reply.status(403).send({ error: "Missing permission" });
    return null;
  }
  return me;
}
