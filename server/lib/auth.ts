import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "crypto";
import { promisify } from "util";
import { FastifyReply, FastifyRequest } from "fastify";
import { db } from "../data/db";
import { sessions, users } from "../data/schema";
import { eq } from "drizzle-orm";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  USERNAME_REGEX,
} from "../config/constants";
import { LruCache, invalidateUser } from "./userCache";

const isProduction = process.env.MODE === "PROD";

/**
 * Session tokens are HMAC'd with this. A checked-in fallback would mean anyone
 * who can read the repo can forge a token for any account, so production
 * refuses to boot without a real value rather than silently accepting one.
 */
export function requireSecret(name: "JWT_SECRET" | "COOKIE_SECRET", devFallback: string) {
  const value = process.env[name];
  if (value) return value;
  if (isProduction) {
    throw new Error(
      `${name} is not set. Refusing to start in MODE=PROD with a known ` +
        `fallback secret. Generate one with: openssl rand -hex 32`,
    );
  }
  console.warn(`[auth] ${name} is not set - using an insecure development fallback.`);
  return devFallback;
}

const JWT_SECRET = requireSecret("JWT_SECRET", "cherri_jwt_secret_placeholder");
const REFRESH_TOKEN_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

const ACCESS_TOKEN_TTL_SECONDS = REFRESH_TOKEN_TTL_SECONDS;

function base64url(value: Buffer | string) {
  const encoded = typeof value === "string" ? Buffer.from(value) : value;
  return encoded
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function signJwt(
  payload: Record<string, unknown>,
  expiresInSeconds = ACCESS_TOKEN_TTL_SECONDS,
) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64url(
    JSON.stringify({ ...payload, iat: now, exp: now + expiresInSeconds }),
  );
  const signature = createHmac("sha256", JWT_SECRET)
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${base64url(signature)}`;
}

type JwtPayload = {
  sub: string;
  iat: number;
  exp: number;
  username: string;
  did?: unknown;
  va?: unknown;
};

// One request checks its token two to four times (the rate limiter's key, the
// session, the activity log, view-as), and each check was an HMAC, five
// buffers and a JSON.parse. Only a token whose signature passed is kept, and
// expiry is still judged on every call, so a hit can never admit a token a
// fresh check would refuse. Revocation is not decided here: that is the user
// row's tokensValidAfter, checked by getUserFromTokenString as before.
export const VERIFIED_TOKENS_MAX = 10_000;
const verifiedTokens = new Map<string, JwtPayload>();

function signedPayload(token: string): JwtPayload | null {
  const hit = verifiedTokens.get(token);
  if (hit) return hit;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = base64url(
    createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest(),
  );
  const safeSignature = Buffer.from(signature, "utf8");
  const safeExpected = Buffer.from(expected, "utf8");
  if (safeSignature.length !== safeExpected.length) return null;
  if (!timingSafeEqual(safeSignature, safeExpected)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(body, "base64").toString("utf8"),
    ) as JwtPayload;
    if (verifiedTokens.size >= VERIFIED_TOKENS_MAX) verifiedTokens.clear();
    verifiedTokens.set(token, payload);
    return payload;
  } catch {
    return null;
  }
}

// allowExpired is for reading a claim out of a token we signed, never for
// letting anyone in with it.
function verifyJwt(token: string, allowExpired = false) {
  const payload = signedPayload(token);
  if (!payload) return null;
  if (!allowExpired && (typeof payload.exp !== "number" || Date.now() / 1000 > payload.exp)) {
    return null;
  }
  return payload;
}

// Async on purpose. scryptSync and Bun.password.verifySync run on the calling
// thread, so every login, register and password change stalled every socket
// and timer in the process for the length of a hash (17 ms for scrypt and
// 43 ms for a v2 bcrypt hash on a dev laptop, more on the server). The async
// forms run on the thread pool and stall the loop for under 3 ms.
//
// Every caller has to await. An un-awaited verifyPassword() is a Promise,
// which is truthy, so `!verifyPassword(...)` would let any password through.
const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString("hex")}`;
}

