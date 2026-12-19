import type { FastifyRequest } from "fastify";
import { didFromToken, getTokenFromHeader, getUserFromTokenString, tokenDid, tokenSubject } from "./auth";
import { checkChatAccess } from "./chatAccess";
import { activeHardwareBanAny, hwBanBlocks } from "./hardwareBans";
import { MODERATOR_PERMISSIONS, can, getEffectivePermissions } from "./permissions";
import { realClientIp } from "./request-ip";
import { getLockdown } from "./siteSettings";

type SessionUser = NonNullable<Awaited<ReturnType<typeof getUserFromTokenString>>>;

/** Who is calling Playables: an account, or a guest known by their signed device id.
 * `did` on an account is the browser it signed in on, which is how a guest who signs up
 * mid-match keeps their seat. */
export type PlayActor =
  | { kind: "user"; id: string; user: SessionUser; did: string | null }
  | { kind: "guest"; id: string };

export type PlayActorResult = { actor: PlayActor } | { status: 401 | 403; error: string };

const tokenFrom = (req: FastifyRequest) =>
  getTokenFromHeader(req.headers.authorization as string | undefined) ??
  (req.query as { token?: string } | undefined)?.token ??
  null;

/** A session token has three parts and a device id two, so one can't pass as the other.
 * A three-part token that fails is a 401 and never a guest, or a banned or signed-out
 * account would simply carry on as one. */
export async function playActor(req: FastifyRequest): Promise<PlayActorResult> {
  const token = tokenFrom(req);
  if (!token) return { status: 401, error: "Unauthorized" };
  if (token.split(".").length === 3) {
    const user = await getUserFromTokenString(token);
    if (!user) return { status: 401, error: "Unauthorized" };
    const banned = await checkChatAccess(user.id, req);
    if (banned) return { status: 403, error: banned.reason };
    return { actor: { kind: "user", id: user.id, user, did: tokenDid(token) } };
  }
  const did = didFromToken(req, token);
  if (!did) return { status: 401, error: "Unauthorized" };
  const ban = await activeHardwareBanAny([`did:${did}`]);
  if (ban && hwBanBlocks(ban)) return { status: 403, error: ban.reason || "This device is banned." };
  return { actor: { kind: "guest", id: did } };
}

/** Rate limit bucket. Own bucket per person: keyed by address, one school would share a
 * single limit. Reads the token with no database, as the limiter runs on every call. */
export function playRateKey(req: FastifyRequest): string {
  const token = tokenFrom(req);
  const sub = tokenSubject(token);
  if (sub) return `u:${sub}`;
  const did = didFromToken(req, token);
  return did ? `g:${did}` : `ip:${realClientIp(req)}`;
}

/** The owner's switch. Off closes it for everyone; staff means accounts with moderator
 * permissions, so it can be tried on prod before anyone else sees it. */
export async function playOpenTo(actor: PlayActor | null): Promise<boolean> {
  const access = (await getLockdown()).playAccess;
  if (access === "everyone") return true;
  if (access !== "staff" || actor?.kind !== "user") return false;
  return can(await getEffectivePermissions(actor.user), MODERATOR_PERMISSIONS);
}
