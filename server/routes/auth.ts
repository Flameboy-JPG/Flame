import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { db } from "../data/db";
import { emailVerifications, sessions, users } from "../data/schema";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { SESSION_TTL_MS } from "../config/constants";
import { ipNetKey, realClientIp } from "../lib/request-ip";
import { assessLogin, assessSignup, finalizeSignup, isWatched } from "../lib/intelligence";
import { getEffectiveBadges } from "../lib/permissions";
import { defaultPfp } from "../lib/avatar";
import { deletionPending, requestAccountDeletion } from "../lib/accountDeletion";
import {
  clearRefreshCookie,
  createAccessToken,
  createRefreshToken,
  didAgeMs,
  didFromToken,
  DID_COOKIE,
  findRefreshSession,
  getRefreshTokenFromRequest,
  TERMS_VERSION,
  getTokenFromHeader,
  getUserFromAccessToken,
  hashPassword,
  hashToken,
  mintDid,
  needsTerms,
  revokeAllSessions,
  setRefreshCookie,
  normalizeUsername,
  tokenDid,
  validateUsername,
  viewAsClaims,
  verifyPassword,
} from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { invalidateTrust } from "../lib/trust";
import {
  isVerifyLive,
  newVerifyToken,
  refundVerifySend,
  takeVerifySend,
  verifyExpiry,
} from "../lib/emailVerify";
import { EMAIL_VERIFY_TTL_HOURS } from "../config/constants";
import { NAME_NOT_ALLOWED, nameBlocked } from "../lib/nameFilter";
import { MAX_FINGERPRINT_LENGTH, recordIdentity, recordIp } from "../lib/userDevices";
import { carryLegacyBan } from "../lib/hardwareBans";
import { requireActor } from "../lib/requireActor";
import { logAction } from "../lib/userActivity";
import { deviceContext, replyDid, withDid, type DeviceContext } from "../lib/devicePayload";
import { bannedOnProfile, checkPass, checks, wantsPass } from "../lib/check";

// Shared session issuance for register/login: creates a refresh session,
// sets the refresh cookie, and returns the access token + user payload.
async function issueSession(
  reply: FastifyReply,
  user: { id: string; username: string; display: string; pfp: string; badges: string },
  did?: string | null,
) {
  const refreshToken = createRefreshToken();
  const refreshHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

  await db.insert(sessions).values({
    tokenHash: refreshHash,
    userId: user.id,
    expiresAt,
    createdAt: new Date().toISOString(),
  });

  setRefreshCookie(reply, refreshToken);

  return {
    token: createAccessToken(user.id, user.username, did),
    user: {
      id: user.id,
      username: user.username,
      display: user.display,
      pfp: user.pfp,
      // Effective badges, same as /api/auth/me — the client spreads this
      // straight into its user object at login, so returning the raw column
      // here hid every Plus-gated editor behind the upsell until something
      // else happened to refresh /me.
      badges: await getEffectiveBadges(user),
    },
  };
}

// Longest valid email address; a username is far shorter.
export const MAX_RESET_IDENTIFIER = 254;
export const MAX_HELLO_CANDIDATES = 4;
// Per address. It writes nothing, and a school's NAT opens hundreds of
// browsers at 8am.
export const HELLO_PER_MINUTE = 600;

// Sign-ups are counted per browser when the request carries a signed device
// id, and per address when it does not: 5 an hour either way, since a
// browser whose hello failed has no id through no fault of its own. The
// per-address cap that knows a school from a home (and lets a class sign up
// together) is in assessSignup, behind this one. The hook is preHandler
// because the default, onRequest, runs before the body is parsed and would
// never see the id.
export const REGISTER_PER_DID_PER_HOUR = 5;
export const REGISTER_PER_IP_PER_HOUR = 5;
export function registerRateKey(req: FastifyRequest): string {
  const did = deviceContext(req, req.body).did;
  return did ? `did:${did}` : `ip:${realClientIp(req)}`;
}
const registerRateLimit = {
  hook: "preHandler" as const,
  timeWindow: "1 hour",
  keyGenerator: registerRateKey,
  max: (_req: FastifyRequest, key: string) =>
    key.startsWith("did:") ? REGISTER_PER_DID_PER_HOUR : REGISTER_PER_IP_PER_HOUR,
};