/** bcrypt, as written by cherri-v2 (Bun.password.hash, cost 10). */
const BCRYPT_RE = /^\$2[aby]?\$/;

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  // Accounts migrated from cherri-v2 carry bcrypt hashes. Without this they
  // fall through to the plaintext-compare branch below, which can never match
  // a bcrypt string — every migrated user would be locked out of an account
  // whose password is actually correct. The login route re-hashes to scrypt on
  // the next successful sign-in (its isLegacyPassword check keys off the same
  // absence of a colon), so this path drains itself over time.
  if (BCRYPT_RE.test(storedHash)) {
    try {
      return await Bun.password.verify(password, storedHash);
    } catch {
      return false;
    }
  }

  const [salt, hash] = storedHash.split(":");
  if (!salt || !hash) {
    const provided = Buffer.from(password, "utf8");
    const stored = Buffer.from(storedHash, "utf8");
    if (provided.length !== stored.length) return false;
    return timingSafeEqual(provided, stored);
  }
  const derived = await scryptAsync(password, salt, 64);
  const derivedHex = derived.toString("hex");
  return timingSafeEqual(
    Buffer.from(hash, "hex"),
    Buffer.from(derivedHex, "hex"),
  );
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** `did` is the raw device id the session signed in on; tokens from before
 * it existed have none, which reads as null. */
export function createAccessToken(userId: string, username: string, did?: string | null) {
  return signJwt(isDid(did) ? { sub: userId, username, did } : { sub: userId, username });
}

/** The device id a token we signed carries, or null. Expiry is ignored: a
 * refresh carries the claim over from the token it replaces. With `sub`,
 * only a token of that account counts: a refresh must not take its device id
 * from whatever other account's token the request happens to carry. */
export function tokenDid(token: string | null | undefined, sub?: string): string | null {
  if (!token) return null;
  const payload = verifyJwt(token, true);
  if (!payload || (sub !== undefined && payload.sub !== sub)) return null;
  return isDid(payload.did) ? payload.did : null;
}

// Device ids are UUIDv7 so their age is in the id. v7 only: the same signer
// signs the presence visitor ids, which are v4, and the version digit is what
// keeps a visitor token from passing as a device id.
const DID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Own-domain builds also keep the signed id in this cookie (Path=/api).
export const DID_COOKIE = "cherri_dev";
export const MAX_DID_TOKEN_LENGTH = 200;

export function isDid(value: unknown): value is string {
  return typeof value === "string" && DID_RE.test(value);
}

/** A new device id and the signed token the client keeps. Signed so a client
 * can never claim someone else's id: a ban on an id it picked would land on
 * that person's browser. */
export function mintDid(reply: FastifyReply): { id: string; token: string } {
  const id = Bun.randomUUIDv7();
  return { id, token: reply.signCookie(id) };
}

/** The device id inside one signed token, or null. */
export function didFromToken(req: FastifyRequest, token: unknown): string | null {
  if (typeof token !== "string" || !token || token.length > MAX_DID_TOKEN_LENGTH) return null;
  try {
    const result = req.unsignCookie(token);
    return result.valid && isDid(result.value) ? result.value : null;
  } catch {
    return null;
  }
}

/** The device id from a body token, else from the cookie, or null. */
export function readDid(req: FastifyRequest, bodyToken?: unknown): string | null {
  return (
    didFromToken(req, bodyToken) ??
    didFromToken(req, (req.cookies as Record<string, string | undefined> | undefined)?.[DID_COOKIE])
  );
}

/** How long ago a device id was minted, from the v7 timestamp in its first
 * 48 bits; null for anything that is not one. */
export function didAgeMs(id: string, now = Date.now()): number | null {
  if (!isDid(id)) return null;
  return Math.max(0, now - parseInt(id.slice(0, 8) + id.slice(9, 13), 16));
}

// An owner signed in as someone else, in a window of its own: an hour long,
// and marked with who asked for it, for the few calls viewAsRefused below
// turns away and for /api/auth/me.
export const VIEW_AS_TTL_SECONDS = 60 * 60;

export function createViewAsToken(userId: string, username: string, viewerId: string) {
  return signJwt({ sub: userId, username, va: viewerId }, VIEW_AS_TTL_SECONDS);
}

/** The owner a view-as token was made for and the account it signs in to,
 * or null for any other token. Expiry is ignored: an expired one still must
 * not be answered from the refresh cookie, which in that window is the
 * owner's own. */
export function viewAsClaims(token: string | null | undefined): { owner: string; user: string } | null {
  if (!token) return null;
  const payload = verifyJwt(token, true);
  const va = payload?.va;
  return typeof va === "string" && va ? { owner: va, user: payload!.sub } : null;
}

