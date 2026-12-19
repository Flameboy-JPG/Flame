import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import { createHmac, randomBytes, randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { db } from "../data/db";
import { users } from "../data/schema";
import {
  MAX_PLAY_TICKET_LENGTH,
  TERMS_VERSION,
  createAccessToken,
  createPlayTicket,
  createViewAsToken,
  didAgeMs,
  getUserFromTokenString,
  hashPassword,
  mintDid,
  needsTerms,
  normalizeUsername,
  readDid,
  revokeAllSessions,
  tokenDid,
  tokenSubject,
  verifyPassword,
  verifyPlayTicket,
  viewAsClaims,
  viewAsRefused,
} from "./auth";
import { invalidateUser } from "./userCache";

describe("normalizeUsername", () => {
  test("lower-cases and trims what sign-up and both renames store", () => {
    expect(normalizeUsername("  BobTheBuilder_9 ")).toBe("bobthebuilder_9");
    expect(normalizeUsername("already_lower")).toBe("already_lower");
  });

  test("turns a missing name into the empty string the callers reject", () => {
    expect(normalizeUsername(undefined)).toBe("");
    expect(normalizeUsername(null)).toBe("");
  });
});

describe("tokenSubject", () => {
  test("returns the user id of a valid token", () => {
    const token = createAccessToken("user-123", "someone");
    expect(tokenSubject(token)).toBe("user-123");
  });

  test("rejects a tampered signature, garbage and nothing", () => {
    const token = createAccessToken("user-123", "someone");
    const [h, b, sig] = token.split(".");
    const flipped = sig.endsWith("A") ? `${sig.slice(0, -1)}B` : `${sig.slice(0, -1)}A`;
    expect(tokenSubject(`${h}.${b}.${flipped}`)).toBeNull();
    expect(tokenSubject("not.a.token")).toBeNull();
    expect(tokenSubject(null)).toBeNull();
    expect(tokenSubject("")).toBeNull();
  });

  // Verified tokens are remembered (auth.ts verifiedTokens); remembering one must
  // not carry its signature to another string or outlive its expiry.
  test("a remembered token still expires and lends nothing to a forgery", () => {
    const token = createAccessToken("user-123", "someone");
    expect(tokenSubject(token)).toBe("user-123");
    const [h, b, sig] = token.split(".");
    const flipped = sig.endsWith("A") ? `${sig.slice(0, -1)}B` : `${sig.slice(0, -1)}A`;
    expect(tokenSubject(`${h}.${b}.${flipped}`)).toBeNull();

    const b64 = (v: object | Buffer) =>
      (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString("base64url");
    const head = b64({ alg: "HS256", typ: "JWT" });
    const body = b64({ sub: "user-9", username: "late", va: "owner-1", iat: 1, exp: 2 });
    const secret = process.env.JWT_SECRET || "cherri_jwt_secret_placeholder";
    const expired = `${head}.${body}.${b64(createHmac("sha256", secret).update(`${head}.${body}`).digest())}`;
    // Read with expiry ignored first, which is what remembers it.
    expect(viewAsClaims(expired)).toEqual({ owner: "owner-1", user: "user-9" });
    expect(tokenSubject(expired)).toBeNull();
  });
});

describe("the terms", () => {
  // What the server records as agreed has to be the text people were shown.
  test("the version is the date on the Terms people read", async () => {
    const legal = await Bun.file(new URL("../../src/components/Legal.tsx", import.meta.url)).text();
    expect(legal).toContain(`export const TERMS_UPDATED = "${TERMS_VERSION}";`);
  });

  test("asks anyone not on the current version, unless they are banned", () => {
    expect(needsTerms(null, "[]")).toBe(true);
    expect(needsTerms("1 January 2020", "[]")).toBe(true);
    expect(needsTerms(TERMS_VERSION, "[]")).toBe(false);
    expect(needsTerms(null, '["BANNED"]')).toBe(false);
  });
});

describe("viewAsRefused", () => {
  const view = createViewAsToken("user-123", "someone", "owner-1");
  const plain = createAccessToken("user-123", "someone");
  const req = (url: string, token: string) => ({ url, headers: { authorization: `Bearer ${token}` } });

  test("names the owner, and only on a view-as token", () => {
    expect(viewAsClaims(view)).toEqual({ owner: "owner-1", user: "user-123" });
    expect(viewAsClaims(plain)).toBeNull();
    expect(tokenSubject(view)).toBe("user-123");
  });

  test("lets the account be used and refuses what acts on the owner's browser", () => {
    expect(viewAsRefused(req("/api/chat/channels/general/messages", view))).toBe(false);
    expect(viewAsRefused(req("/api/saves?origin=x", view))).toBe(false);
    for (const url of ["/api/auth/device", "/api/auth/refresh", "/api/auth/logout", "/api/auth/delete", "/api/push/subscribe?x=1", "/api/auth/accept-terms"])
      expect(viewAsRefused(req(url, view))).toBe(true);
    expect(viewAsRefused(req("/api/auth/logout", plain))).toBe(false);
    expect(viewAsRefused(req("/api/auth/accept-terms", plain))).toBe(false);
    expect(viewAsRefused({ url: "/api/auth/logout", headers: {} })).toBe(false);
  });

  test("a forged view-as claim is not a view-as token", () => {
    const [h, , sig] = plain.split(".");
    const body = Buffer.from(JSON.stringify({ sub: "user-123", va: "owner-1", exp: 9e9 })).toString("base64url");
    expect(viewAsClaims(`${h}.${body}.${sig}`)).toBeNull();
  });
});

// A kick deletes the refresh sessions, but the access token lives as long as
// one, so without this check a client that ignores the kick stays signed in.
// The first lookup caches the row, which is the path a revoke has to reach.
describe("revokeAllSessions", () => {
  test("refuses access tokens issued up to it, cached or not", async () => {
    const id = `auth-test-${randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    await db.insert(users).values({
      id,
      username: `at_${randomBytes(6).toString("hex")}`,
      passwordHash: "unused",
      display: "Auth Test User",
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    });
    try {
      const token = createAccessToken(id, "someone");
      const user = await getUserFromTokenString(token);
      expect(user?.id).toBe(id);
      expect(user).not.toHaveProperty("tokensValidAfter");

      await revokeAllSessions(id);
      expect(await getUserFromTokenString(token)).toBeNull();

      // A sign-in after the kick. Backdated rather than sleeping into the next second.
      await db
        .update(users)
        .set({ tokensValidAfter: Math.floor(Date.now() / 1000) - 1 })
        .where(eq(users.id, id));
      invalidateUser(id);
      expect((await getUserFromTokenString(createAccessToken(id, "someone")))?.id).toBe(id);
    } finally {
      await db.delete(users).where(eq(users.id, id));
      invalidateUser(id);
    }
  });
});

describe("password hashing", () => {
  test("a hash verifies its own password and nothing else", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong horse", hash)).toBe(false);
  });

  test("v2 bcrypt hashes still verify", async () => {
    const bcrypt = Bun.password.hashSync("correct horse", { algorithm: "bcrypt", cost: 4 });
    expect(await verifyPassword("correct horse", bcrypt)).toBe(true);
    expect(await verifyPassword("wrong horse", bcrypt)).toBe(false);
  });

  test("a stored value with no salt is compared as plain text", async () => {
    expect(await verifyPassword("legacy", "legacy")).toBe(true);
    expect(await verifyPassword("legacy!", "legacy")).toBe(false);
  });
});

describe("device ids", () => {
  const app = Fastify();
  let reply: FastifyReply;
  const req = (cookies: Record<string, string> = {}) =>
    ({ unsignCookie: app.unsignCookie, cookies }) as unknown as FastifyRequest;
  beforeAll(async () => {
    await app.register(cookie, { secret: "device-id-test-secret" });
    await app.ready();
    reply = { signCookie: app.signCookie } as unknown as FastifyReply;
  });
  afterAll(() => app.close());

  test("a minted id reads back from its token, the body first, then the cookie", () => {
    const a = mintDid(reply);
    const b = mintDid(reply);
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(a.token.startsWith(`${a.id}.`)).toBe(true);
    expect(readDid(req(), a.token)).toBe(a.id);
    expect(readDid(req({ cherri_dev: b.token }), a.token)).toBe(a.id);
    expect(readDid(req({ cherri_dev: b.token }))).toBe(b.id);
    expect(readDid(req({ cherri_dev: b.token }), "junk")).toBe(b.id);
  });

  test("a tampered, unsigned, v4 or junk token reads as nothing", () => {
    const { id, token } = mintDid(reply);
    const sig = token.slice(id.length + 1);
    const flipped = sig.startsWith("A") ? `B${sig.slice(1)}` : `A${sig.slice(1)}`;
    expect(readDid(req(), `${id}.${flipped}`)).toBeNull();
    // Someone else's id with our signature on another.
    const other = Bun.randomUUIDv7();
    expect(readDid(req(), `${other}.${sig}`)).toBeNull();
    expect(readDid(req(), id)).toBeNull();
    // A presence visitor token is signed by the same key but is a v4 id.
    expect(readDid(req(), app.signCookie(randomUUID()))).toBeNull();
    expect(readDid(req(), 42)).toBeNull();
    expect(readDid(req(), "x".repeat(500))).toBeNull();
    expect(readDid(req())).toBeNull();
  });

  test("didAgeMs reads the v7 time and refuses anything else", () => {
    const now = Date.parse("2026-10-15T12:00:00Z");
    const ms = (now - 90_000).toString(16).padStart(12, "0");
    const id = `${ms.slice(0, 8)}-${ms.slice(8)}-7abc-8def-0123456789ab`;
    expect(didAgeMs(id, now)).toBe(90_000);
    expect(didAgeMs(Bun.randomUUIDv7())).toBeLessThan(1_000);
    expect(didAgeMs(randomUUID())).toBeNull();
    expect(didAgeMs("not-an-id")).toBeNull();
  });

  test("tokenDid reads the claim, from an expired token too, and only from ours", () => {
    const { id } = mintDid(reply);
    expect(tokenDid(createAccessToken("u1", "someone", id))).toBe(id);
    expect(tokenDid(createAccessToken("u1", "someone"))).toBeNull();
    // Read for one account, another account's token says nothing.
    expect(tokenDid(createAccessToken("u1", "someone", id), "u1")).toBe(id);
    expect(tokenDid(createAccessToken("u1", "someone", id), "u2")).toBeNull();
    expect(tokenDid(createAccessToken("u1", "someone", "not-a-did"))).toBeNull();
    expect(tokenSubject(createAccessToken("u1", "someone", id))).toBe("u1");
    expect(tokenDid(null)).toBeNull();
    expect(tokenDid("not.a.token")).toBeNull();

    const b64 = (v: object | Buffer) =>
      (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString("base64url");
    const head = b64({ alg: "HS256", typ: "JWT" });
    const body = b64({ sub: "u1", username: "someone", did: id, iat: 1, exp: 2 });
    const secret = process.env.JWT_SECRET || "cherri_jwt_secret_placeholder";
    const sig = b64(createHmac("sha256", secret).update(`${head}.${body}`).digest());
    expect(tokenSubject(`${head}.${body}.${sig}`)).toBeNull();
    expect(tokenDid(`${head}.${body}.${sig}`)).toBe(id);
    expect(tokenDid(`${head}.${body}.${b64(Buffer.from("forged"))}`)).toBeNull();
  });
});

// A play ticket travels in a URL, so it must be worth nothing as a session,
// and a session token must never be accepted where a ticket is.
describe("play tickets", () => {
  const flip = (sig: string) => (sig.endsWith("A") ? `${sig.slice(0, -1)}B` : `${sig.slice(0, -1)}A`);

  test("name their user until they expire, and nothing altered passes", () => {
    const ticket = createPlayTicket("user-123");
    expect(verifyPlayTicket(ticket)).toBe("user-123");
    expect(verifyPlayTicket(createPlayTicket("user-123", -1))).toBeNull();

    const [body, sig] = ticket.split(".");
    expect(verifyPlayTicket(`${body}.${flip(sig)}`)).toBeNull();
    // Another user's id, or a later expiry, under this ticket's signature.
    expect(verifyPlayTicket(`${createPlayTicket("user-456").split(".")[0]}.${sig}`)).toBeNull();
    expect(verifyPlayTicket(`${createPlayTicket("user-123", 999_999).split(".")[0]}.${sig}`)).toBeNull();
    for (const junk of [null, undefined, "", "a.b", 5, ["x"], `${body}.${sig}.`, "x".repeat(MAX_PLAY_TICKET_LENGTH + 1)])
      expect(verifyPlayTicket(junk)).toBeNull();
  });

  test("a ticket is not a session", async () => {
    const ticket = createPlayTicket("user-123");
    expect(await getUserFromTokenString(ticket)).toBeNull();
    expect(tokenSubject(ticket)).toBeNull();
    expect(tokenDid(ticket)).toBeNull();
    // Its own parts in a session token's three-part shape.
    const [body, sig] = ticket.split(".");
    const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = b64({ alg: "HS256", typ: "JWT" });
    const claims = b64({ sub: "user-123", username: "someone", iat: 1, exp: 9e12 });
    for (const dressed of [`${head}.${body}.${sig}`, `${head}.${claims}.${sig}`, `${body}.${body}.${sig}`]) {
      expect(tokenSubject(dressed)).toBeNull();
      expect(await getUserFromTokenString(dressed)).toBeNull();
    }
  });

  test("a session is not a ticket", () => {
    const token = createAccessToken("user-123", "someone");
    expect(tokenSubject(token)).toBe("user-123");
    expect(verifyPlayTicket(token)).toBeNull();
    const [head, claims, sig] = token.split(".");
    expect(verifyPlayTicket(`${claims}.${sig}`)).toBeNull();
    expect(verifyPlayTicket(`${head}.${sig}`)).toBeNull();
    // A ticket's body signed the way a session token is: the keys differ.
    const body = createPlayTicket("user-123").split(".")[0];
    const secret = process.env.JWT_SECRET || "cherri_jwt_secret_placeholder";
    for (const signed of [body, `${head}.${body}`]) {
      const forged = createHmac("sha256", secret).update(signed).digest("base64url");
      expect(verifyPlayTicket(`${body}.${forged}`)).toBeNull();
    }
  });
});