// And every attempt from one address, whatever device id it carries: hello
// mints a fresh id per call, so the per-browser bucket alone never runs out.
// Prod's busiest address made 6 an hour (2026-10-15), and a class of 30 signs
// up together on one school NAT, each with a retry or two; the cap that
// knows a school from a home stays in assessSignup. The trade-off is a
// school making more than this many in one hour from one address, which
// waits out the hour. An IPv6 address counts as its /64, the household it
// stands for. Loopback is exempt, as from the global limiter.
export const REGISTER_PER_ADDRESS_PER_HOUR = 60;
const REGISTER_ADDRESS_WINDOW_MS = 60 * 60_000;
const REGISTER_ADDRESS_KEYS_MAX = 50_000;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const registerAttempts = new Map<string, { start: number; n: number }>();

/** Counts a sign-up attempt from `ip`: the seconds until it may try again,
 * or 0 while it is under REGISTER_PER_ADDRESS_PER_HOUR. */
export function registerAddressWait(ip: string, now = Date.now()): number {
  if (LOOPBACK.has(ip)) return 0;
  const key = ipNetKey(ip);
  let hit = registerAttempts.get(key);
  if (!hit || now - hit.start >= REGISTER_ADDRESS_WINDOW_MS) {
    if (registerAttempts.size >= REGISTER_ADDRESS_KEYS_MAX) {
      for (const [k, v] of registerAttempts) if (now - v.start >= REGISTER_ADDRESS_WINDOW_MS) registerAttempts.delete(k);
      // ponytail: more live addresses than this in an hour is beyond what a
      // per-address count can stop anyway; starting over keeps memory flat.
      if (registerAttempts.size >= REGISTER_ADDRESS_KEYS_MAX) registerAttempts.clear();
    }
    hit = { start: now, n: 0 };
    registerAttempts.set(key, hit);
  }
  hit.n++;
  return hit.n > REGISTER_PER_ADDRESS_PER_HOUR ? Math.ceil((hit.start + REGISTER_ADDRESS_WINDOW_MS - now) / 1000) : 0;
}

// A route preHandler runs before the rate limiter's, which @fastify/rate-limit
// appends, so this counts the attempts that bucket refuses too. Its own
// limiter instance would not do: the plugin runs one limiter per request.
async function registerAddressLimit(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const wait = registerAddressWait(realClientIp(req));
  if (!wait) return;
  reply.header("retry-after", wait);
  // The limiter's own reply, so the client needs no new case.
  throw Object.assign(new Error(`Rate limit exceeded, retry in ${Math.ceil(wait / 60)} minutes`), { statusCode: 429 });
}

// The risk checks on a sign-in run after the reply goes out: bun:sqlite is
// synchronous, so one started before the return holds the response for every
// query it makes. assessLogin never throws; the catch is for a rejection.
function afterReply(run: () => Promise<unknown>): void {
  setImmediate(() => {
    run().catch((err) => console.error("[risk] check after sign-in failed", err));
  });
}

// The device id a renewed token carries: the one the token it replaces had
// (expired or not, it is ours, and it is this account's), else whatever the
// request still holds.
function sessionDid(req: FastifyRequest, userId: string): string | null {
  return (
    tokenDid(getTokenFromHeader(req.headers.authorization as string | undefined), userId) ??
    deviceContext(req, req.body).did
  );
}

// A client from before device ids sends no `d` and drops whatever id comes
// back, so an id minted for it would be a new one on the account at every
// sign-in, and enough of those make its own laptop read as a fleet.
function signInDid(found: DeviceContext, reply: FastifyReply): DeviceContext {
  return found.payload ? withDid(found, reply) : found;
}

