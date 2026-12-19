import { expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { hardwareBans, users } from "../data/schema";
import { createAccessToken } from "./auth";
import { chatBlockFor, checkChatAccess, checkChatTimeout } from "./chatAccess";
import { upsertHardwareBan } from "./hardwareBans";

// Real rows in the dev database, removed in `finally` so a failed assertion
// leaves nothing behind.
test("checkChatTimeout reports only a timeout that is still running", async () => {
  const id = `chat-access-test-${randomBytes(4).toString("hex")}`;
  const now = new Date().toISOString();
  await db.insert(users).values({
    id,
    username: `ca_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Chat Access Test",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  try {
    expect(await checkChatTimeout(id)).toBeNull();

    const past = new Date(Date.now() - 60_000).toISOString();
    await db.update(users).set({ chatMutedUntil: past, muteReason: "spam" }).where(eq(users.id, id));
    expect(await checkChatTimeout(id)).toBeNull();

    const future = new Date(Date.now() + 60_000).toISOString();
    await db.update(users).set({ chatMutedUntil: future }).where(eq(users.id, id));
    expect(await checkChatTimeout(id)).toEqual({ until: future, reason: "spam" });
  } finally {
    await db.delete(users).where(eq(users.id, id));
  }
});

test("an excluded account is not kept out by a ban on its device", async () => {
  const id = `chat-access-test-${randomBytes(4).toString("hex")}`;
  const fingerprint = `ca-device-${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  await db.insert(users).values({
    id,
    username: `ca_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Chat Access Test",
    pfp: "",
    badges: "[]",
    lastFingerprint: fingerprint,
    createdAt: now,
    updatedAt: now,
  });
  try {
    await upsertHardwareBan({ fingerprint, reason: "shared laptop", bannedBy: "test", expiresAt: null });
    expect((await checkChatAccess(id, {} as never))?.reason).toBe("shared laptop");

    await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, id));
    expect(await checkChatAccess(id, {} as never)).toBeNull();

    // Their own account ban still applies.
    const future = new Date(Date.now() + 60_000).toISOString();
    await db.update(users).set({ chatBannedUntil: future, banReason: "own ban" }).where(eq(users.id, id));
    expect((await checkChatAccess(id, {} as never))?.reason).toBe("own ban");
  } finally {
    await db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, fingerprint));
    await db.delete(users).where(eq(users.id, id));
  }
});

test("a ban on the device id in the session's token blocks, unless the account is exempt", async () => {
  const id = `chat-access-test-${randomBytes(4).toString("hex")}`;
  const username = `ca_${randomBytes(6).toString("hex")}`;
  const did = Bun.randomUUIDv7();
  const now = new Date().toISOString();
  await db.insert(users).values({ id, username, passwordHash: "unused", display: "Chat Access Test", pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  const req = (token: string) => ({ headers: { authorization: `Bearer ${token}` } }) as never;
  try {
    await upsertHardwareBan({ fingerprint: `did:${did}`, reason: "banned browser", bannedBy: "test", expiresAt: null });
    expect((await checkChatAccess(id, req(createAccessToken(id, username, did))))?.reason).toBe("banned browser");
    // Another browser, or a token from before device ids, is not this one.
    expect(await checkChatAccess(id, req(createAccessToken(id, username, Bun.randomUUIDv7())))).toBeNull();
    expect(await checkChatAccess(id, req(createAccessToken(id, username)))).toBeNull();
    // A claim in a token this server did not sign counts for nothing.
    const forged = createAccessToken(id, username, did).replace(/\.[^.]+$/, ".forged");
    expect(await checkChatAccess(id, req(forged))).toBeNull();

    await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, id));
    expect(await checkChatAccess(id, req(createAccessToken(id, username, did)))).toBeNull();
  } finally {
    await db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${did}`));
    await db.delete(users).where(eq(users.id, id));
  }
});

// Clients without storage send the bare visitor id, which a fleet of
// identical laptops shares: an automatic ban on it must not keep a stranger
// on one of them out of chat.
test("an automatic ban on a bare hardware hash does not block; a legacy fingerprint's, a hand-placed one or the browser's does", async () => {
  const visitorId = randomBytes(16).toString("hex");
  const legacy = randomBytes(32).toString("hex");
  const did = Bun.randomUUIDv7();
  const keys = [visitorId, legacy, `did:${did}`];
  const on = (lastFingerprint: string) => ({
    chatBannedUntil: null,
    banReason: null,
    banNoAppeal: false,
    lastFingerprint,
    deviceBanExempt: false,
  });
  const auto = (fingerprint: string) =>
    upsertHardwareBan({ fingerprint, reason: "auto", bannedBy: "CherriBot", expiresAt: null, sourceUserId: "someone" });
  try {
    await auto(visitorId);
    await auto(legacy);
    expect(await chatBlockFor(on(visitorId))).toBeNull();
    expect((await chatBlockFor(on(legacy)))?.reason).toBe("auto");

    // The browser in the token still counts behind a hash that does not.
    await auto(`did:${did}`);
    const req = { headers: { authorization: `Bearer ${createAccessToken("x", "x", did)}` } } as never;
    expect((await chatBlockFor(on(visitorId), req))?.reason).toBe("auto");

    await db.update(hardwareBans).set({ sourceUserId: null, reason: "by hand" }).where(eq(hardwareBans.fingerprint, visitorId));
    expect((await chatBlockFor(on(visitorId)))?.reason).toBe("by hand");
  } finally {
    await db.delete(hardwareBans).where(inArray(hardwareBans.fingerprint, keys));
  }
});