// Calls that act on the browser the window runs in, which is the owner's,
// rather than on the account. The device call would file the owner's device
// under them for alt and ban matching, push would send their notifications to
// the owner's browser, and the rest work on the refresh cookie, which in that
// window is the owner's own session. Accepting the terms is here for another
// reason: it is the one thing on the account only the person can do.
const VIEW_AS_REFUSED = new Set([
  "/api/auth/device",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/delete",
  "/api/push/subscribe",
  "/api/auth/accept-terms",
  // The browser in a view-as window is the owner's, not the account's.
  "/api/check/start",
  "/api/check/finish",
  "/api/check/s",
  "/api/check/f",
  "/api/t/s",
  "/api/t/f",
]);

/** Whether a request made with a view-as token has to be refused. */
export function viewAsRefused(req: { url: string; headers: { authorization?: string } }): boolean {
  if (!VIEW_AS_REFUSED.has(req.url.split("?")[0])) return false;
  return !!viewAsClaims(getTokenFromHeader(req.headers.authorization));
}

/** The Terms of Service accounts have to have agreed to: TERMS_UPDATED in
 * src/components/Legal.tsx, which a test holds this to. Moving it asks everyone
 * to agree again the next time they open the site. */
export const TERMS_VERSION = "2 November 2026";

/** Whether to ask this account to agree. A banned account is not asked: its
 * token is refused, so it could not send the answer, and the prompt would stand
 * in front of its ban screen and appeal. It is asked once the ban lifts. */
export function needsTerms(acceptedVersion: string | null | undefined, badges: string): boolean {
  return acceptedVersion !== TERMS_VERSION && !/"BANNED"/i.test(badges);
}

// What an <audio> element sends in place of a session, to the routes in
// routes/music.ts that hand out audio: it cannot set the Authorization header
// and is not sent cookies, so this goes in the URL. A URL ends up in access
// logs and history, which is why it is not a session token and can never
// pass for one: it is signed with a key of its own (derived from the session
// secret, so every process agrees on it with nothing shared but the env) and
// has two parts where a session token has three. verifyJwt refuses it on
// either count, and verifyPlayTicket refuses a session token the same way.
const PLAY_TICKET_KEY = createHmac("sha256", JWT_SECRET).update("music-play-ticket-v1").digest();
/** Signs the browser check's challenges and passes (lib/check.ts). Derived,
 * like the ticket key, so every process agrees on it. */
export const CHECK_SECRET = createHmac("sha256", JWT_SECRET).update("browser-check-v1").digest("hex");
const SITE_PROOF_KEY = createHmac("sha256", JWT_SECRET).update("site-proof-v1").digest();
/** What `GET /api/site/proof?n=` answers: something only this backend can
 * say about a nonce, so the link rule can tell a domain that fronts it. */
export function siteProof(nonce: string): string {
  return createHmac("sha256", SITE_PROOF_KEY).update(nonce).digest("hex");
}
export const PLAY_TICKET_TTL_SECONDS = 6 * 60 * 60;
export const MAX_PLAY_TICKET_LENGTH = 200;

function playTicketSignature(body: string) {
  return base64url(createHmac("sha256", PLAY_TICKET_KEY).update(body).digest());
}

export function createPlayTicket(userId: string, ttlSeconds = PLAY_TICKET_TTL_SECONDS) {
  const body = base64url(`${Math.floor(Date.now() / 1000) + ttlSeconds}:${userId}`);
  return `${body}.${playTicketSignature(body)}`;
}

/** The user id a play ticket was made for, or null. Signature and expiry
 * only, no database: every Range request of every listener comes through
 * here, on whichever process is serving music. */
// ponytail: so a ticket outlives a sign-out or a ban until it expires, six
// hours at most. Check tokensValidAfter and the ban through the user cache
// here if that window ever matters.
export function verifyPlayTicket(ticket: unknown): string | null {
  if (typeof ticket !== "string" || ticket.length > MAX_PLAY_TICKET_LENGTH) return null;
  const parts = ticket.split(".");
  if (parts.length !== 2) return null;
  const given = Buffer.from(parts[1], "utf8");
  const expected = Buffer.from(playTicketSignature(parts[0]), "utf8");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const body = Buffer.from(parts[0], "base64url").toString("utf8");
  const at = body.indexOf(":");
  const expires = Number(body.slice(0, at));
  if (at < 1 || !Number.isFinite(expires) || Date.now() / 1000 > expires) return null;
  return body.slice(at + 1) || null;
}