export async function authRoutes(fastify: FastifyInstance) {
  // The browser's device id (lib/auth.ts). The client sends every signed id
  // its stores hold and keeps the one that comes back: the oldest valid one,
  // so clearing one store cannot give a browser a fresh identity while
  // another still has the old one. No database write. Works cross-origin:
  // it needs only Content-Type, and the stores, not cookies, carry the ids.
  fastify.post(
    "/api/device/hello",
    {
      config: {
        rateLimit: { max: HELLO_PER_MINUTE, timeWindow: "1 minute", keyGenerator: (req) => `ip:${realClientIp(req)}` },
      },
    },
    async (req, reply) => {
      const have = (req.body as { have?: unknown } | null | undefined)?.have ?? [];
      if (!Array.isArray(have) || have.length > MAX_HELLO_CANDIDATES)
        return reply.status(400).send({ error: "Invalid device list" });
      const cookie = (req.cookies as Record<string, string | undefined> | undefined)?.[DID_COOKIE];
      const now = Date.now();
      let best: { token: string; age: number } | null = null;
      for (const token of [...have, cookie]) {
        const id = didFromToken(req, token);
        const age = id ? didAgeMs(id, now) : null;
        if (age !== null && (!best || age > best.age)) best = { token: token as string, age };
      }
      return reply.send({ did: best?.token ?? mintDid(reply).token });
    },
  );

  fastify.post(
    "/api/auth/register",
    { preHandler: registerAddressLimit, config: { rateLimit: registerRateLimit } },
    async (req, reply) => {
    const body = req.body as {
      username: string;
      password: string;
      fingerprint?: string;
      hardware?: string;
      email?: string;
      d?: string;
      chk?: unknown;
      acceptTerms?: unknown;
    };

    if (!body.username || !body.password) {
      return reply.status(400).send({ error: "Missing required fields" });
    }

    const username = normalizeUsername(body.username);
    if (!validateUsername(username)) {
      return reply
        .status(400)
        .send({ error: "Username must be 1-24 characters and only contain letters, numbers, or underscores" });
    }
    if (await nameBlocked(username)) {
      return reply.status(400).send({ error: NAME_NOT_ALLOWED });
    }

    if (body.password.length < 8) {
      return reply
        .status(400)
        .send({ error: "Password must be at least 8 characters long" });
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return reply.status(400).send({ error: "That doesn't look like a valid email" });
    }

    const [existingUser] = await db
      .select()
      .from(users)
      .where(eq(users.username, username))
      .limit(1);

    if (existingUser) {
      return reply.status(409).send({ error: "Username already exists" });
    }

    // The browser check comes first: the form is valid, so this is the one
    // thing left to ask the person for, and what it found goes into the
    // assessment below. The pass is tied to the device id the request came
    // with, not one minted here, because that is all the check page saw.
    const pass = checkPass(req, body.chk, "signup", deviceContext(req, body));
    if (!pass && wantsPass(body)) {
      return reply.status(403).send({ error: "Finish the browser check to sign up.", check: "signup" });
    }
    const checked: ("linked_banned_ext" | "no_check")[] = [];
    if (pass) {
      if ((await bannedOnProfile(pass)).length) checked.push("linked_banned_ext");
    } else if (checks()) checked.push("no_check");

    // Last gate before the row exists: device bans, datacenter-or-VPN
    // reputation and links to banned accounts. Runs after validation so a
    // malformed request never costs an intelligence lookup. Fails open — see
    // server/lib/intelligence.ts. A refused browser keeps its new device id,
    // so its next try is counted against the same one.
    const ctx = withDid(deviceContext(req, body), reply);
    const did = replyDid(ctx);
    await carryLegacyBan(ctx.hw, ctx.fp, ctx.did, ctx.payload?.lg);
    const verdict = await assessSignup(req, { ...ctx, username, email: email || null, extra: checked });
    if (verdict.action === "deny" && verdict.enforced) {
      return reply
        .status(403)
        .send({ error: verdict.message ?? "Sign-ups from here aren't allowed right now.", ...(did ? { did } : {}) });
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(body.password);
    const now = new Date().toISOString();
    const pfp = defaultPfp(username);
    const badges = JSON.stringify([]);

    // Account number = next-in-sequence based on how many rows exist. Cheap
    // enough for the register path (once per new user). The backfill in
    // server/index.ts covers users created before this column existed.
    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)` })
      .from(users);
    const accountNumber = Number(n) + 1;

    await db.insert(users).values({
      id: userId,
      username,
      passwordHash,
      display: username,
      badges,
      pfp,
      email: email || null,
      lastIp: realClientIp(req),
      lastFingerprint: ctx.fp,
      accountNumber,
      // Only the form that shows the agreement line says this. Stamping every
      // sign-up would record an agreement for people on an older build, who
      // were never shown one; they get asked instead.
      ...(body.acceptTerms ? { termsVersion: TERMS_VERSION, termsAcceptedAt: now } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await recordIdentity(userId, ctx);
    await recordIp(userId, realClientIp(req));
    await finalizeSignup(req, { id: userId, username }, ctx, verdict);
    // The check was made before there was an account to file it under.
    if (pass) checks()?.claim(pass, userId);
    logAction(userId, "auth.register");

    const session = await issueSession(reply, { id: userId, username, display: username, pfp, badges }, ctx.did);
    return did ? { ...session, did } : session;
    },
  );

  fastify.post(
    "/api/auth/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const body = req.body as {
      username: string;
      password: string;
      fingerprint?: string;
      hardware?: string;
      d?: string;
      chk?: unknown;
    };

    if (!body.username || !body.password) {
      return reply.status(400).send({ error: "Missing username or password" });
    }

const [user] = await db
      .select()
      .from(users)
      .where(eq(users.username, body.username.trim()))
      .limit(1);

    const isLegacyPassword = !user?.passwordHash.includes(":");
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      return reply.status(401).send({ error: "Invalid username or password" });
    }
    // After the password check, so it can't be used to probe usernames.
    if (await deletionPending(user.id)) {
      return reply.status(403).send({ error: "Your account is scheduled for deletion" });
    }

    // A watched account solves a puzzle to sign in. After the password, so
    // the question never says anything about an account to someone who cannot
    // open it.
    const pass = checkPass(req, body.chk, "login", deviceContext(req, body));
    if (!pass && checks()?.captcha && isWatched(user.watchedUntil) && wantsPass(body)) {
      return reply.status(403).send({ error: "Finish the browser check to sign in.", check: "login" });
    }

    // No invalidateUser: nothing cached reads lastIp, lastFingerprint or
    // passwordHash, and it threw away the member snapshot and the 9 MB
    // /api/users/list on every sign-in.
    if (user && isLegacyPassword) {
      await db
        .update(users)
        .set({ passwordHash: await hashPassword(body.password) })
        .where(eq(users.id, user.id));
    }

    const ctx = signInDid(deviceContext(req, body), reply);
    await carryLegacyBan(ctx.hw, ctx.fp, ctx.did, ctx.payload?.lg);
    await db
      .update(users)
      .set({ lastIp: realClientIp(req), lastFingerprint: ctx.fp || user.lastFingerprint })
      .where(eq(users.id, user.id));
    await recordIdentity(user.id, ctx);
    await recordIp(user.id, realClientIp(req));
    if (pass) checks()?.claim(pass, user.id);
    logAction(user.id, "auth.login");
    afterReply(() => assessLogin(req, { id: user.id, username: user.username }, ctx, "login"));

    const session = await issueSession(reply, user, ctx.did);
    const did = replyDid(ctx);
    return did ? { ...session, did } : session;
    },
  );

  fastify.post("/api/auth/refresh", async (req, reply) => {
    const refreshToken = getRefreshTokenFromRequest(req) || (req.body as { refreshToken?: string } | undefined)?.refreshToken;
    if (!refreshToken) {
      return reply.status(401).send({ error: "Missing refresh token" });
    }

    const session = await findRefreshSession(refreshToken);
    if (!session) {
      clearRefreshCookie(reply);
      return reply.status(401).send({ error: "Invalid or expired refresh token" });
    }

    const [user] = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        badges: users.badges,
      })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    if (!user) {
      clearRefreshCookie(reply);
      return reply.status(404).send({ error: "User not found" });
    }

    const newRefreshToken = createRefreshToken();
    await db
      .update(sessions)
      .set({ tokenHash: hashToken(newRefreshToken), expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString() })
      .where(eq(sessions.tokenHash, hashToken(refreshToken)));

    setRefreshCookie(reply, newRefreshToken);

    return {
      token: createAccessToken(user.id, user.username, sessionDid(req, user.id)),
      user: {
        id: user.id,
        username: user.username,
        display: user.display,
        pfp: user.pfp,
        // Effective badges — see issueSession. A token refresh must not
        // downgrade a subscriber's client-side view of their own Plus status.
        badges: await getEffectiveBadges(user),
      },
    };
  });

  fastify.post("/api/auth/logout", async (req, reply) => {
    const refreshToken = getRefreshTokenFromRequest(req) || (req.body as { refreshToken?: string } | undefined)?.refreshToken;
    if (refreshToken) {
      await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(refreshToken)));
    }

    clearRefreshCookie(reply);
    return { success: true };
  });

  fastify.post("/api/auth/delete", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { password } = (req.body as { password?: string }) ?? {};
    const [row] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (!row || !password || !(await verifyPassword(password, row.passwordHash))) {
      return reply.status(403).send({ error: "Incorrect password" });
    }
    // Held for 7 days so staff can still act on the account; the person is
    // signed out and out of voice from now (see lib/accountDeletion.ts).
    await requestAccountDeletion(user);
    clearRefreshCookie(reply);
    return { success: true };
  });

  // The device the signed-in user is on now. Sign-in records it, but a
  // session lasts a month, and the moderation tables would otherwise learn a
  // device's current fingerprint only when it signed in again. A session
  // from before device ids, on a client that now sends `d`, gets a token that
  // carries one, so chat can check the browser's ban.
  fastify.post(
    "/api/auth/device",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      const body = (req.body as { fingerprint?: unknown; hardware?: unknown; d?: unknown }) ?? {};
      const fingerprint = String(body.fingerprint ?? "").trim();
      const hardware = String(body.hardware ?? "").trim();
      if (fingerprint.length > MAX_FINGERPRINT_LENGTH || hardware.length > MAX_FINGERPRINT_LENGTH)
        return reply.status(400).send({ error: "Invalid fingerprint" });
      const found = deviceContext(req, body);
      if (!found.fp && !found.payload) return reply.status(400).send({ error: "Invalid fingerprint" });
      const ctx = signInDid(found, reply);
      await carryLegacyBan(ctx.hw, ctx.fp, ctx.did, ctx.payload?.lg);
      if (ctx.fp) await db.update(users).set({ lastFingerprint: ctx.fp }).where(eq(users.id, me.id));
      await recordIdentity(me.id, ctx);
      afterReply(() => assessLogin(req, { id: me.id, username: me.username }, ctx, "device"));
      const current = getTokenFromHeader(req.headers.authorization as string | undefined);
      const token = ctx.did && !tokenDid(current) ? createAccessToken(me.id, me.username, ctx.did) : undefined;
      const did = replyDid(ctx);
      return reply.send({ ok: true, success: true, ...(did ? { did } : {}), ...(token ? { token } : {}) });
    },
  );

  fastify.get("/api/auth/me", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    const viewing = !!viewAsClaims(getTokenFromHeader(req.headers.authorization as string | undefined));
    if (user) {
      // Logins are rare with long-lived tokens; a visit is when the network
      // history actually moves. A view-as visit is the owner's address.
      if (!viewing) void recordIp(user.id, realClientIp(req));
      const [verified] = await db
        .select({ at: users.emailVerifiedAt, terms: users.termsVersion })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      return {
        user: {
          ...user,
          emailVerified: !!verified?.at,
          // Never in a view-as window: the owner isn't the one who can agree.
          termsRequired: !viewing && needsTerms(verified?.terms, user.badges),
          banner: user.banner || "",
          // Effective badges include the synthetic PLUS chip when a
          // day-pass is active, so client-side Plus checks work for
          // pass-holders (not just permanently-badged users).
          badges: await getEffectiveBadges(user),
        },
      };
    }

    // The refresh cookie in a view-as window is the owner's, and answering
    // from it would turn the window into their own session.
    if (viewing) return reply.status(401).send({ error: "Session expired" });
    const refreshToken = getRefreshTokenFromRequest(req);
    if (!refreshToken) {
      return reply.status(401).send({ error: "Missing or invalid session" });
    }

    const session = await findRefreshSession(refreshToken);
    if (!session) {
      clearRefreshCookie(reply);
      return reply.status(401).send({ error: "Session expired" });
    }

    // Must mirror the column set in getUserFromTokenString: this branch runs
    // whenever the access token is stale (i.e. on a page reload), and the
    // client spreads whatever comes back straight into its user object. Any
    // column missing here reads as "unset" on the profile page — which is how
    // saved card gradients and username styles were reverting to defaults.
    const [freshUser] = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        banner: users.banner,
        bio: users.bio,
      pronouns: users.pronouns,
        badges: users.badges,
        email: users.email,
        accountNumber: users.accountNumber,
        profileViews: users.profileViews,
        plusUntil: users.plusUntil,
        cardGradient: users.cardGradient,
        usernameStyle: users.usernameStyle,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
        termsVersion: users.termsVersion,
      })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    if (!freshUser) {
      clearRefreshCookie(reply);
      return reply.status(404).send({ error: "User not found" });
    }

    const { termsVersion, ...profile } = freshUser;
    const accessToken = createAccessToken(freshUser.id, freshUser.username, sessionDid(req, freshUser.id));
    const newRefreshToken = createRefreshToken();
    await db
      .update(sessions)
      .set({ tokenHash: hashToken(newRefreshToken), expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString() })
      .where(eq(sessions.tokenHash, hashToken(refreshToken)));

    setRefreshCookie(reply, newRefreshToken);

    return {
      token: accessToken,
      user: {
        ...profile,
        termsRequired: needsTerms(termsVersion, freshUser.badges),
        banner: freshUser.banner || "",
        // Same synthetic-PLUS treatment as the access-token branch above,
        // otherwise a day-pass holder loses Plus on every reload and the
        // Plus-gated editors hide themselves behind the upsell.
        badges: await getEffectiveBadges(freshUser),
      },
    };
  });

  // Keeps the first acceptance of a version: the arbitration opt-out runs 30
  // days from it, so a second tab answering the same prompt must not restart it.
  fastify.post(
    "/api/auth/accept-terms",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      await db
        .update(users)
        .set({ termsVersion: TERMS_VERSION, termsAcceptedAt: new Date().toISOString() })
        .where(and(eq(users.id, me.id), sql`${users.termsVersion} IS NOT ${TERMS_VERSION}`));
      return reply.send({ ok: true });
    },
  );

  // Set / clear email on the current account. Requires the current password
  // to prevent silent takeovers via a stolen session token.
  fastify.post(
    "/api/auth/email",
    { config: { rateLimit: { max: 5, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { email, password } = (req.body ?? {}) as {
        email?: string | null;
        password?: string;
      };
      const [row] = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, me.id))
        .limit(1);
      if (!row || !password || !(await verifyPassword(password, row.passwordHash))) {
        return reply.status(403).send({ error: "Incorrect password" });
      }
      const clean = typeof email === "string" ? email.trim().toLowerCase() : "";
      if (clean && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
        return reply.status(400).send({ error: "Invalid email" });
      }
      await db
        .update(users)
        .set({
          email: clean || null,
          emailVerifiedAt: null,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(users.id, me.id));
      invalidateUser(me.id);
      return { ok: true, email: clean || null };
    },
  );

  // Mails a link that proves the account's email is the person's. Only the
  // token's hash is stored.
  fastify.post(
    "/api/auth/verify-email/send",
    { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      const { brand } = (req.body ?? {}) as { brand?: unknown };
      const [row] = await db
        .select({ email: users.email, verifiedAt: users.emailVerifiedAt, username: users.username })
        .from(users)
        .where(eq(users.id, me.id))
        .limit(1);
      if (!row?.email) return reply.status(400).send({ error: "Add an email first" });
      if (row.verifiedAt) return reply.status(400).send({ error: "Email already verified" });
      if (!takeVerifySend(me.id)) {
        return reply.status(429).send({ error: "Too many verification emails. Try again later." });
      }
      const { token, tokenHash } = newVerifyToken();
      const now = new Date().toISOString();
      await db.insert(emailVerifications).values({
        tokenHash,
        userId: me.id,
        email: row.email,
        expiresAt: verifyExpiry(),
        usedAt: null,
        createdAt: now,
      });
      const { sendMail, resetMailFor } = await import("../lib/mail");
      // Host from server settings, never the request (see /api/auth/request-reset).
      const site = resetMailFor(brand === "fern");
      const link = `${site.appUrl.replace(/\/+$/, "")}/verify-email?token=${encodeURIComponent(token)}`;
      const sent = await sendMail({
        to: row.email,
        from: site.from,
        subject: `Verify your ${site.name} email`,
        text: `Hi @${row.username},\n\nUse this link to verify your email (valid for ${EMAIL_VERIFY_TTL_HOURS} hours):\n\n${link}\n\nIf you didn't ask for this, ignore this email.`,
        html: `<p>Hi @${row.username},</p><p>Use this link to verify your email (valid for ${EMAIL_VERIFY_TTL_HOURS} hours):</p><p><a href="${link}">${link}</a></p><p>If you didn't ask for this, ignore this email.</p>`,
      });
      if (!sent.ok) {
        refundVerifySend(me.id);
        await db.delete(emailVerifications).where(eq(emailVerifications.tokenHash, tokenHash));
        return reply.status(502).send({ error: "Couldn't send the email. Try again later." });
      }
      return { ok: true };
    },
  );

  fastify.post(
    "/api/auth/verify-email/confirm",
    { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      const { token } = (req.body ?? {}) as { token?: unknown };
      const raw = String(token ?? "").trim();
      if (!raw || raw.length > 256) return reply.status(400).send({ error: "Invalid or expired link" });
      const tokenHash = hashToken(raw);
      const [row] = await db
        .select()
        .from(emailVerifications)
        .where(and(eq(emailVerifications.tokenHash, tokenHash), eq(emailVerifications.userId, me.id)))
        .limit(1);
      const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, me.id)).limit(1);
      // The email must still be the one the link was sent to: changing it
      // after asking must not verify the new address.
      if (!row || !isVerifyLive(row) || !u?.email || u.email !== row.email) {
        return reply.status(400).send({ error: "Invalid or expired link" });
      }
      // Emails aren't unique, so without this one mailbox verifies any number
      // of accounts and farms the easier trust path.
      const [taken] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            ne(users.id, me.id),
            isNotNull(users.emailVerifiedAt),
            sql`lower(${users.email}) = lower(${u.email})`,
          ),
        )
        .limit(1);
      if (taken)
        return reply.status(409).send({ error: "That email is already verified on another account." });
      const now = new Date().toISOString();
      // The guarded update is what makes it single-use under two racing requests.
      const claimed = await db
        .update(emailVerifications)
        .set({ usedAt: now })
        .where(and(eq(emailVerifications.tokenHash, tokenHash), isNull(emailVerifications.usedAt)))
        .returning({ tokenHash: emailVerifications.tokenHash });
      if (claimed.length === 0) return reply.status(400).send({ error: "Invalid or expired link" });
      await db
        .update(users)
        .set({ emailVerifiedAt: now, updatedAt: now })
        .where(eq(users.id, me.id));
      await db
        .update(emailVerifications)
        .set({ usedAt: now })
        .where(
          and(
            eq(emailVerifications.userId, me.id),
            isNull(emailVerifications.usedAt),
            ne(emailVerifications.tokenHash, tokenHash),
          ),
        );
      invalidateUser(me.id);
      invalidateTrust(me.id);
      return { ok: true };
    },
  );

  // Public: send a reset link if the account exists. Always returns success
  // so we don't leak account/email existence.
  fastify.post(
    "/api/auth/request-reset",
    { config: { rateLimit: { max: 3, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const { identifier, brand } = (req.body ?? {}) as { identifier?: unknown; brand?: unknown };
      const id = String(identifier ?? "").trim();
      if (!id) return reply.status(400).send({ error: "Missing identifier" });
      if (id.length > MAX_RESET_IDENTIFIER) return reply.status(400).send({ error: "Identifier too long" });
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id);
      const [row] = looksLikeEmail
        ? await db
            .select({ id: users.id, email: users.email, username: users.username })
            .from(users)
            .where(eq(users.email, id.toLowerCase()))
            .limit(1)
        : await db
            .select({ id: users.id, email: users.email, username: users.username })
            .from(users)
            .where(eq(users.username, id))
            .limit(1);
      if (!row?.email) {
        // Anti-enumeration: same success shape whether the account exists /
        // has an email or not.
        return { ok: true };
      }
      const token = createRefreshToken().slice(0, 48);
      const tokenHash = hashToken(token);
      const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
      await db
        .update(users)
        .set({
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: expiresAt,
        })
        .where(eq(users.id, row.id));

      const { sendMail, resetMailFor } = await import("../lib/mail");
      // The server can't tell the two sites apart by Origin (their CDN builds
      // share origins), so the client says which one asked. Anything but an
      // exact "fern" is Cherri. The link's host comes from the server's own
      // settings and never from the request: a reset link built from a header
      // the asker controls is a phishing mail we send for them.
      const site = resetMailFor(brand === "fern");
      const link = `${site.appUrl.replace(/\/+$/, "")}/reset?token=${encodeURIComponent(token)}`;
      await sendMail({
        to: row.email,
        from: site.from,
        subject: `Reset your ${site.name} password`,
        text: `Hi @${row.username},\n\nUse this link to set a new password (valid for 30 minutes):\n\n${link}\n\nIf you didn't request this, ignore this email — your account stays as-is.`,
        html: `<p>Hi @${row.username},</p><p>Use this link to set a new password (valid for 30 minutes):</p><p><a href="${link}">${link}</a></p><p>If you didn't request this, ignore this email.</p>`,
      });
      return { ok: true };
    },
  );

  fastify.post(
    "/api/auth/reset",
    { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
    async (req, reply) => {
      const { token, password } = (req.body ?? {}) as {
        token?: string;
        password?: string;
      };
      if (!token || !password) return reply.status(400).send({ error: "Missing fields" });
      if (password.length < 8)
        return reply.status(400).send({ error: "Password must be at least 8 characters" });
      const [row] = await db
        .select({
          id: users.id,
          username: users.username,
          expiresAt: users.passwordResetExpiresAt,
        })
        .from(users)
        .where(eq(users.passwordResetTokenHash, hashToken(token)))
        .limit(1);
      if (!row) return reply.status(400).send({ error: "Invalid or expired token" });
      if (!row.expiresAt || new Date(row.expiresAt).getTime() < Date.now()) {
        return reply.status(400).send({ error: "Invalid or expired token" });
      }
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(password),
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(users.id, row.id));
      // Invalidate all existing sessions so a stolen session can't ride
      // through the reset.
      await revokeAllSessions(row.id);
      return { ok: true };
    },
  );
}