export function createRefreshToken() {
  return randomBytes(48).toString("hex");
}

/**
 * The user id inside a valid access token, or null. Signature and expiry
 * only — no database — so the rate limiter can key by user without a query.
 */
export function tokenSubject(token: string | null | undefined): string | null {
  if (!token) return null;
  return verifyJwt(token)?.sub ?? null;
}

export function getTokenFromHeader(authHeader?: string) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  return authHeader.slice(7).trim();
}

export function validateUsername(username: string) {
  return USERNAME_REGEX.test(username);
}

// Every path that stores a username goes through this. The column compares
// case-insensitively, so "Bob" and "bob" were already one account, but the row
// kept whichever spelling was typed and that is what every profile link and
// mention showed.
export function normalizeUsername(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

// The row every authenticated request starts with. Cached per user id for a
// minute; every write path that touches these columns calls invalidateUser().
type SessionRow = NonNullable<Awaited<ReturnType<typeof loadSessionUser>>>;
const userRowCache = new LruCache<SessionRow>("users");

export async function getUserFromTokenString(
  token: string | null | undefined,
) {
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload) return null;
  const hit = userRowCache.get(payload.sub);
  const row = hit ?? (await loadSessionUser(payload.sub));
  if (!row) return null;
  if (!hit) userRowCache.set(payload.sub, row);
  // Same-second tokens are refused too, so a refresh racing the revoke can't
  // mint one that survives it. A missing iat fails closed. The one token a
  // password change was made with is let through (see revokeAllSessions); it
  // is hashed only here, on a path a current token never takes.
  if (
    !(payload.iat > row.tokensValidAfter) &&
    !(row.keptTokenHash && hashToken(token) === row.keptTokenHash)
  )
    return null;
  // A view-as token still opens a banned account: that is often the one an
  // owner needs to look at.
  if (/"BANNED"/i.test(row.user.badges) && !payload.va) return null;
  return row.user;
}

async function loadSessionUser(id: string) {
  const [user] = await db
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
      tokensValidAfter: users.tokensValidAfter,
      keptTokenHash: users.keptTokenHash,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!user) return null;
  // Kept beside the user, not on it: routes spread the user into responses.
  const { tokensValidAfter, keptTokenHash, ...rest } = user;
  return { user: rest, tokensValidAfter, keptTokenHash };
}

/**
 * Signs a user out everywhere: their refresh sessions and every access
 * token issued so far.
 *
 * `keepToken` is the one access token left working, for a password change:
 * the device it was made on holds nothing else (the web client never calls
 * /api/auth/refresh), so without it the person changing their password would
 * be signed out by doing so. Tokens carry no id, so the exception is stored
 * as a hash of the whole token. Every call without it clears the exception,
 * which is what makes a later kick or reset reach that device too.
 */
export async function revokeAllSessions(userId: string, keepToken: string | null = null) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db
    .update(users)
    .set({
      tokensValidAfter: Math.floor(Date.now() / 1000),
      keptTokenHash: keepToken ? hashToken(keepToken) : null,
    })
    .where(eq(users.id, userId));
  invalidateUser(userId);
}

export async function getUserFromAccessToken(req: FastifyRequest) {
  return getUserFromTokenString(
    getTokenFromHeader(req.headers.authorization as string | undefined),
  );
}

export async function findRefreshSession(token: string) {
  const sessionHash = hashToken(token);
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, sessionHash))
    .limit(1);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() < Date.now()) return null;
  return session;
}

export async function renewRefreshSession(
  reply: FastifyReply,
  currentSessionId: string,
) {
  const refreshToken = createRefreshToken();
  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db
    .update(sessions)
    .set({ tokenHash, expiresAt })
    .where(eq(sessions.tokenHash, currentSessionId));
  reply.setCookie(SESSION_COOKIE_NAME, refreshToken, {
    path: "/",
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "strict" : "lax",
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  });
  return refreshToken;
}

export function setRefreshCookie(reply: FastifyReply, refreshToken: string) {
  return reply.setCookie(SESSION_COOKIE_NAME, refreshToken, {
    path: "/",
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "strict" : "lax",
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  });
}

export function clearRefreshCookie(reply: FastifyReply) {
  return reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
}

export function getRefreshTokenFromRequest(req: FastifyRequest) {
  return (
    (req.cookies as Record<string, string> | undefined)?.[
      SESSION_COOKIE_NAME
    ] ?? null
  );
}
