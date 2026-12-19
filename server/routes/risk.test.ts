import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import cookie from "@fastify/cookie";
import { createHash, randomBytes, randomUUID } from "crypto";
import { and, count, eq, gte, inArray, or } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import {
  banAppeals,
  blockedSignups,
  chessReviews,
  hardwareBans,
  ipAllowlist,
  ipIntelligenceCache,
  messages,
  riskEvents,
  roles,
  userDevices,
  userIps,
  userRoles,
  users,
} from "../data/schema";
import { runMigrations } from "../db/migrate";
import * as auditLog from "../lib/auditLog";
import { createAccessToken } from "../lib/auth";
import * as modNotices from "../lib/modNotices";
import { PERMISSIONS } from "../lib/permissions";
import { maskKey, maskRef } from "../lib/riskView";
import { invalidateUser } from "../lib/userCache";
import { moderationRoutes } from "./moderation";
import { riskRoutes } from "./risk";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const now = new Date().toISOString();
const octet = 1 + (parseInt(tag.slice(0, 2), 16) % 250);
const RAW_IP = `203.0.113.${octet}`;
const RAW_IP6 = `2001:db8:${tag.slice(0, 4)}:1::7`;
const ALLOW_IP = `198.51.100.${octet}`;
const RAW_DID = Bun.randomUUIDv7();
const RAW_HW = `rthw${tag}`;
const RAW_FP = createHash("sha256").update(tag).digest("hex");
const CROWDED_HW = `rtcrowd${tag}`;
const UNDO_DID = Bun.randomUUIDv7();
const MANUAL_HW = `rtmanual${tag}`;
const ASN = `AS${4_200_000_000 + (parseInt(tag.slice(0, 6), 16) % 90_000_000)}`;
const ASN2 = `AS${4_100_000_000 + (parseInt(tag.slice(0, 6), 16) % 90_000_000)}`;
// The evader's own browser, on no other account: whatever rule decides
// which shared browsers a ban reaches, this one is always banned.
const EV_DID = Bun.randomUUIDv7();
const LIFT_DID = Bun.randomUUIDv7();
const DENY_DID = Bun.randomUUIDv7();
const PEER_DID = Bun.randomUUIDv7();
const MGR_DID = Bun.randomUUIDv7();
const AP_DID = Bun.randomUUIDv7();
const AP_HW = `rtap${tag}`;
const ECHO_FP = createHash("sha256").update(`echo${tag}`).digest("hex");
const ELSEWHERE = `risk-test-src-${tag}`;

const mk = (n: string) => ({ id: `risk-test-${n}-${tag}`, username: `rt${n}_${tag}` });
const owner = mk("own");
const manager = mk("mgr");
const admin = mk("adm");
const mod = mk("mod");
const peer = mk("peer"); // a second mod: same level as `mod`
const none = mk("none");
const evader = mk("ev");
const alt = mk("alt");
const autobanned = mk("ab");
const crowd = [mk("c1"), mk("c2"), mk("c3"), mk("c4")];
const rebanned = mk("rb"); // autobanned, then banned again by a person
const linkedW = mk("lw"); // watched because of the autoban
const olderW = mk("ow"); // watched over the same account, from before it
const expiredW = mk("xw"); // a watch that has run out
const lifter = mk("lf");
const appellant = mk("ap");
const everyone = [
  owner, manager, admin, mod, peer, none, evader, alt, autobanned, ...crowd,
  rebanned, linkedW, olderW, expiredW, lifter, appellant,
];
const ids = everyone.map((p) => p.id);
const roleIds: number[] = [];
const blockedId = randomUUID();
const appealId = randomUUID();
const banIds = { peer: randomUUID(), mgr: randomUUID(), lift: randomUUID(), apDid: randomUUID(), apHw: randomUUID() };
let autobanEventId = 0;
let rebannedEventId = 0;

const audits: auditLog.AuditEvent[] = [];
const auditSpy = spyOn(auditLog, "writeAuditEvent");
const noticeSpy = spyOn(modNotices, "postModNotice");

const auth = (p: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(p.id, p.username)}`,
});
const get = (as: { id: string; username: string }, url: string) =>
  app.inject({ method: "GET", url, headers: auth(as) });
const post = (as: { id: string; username: string }, url: string, payload: unknown = {}) =>
  app.inject({ method: "POST", url, headers: auth(as), payload: payload as Record<string, unknown> });
const del = (as: { id: string; username: string }, url: string) =>
  app.inject({ method: "DELETE", url, headers: auth(as) });

beforeAll(async () => {
  await runMigrations();
  auditSpy.mockImplementation(async (event) => {
    audits.push(event);
  });
  noticeSpy.mockImplementation(async () => {});
  await app.register(cookie, { secret: "risk-route-test-secret" });
  await app.register(moderationRoutes);
  await app.register(riskRoutes);
  await app.ready();

  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  await db.insert(users).values(
    everyone.map((p) => ({
      ...p,
      passwordHash: "x",
      display: p.username,
      pfp: "",
      badges: "[]",
      email: p === evader ? "kid.name@school.example.edu" : null,
      createdAt: p === evader ? now : old,
      updatedAt: now,
    })),
  );
  // Banning roles carry what the boot backfill gives every role that could ban.
  const banBits = PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MANAGE_TRUST | PERMISSIONS.MANAGE_NETWORK_BANS;
  const made = await db
    .insert(roles)
    .values([
      { name: `rto_${tag}`, position: 5, permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now },
      { name: `rtm_${tag}`, position: 4, permissions: PERMISSIONS.MANAGE_ROLES | banBits, createdAt: now },
      { name: `rta_${tag}`, position: 3, permissions: banBits | PERMISSIONS.VIEW_RISK, createdAt: now },
      { name: `rtb_${tag}`, position: 2, permissions: banBits, createdAt: now },
      { name: `rtw_${tag}`, position: 1, permissions: PERMISSIONS.WARN_MEMBERS, createdAt: now },
    ])
    .returning();
  roleIds.push(...made.map((r) => r.id));
  const [own, mgr, adm, ban, warn] = roleIds;
  await db.insert(userRoles).values([
    { userId: owner.id, roleId: own },
    { userId: manager.id, roleId: mgr },
    { userId: admin.id, roleId: adm },
    { userId: mod.id, roleId: ban },
    { userId: peer.id, roleId: ban },
    { userId: none.id, roleId: warn },
  ]);

  // The evader: a browser it shares with `alt`, a machine, a legacy id, two networks.
  await db.insert(userDevices).values([
    { userId: evader.id, fingerprint: `did:${RAW_DID}`, firstSeen: now, lastSeen: now },
    { userId: evader.id, fingerprint: `did:${EV_DID}`, firstSeen: dayAgo, lastSeen: dayAgo },
    { userId: alt.id, fingerprint: `did:${RAW_DID}`, firstSeen: now, lastSeen: now },
    { userId: alt.id, fingerprint: `did:${DENY_DID}`, firstSeen: now, lastSeen: now },
    { userId: peer.id, fingerprint: `did:${PEER_DID}`, firstSeen: now, lastSeen: now },
    { userId: manager.id, fingerprint: `did:${MGR_DID}`, firstSeen: now, lastSeen: now },
    { userId: lifter.id, fingerprint: `did:${LIFT_DID}`, firstSeen: now, lastSeen: now },
    { userId: appellant.id, fingerprint: `did:${AP_DID}`, firstSeen: now, lastSeen: now },
    { userId: appellant.id, fingerprint: `hw:${AP_HW}`, firstSeen: now, lastSeen: now },
    { userId: evader.id, fingerprint: `hw:${RAW_HW}`, firstSeen: now, lastSeen: now },
    { userId: evader.id, fingerprint: RAW_FP, firstSeen: now, lastSeen: now },
    ...crowd.map((c) => ({ userId: c.id, fingerprint: `hw:${CROWDED_HW}`, firstSeen: now, lastSeen: now })),
    { userId: autobanned.id, fingerprint: `did:${UNDO_DID}`, firstSeen: now, lastSeen: now },
  ]);
  await db.insert(userIps).values([
    { userId: evader.id, ip: RAW_IP, firstSeen: now, lastSeen: now },
    { userId: evader.id, ip: RAW_IP6, firstSeen: now, lastSeen: now },
  ]);
  await db.insert(ipIntelligenceCache).values({
    ip: RAW_IP,
    asn: "AS64500",
    asnName: "Lincoln School District",
    asnType: "education",
    companyType: "education",
    country: "US",
    region: "Ohio",
    city: "Dayton",
    timezone: "America/New_York",
    privacy: JSON.stringify({ vpn: false, proxy: false, tor: false, relay: false, hosting: false }),
    checkedAt: now,
  });
  await db.insert(riskEvents).values({
    at: now,
    event: "register",
    userId: evader.id,
    username: evader.username,
    did: RAW_DID,
    hw: RAW_HW,
    fp: RAW_FP,
    ip: RAW_IP,
    asn: "AS64500",
    score: 62,
    action: "watch",
    enforced: false,
    signals: JSON.stringify(["linked_banned_did", "tz_mismatch"]),
    detail: JSON.stringify({
      netClass: "school",
      note: `from ${RAW_IP}`,
      payload: { ctx: { plat: "Chrome OS" } },
      links: [{ userId: autobanned.id, strength: "definitive", kind: "did", current: true }],
    }),
  });

  // The autobanned account: banned by CherriBot, its browser banned from
  // that ban, and a machine a moderator banned by hand.
  await db
    .update(users)
    .set({
      chatBannedUntil: new Date("9999-12-31").toISOString(),
      banReason: "Automatic: test",
      banNoAppeal: true,
      watchedUntil: new Date(Date.now() + 86_400_000).toISOString(),
      watchReason: JSON.stringify({ label: "Linked to a banned account", linkedUserIds: [alt.id], signals: ["linked_banned_did"] }),
    })
    .where(eq(users.id, autobanned.id));
  await db.insert(riskEvents).values({
    at: new Date(Date.now() - 60_000).toISOString(),
    event: "watch",
    userId: autobanned.id,
    username: autobanned.username,
    score: 0,
    action: "watch",
    enforced: true,
    signals: JSON.stringify(["linked_banned_did"]),
    detail: JSON.stringify({ label: "Linked to a banned account", linkedUserIds: [alt.id], signals: ["linked_banned_did"], days: 14 }),
  });
  const [ab] = await db
    .insert(riskEvents)
    .values({
      at: now,
      event: "autoban",
      userId: autobanned.id,
      username: autobanned.username,
      score: 0,
      action: "ban",
      enforced: true,
      signals: "[]",
      detail: JSON.stringify({
        kind: "slur",
        excerpt: "the bad words",
        reason: "Hate speech",
        root: "n-word",
        bans: [`did:${UNDO_DID}`],
        room: null,
      }),
    })
    .returning({ id: riskEvents.id });
  autobanEventId = ab.id;
  await db.insert(hardwareBans).values([
    { id: randomUUID(), fingerprint: `did:${UNDO_DID}`, reason: "Auto", bannedBy: "CherriBot", createdAt: now, sourceUserId: autobanned.id },
    { id: randomUUID(), fingerprint: `hw:${MANUAL_HW}`, reason: "by hand", bannedBy: owner.username, createdAt: now },
  ]);

  await db.insert(hardwareBans).values([
    { id: banIds.peer, fingerprint: `did:${PEER_DID}`, reason: "by hand", bannedBy: owner.username, createdAt: now },
    { id: banIds.mgr, fingerprint: `did:${MGR_DID}`, reason: "by hand", bannedBy: owner.username, createdAt: now },
    { id: banIds.lift, fingerprint: `did:${LIFT_DID}`, reason: "by hand", bannedBy: owner.username, createdAt: now },
    // Reached the appellant from somebody else's ban, and one staff placed.
    { id: banIds.apDid, fingerprint: `did:${AP_DID}`, reason: "Auto", bannedBy: "CherriBot", createdAt: now, sourceUserId: ELSEWHERE },
    { id: banIds.apHw, fingerprint: `hw:${AP_HW}`, reason: "by hand", bannedBy: owner.username, createdAt: now },
  ]);

  // Autobanned, then banned again by a person: the undo must not lift that.
  const forever = new Date("9999-12-31").toISOString();
  await db
    .update(users)
    .set({ chatBannedUntil: forever, banReason: "Spamming links" })
    .where(eq(users.id, rebanned.id));
  await db.update(users).set({ chatBannedUntil: forever, banReason: "Evading" }).where(eq(users.id, appellant.id));
  const [rb] = await db
    .insert(riskEvents)
    .values({
      at: now,
      event: "autoban",
      userId: rebanned.id,
      username: rebanned.username,
      score: 0,
      action: "ban",
      enforced: true,
      signals: "[]",
      detail: JSON.stringify({ kind: "llm", excerpt: "x", reason: "Sexual content", bans: [], room: null }),
    })
    .returning({ id: riskEvents.id });
  rebannedEventId = rb.id;

  // Watched over the autobanned account: one by its ban, one from before it.
  const linkedReason = JSON.stringify({ label: "Linked to a banned account", linkedUserIds: [autobanned.id], signals: [] });
  const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString();
  for (const p of [linkedW, olderW])
    await db.update(users).set({ watchedUntil: inAWeek, watchReason: linkedReason }).where(eq(users.id, p.id));
  const watchRow = (p: { id: string; username: string }, at: string, enforced = true) => ({
    at,
    event: "watch",
    userId: p.id,
    username: p.username,
    score: 0,
    action: "watch",
    enforced,
    signals: "[]",
    detail: JSON.stringify({ label: "Linked to a banned account", linkedUserIds: [autobanned.id], signals: [], days: 14 }),
  });
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  await db.insert(riskEvents).values([watchRow(linkedW, now), watchRow(olderW, ago(2 * 3_600_000))]);
  // Log mode: what would have been banned and blocked.
  await db.insert(riskEvents).values(
    (["autoban", "text_block"] as const).map((event) => ({
      at: now,
      event,
      userId: olderW.id,
      username: olderW.username,
      score: 0,
      action: event === "autoban" ? "ban" : "block",
      enforced: false,
      signals: "[]",
      detail: JSON.stringify({ kind: "llm", excerpt: "x", reason: "test", bans: [], room: null }),
    })),
  );

  // A watch that ran out a minute ago, with one message inside it and many
  // after it.
  await db.update(users).set({ watchedUntil: ago(60_000) }).where(eq(users.id, expiredW.id));
  await db.insert(riskEvents).values(watchRow(expiredW, ago(3 * 86_400_000)));
  const message = (sentAt: string) => ({
    fromUserId: expiredW.id,
    username: expiredW.username,
    avatarUrl: "",
    content: "hi",
    badges: "[]",
    sentAt,
    room: "general",
  });
  await db
    .insert(messages)
    .values([message(ago(2 * 86_400_000)), ...Array.from({ length: 200 }, () => message(ago(30_000)))]);

  await db.insert(banAppeals).values({
    id: appealId,
    username: appellant.username,
    ip: "203.0.113.9",
    message: "It wasn't me",
    status: "pending",
    createdAt: now,
  });

  await db.insert(blockedSignups).values({
    id: blockedId,
    ip: RAW_IP,
    username: `blocked_${tag}`,
    fingerprint: RAW_FP,
    reasons: '["vpn"]',
    score: 100,
    createdAt: now,
  });
  await db.insert(ipAllowlist).values({
    id: randomUUID(),
    ip: RAW_IP6,
    note: `school range ${RAW_IP6}`,
    addedBy: owner.username,
    createdAt: now,
  });
});

afterAll(async () => {
  auditSpy.mockRestore();
  noticeSpy.mockRestore();
  await db.delete(userRoles).where(inArray(userRoles.roleId, roleIds));
  await db.delete(roles).where(inArray(roles.id, roleIds));
  await db.delete(userDevices).where(inArray(userDevices.userId, ids));
  await db.delete(userIps).where(inArray(userIps.userId, ids));
  await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, RAW_IP));
  await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
  await db.delete(messages).where(inArray(messages.fromUserId, ids));
  await db
    .delete(hardwareBans)
    .where(
      or(
        inArray(hardwareBans.sourceUserId, [...ids, ELSEWHERE]),
        inArray(hardwareBans.fingerprint, [
          `did:${RAW_DID}`, `hw:${RAW_HW}`, RAW_FP, `did:${UNDO_DID}`, `hw:${MANUAL_HW}`, `hw:${CROWDED_HW}`,
          `did:${EV_DID}`, `did:${LIFT_DID}`, `did:${DENY_DID}`, `did:${PEER_DID}`, `did:${MGR_DID}`,
          `did:${AP_DID}`, `hw:${AP_HW}`, ECHO_FP,
        ]),
      ),
    );
  await db.delete(banAppeals).where(eq(banAppeals.id, appealId));
  await db.delete(blockedSignups).where(eq(blockedSignups.id, blockedId));
  await db.delete(ipAllowlist).where(inArray(ipAllowlist.ip, [RAW_IP6, ALLOW_IP, ASN, ASN2]));
  // Whatever else a failing run let them add.
  await db.delete(ipAllowlist).where(inArray(ipAllowlist.addedBy, everyone.map((p) => p.username)));
  await db.delete(users).where(inArray(users.id, ids));
  for (const id of ids) invalidateUser(id);
  await app.close();
});

const audited = (type: string) => audits.filter((a) => a.type === type);

test("access reports each tier", async () => {
  const tierOf = async (p: { id: string; username: string }) => JSON.parse((await get(p, "/api/mod/access")).body);
  expect(await tierOf(owner)).toMatchObject({ risk: true, riskTier: "owner" });
  expect(await tierOf(manager)).toMatchObject({ risk: true, riskTier: "manager" });
  expect(await tierOf(admin)).toMatchObject({ risk: true, riskTier: "admin" });
  expect(await tierOf(mod)).toMatchObject({ risk: true, riskTier: "mod" });
  expect(await tierOf(none)).toMatchObject({ risk: false, riskTier: "none" });
});

test("the dossier: raw values for the owner only, 403 for no tier and for a peer", async () => {
  const dossier = async (as: { id: string; username: string }) => {
    const res = await get(as, `/api/mod/risk/user/${evader.id}`);
    expect(res.statusCode).toBe(200);
    return res.body;
  };
  const raws = [RAW_IP, RAW_IP6, RAW_DID, RAW_HW, RAW_FP, "kid.name"];
  for (const as of [manager, admin, mod]) {
    const body = await dossier(as);
    for (const raw of raws) expect(body).not.toContain(raw);
  }
  const ownerBody = await dossier(owner);
  for (const raw of raws) expect(ownerBody).toContain(raw);

  const d = JSON.parse(ownerBody);
  expect(d.tier).toBe("owner");
  expect(d.user.probation).toBe(true);
  expect(d.score).toBe(62);
  expect(d.links).toEqual([
    expect.objectContaining({ userId: alt.id, username: alt.username, strength: "definitive", banned: false }),
  ]);
  const did = d.devices.find((x: { kind: string }) => x.kind === "did");
  expect(did).toMatchObject({ value: RAW_DID, accounts: 2, usable: true, banned: false, platform: "Chrome OS" });
  expect(did.ageMs).toBeGreaterThanOrEqual(0);
  const net = d.networks.find((n: { ip: string }) => n.ip === RAW_IP);
  expect(net).toMatchObject({ school: true, asnName: "Lincoln School District", city: "Dayton", accounts: 1 });
  expect(d.events[0]).toMatchObject({ event: "register", ip: RAW_IP, ref: expect.any(String) });

  const m = JSON.parse(await dossier(manager));
  expect(m.devices.find((x: { kind: string }) => x.kind === "did")).toMatchObject({
    ref: maskRef(RAW_DID, "did"),
    accounts: 2,
    platform: "Chrome OS",
  });
  expect(m.networks[0].ip).toBeUndefined();
  expect(m.email).toBe("school.example.edu");
  // A mod's is alt detection only: the link, and no verdict or network flags.
  const md = JSON.parse(await dossier(mod));
  expect(md.tier).toBe("mod");
  expect(md.links).toEqual([
    { userId: alt.id, username: alt.username, strength: "definitive", label: "Definitive match", banned: false },
  ]);
  expect(md.devices).toBeNull();
  expect(md.band).toBeNull();
  expect(md.user.probation).toBe(false);
  expect(md.networkSummary).toEqual({ school: false, anonymiser: false });

  expect((await get(none, `/api/mod/risk/user/${evader.id}`)).statusCode).toBe(403);
  expect((await get(mod, `/api/mod/risk/user/${peer.id}`)).statusCode).toBe(403);
  expect((await get(mod, `/api/mod/risk/user/nobody-${tag}`)).statusCode).toBe(404);
  // Paging: nothing is older than the only event.
  const page = JSON.parse((await get(owner, `/api/mod/risk/user/${evader.id}?before=${d.events[0].id}`)).body);
  expect(page.events).toEqual([]);
  // Audited once per half hour per staff member and account.
  expect(audited("account.risk_viewed").filter((a) => a.actor.id === owner.id)).toHaveLength(1);
});

test("sign-ups: admin and up, with the ref and the banned accounts they linked to", async () => {
  expect((await get(mod, "/api/mod/risk/signups")).statusCode).toBe(403);
  const res = await get(admin, "/api/mod/risk/signups?kind=registered");
  expect(res.statusCode).toBe(200);
  const body = JSON.parse(res.body);
  const row = body.rows.find((r: { userId: string }) => r.userId === evader.id);
  expect(row).toMatchObject({ event: "register", ref: expect.any(String), asn: "AS64500" });
  expect(row.linkedBanned).toEqual([{ id: autobanned.id, username: autobanned.username }]);
  expect(res.body).not.toContain(RAW_IP);
  expect((await get(admin, "/api/mod/risk/signups?kind=nope")).statusCode).toBe(400);
});

test("watch: add, list and clear with exempt", async () => {
  expect((await post(none, "/api/mod/watch", { userId: evader.id })).statusCode).toBe(403);
  expect((await post(mod, "/api/mod/watch", { userId: evader.id, days: 99 })).statusCode).toBe(400);
  expect((await post(mod, "/api/mod/watch", { userId: peer.id })).statusCode).toBe(403);
  const added = await post(mod, "/api/mod/watch", { userId: evader.id, days: 3 });
  expect(added.statusCode).toBe(200);
  expect(JSON.parse(added.body).watchedUntil).toBeString();
  expect(audited("watch.added").at(-1)?.target?.id).toBe(evader.id);

  const modList = JSON.parse((await get(mod, "/api/mod/watch")).body);
  const mine = modList.rows.find((r: { userId: string }) => r.userId === evader.id);
  expect(mine).toMatchObject({ reason: { label: "Watched by staff", signals: [] }, checked: 0, blocked: 0 });
  expect(mine.since).toBeString();
  expect(mine.linked).toBeUndefined();
  const adminList = JSON.parse((await get(admin, "/api/mod/watch")).body);
  const ab = adminList.rows.find((r: { userId: string }) => r.userId === autobanned.id);
  expect(ab.linked).toEqual([{ id: alt.id, username: alt.username, banned: false }]);
  expect(ab.reason.signals).toEqual(["linked_banned_did"]);

  const cleared = await post(mod, `/api/mod/watch/${evader.id}/clear`, { exempt: true });
  expect(cleared.statusCode).toBe(200);
  const [row] = await db
    .select({ until: users.watchedUntil, exempt: users.deviceBanExempt })
    .from(users)
    .where(eq(users.id, evader.id));
  expect(row).toEqual({ until: null, exempt: true });
  expect(audited("watch.cleared").at(-1)?.target?.id).toBe(evader.id);
  expect(audited("risk.link_cleared").at(-1)?.target?.id).toBe(evader.id);
  await db.update(users).set({ deviceBanExempt: false }).where(eq(users.id, evader.id));
  invalidateUser(evader.id);
});

test("status shows the watch and the autoban to the risk tiers", async () => {
  const s = JSON.parse((await get(mod, `/api/mod/status/${autobanned.id}`)).body);
  expect(s.watch).toEqual({ until: expect.any(String), label: "Linked to a banned account" });
  expect(s.autoban).toEqual({ eventId: autobanEventId });
  // Its banned browser is in user_devices, not in users.last_fingerprint.
  expect(s.deviceBanned).toBe(true);
  // A person banned this one since: there is no automatic ban to undo.
  expect(JSON.parse((await get(mod, `/api/mod/status/${rebanned.id}`)).body).autoban).toBeNull();
});

test("the watch list counts the messages inside an expired watch, not the newest ones", async () => {
  const res = await get(mod, "/api/mod/watch?status=expired");
  expect(res.statusCode).toBe(200);
  const row = JSON.parse(res.body).rows.find((r: { userId: string }) => r.userId === expiredW.id);
  expect(row).toMatchObject({ checked: 1, blocked: 0 });
});

test("autobans: excerpt from manager up, masked bans below owner", async () => {
  const rowOf = async (as: { id: string; username: string }) =>
    JSON.parse((await get(as, "/api/mod/watch/autobans")).body).rows.find(
      (r: { eventId: number }) => r.eventId === autobanEventId,
    );
  const asMod = await rowOf(mod);
  expect(asMod).toMatchObject({
    kind: "slur",
    root: "n-word",
    excerpt: null,
    status: "active",
    bans: [maskKey(`did:${UNDO_DID}`)],
    links: [{ id: alt.id, username: alt.username }],
  });
  expect((await rowOf(manager)).excerpt).toBe("the bad words");
  expect((await rowOf(owner)).bans).toEqual([`did:${UNDO_DID}`]);
});

test("undoing an autoban unbans, lifts only its device bans, exempts and audits", async () => {
  expect((await post(none, `/api/mod/watch/autobans/${autobanEventId}/undo`)).statusCode).toBe(403);
  const res = await post(mod, `/api/mod/watch/autobans/${autobanEventId}/undo`);
  expect(res.statusCode).toBe(200);
  const [u] = await db.select().from(users).where(eq(users.id, autobanned.id));
  expect(u).toMatchObject({ chatBannedUntil: null, banNoAppeal: false, deviceBanExempt: true, watchedUntil: null });
  const bans = await db
    .select({ key: hardwareBans.fingerprint })
    .from(hardwareBans)
    .where(inArray(hardwareBans.fingerprint, [`did:${UNDO_DID}`, `hw:${MANUAL_HW}`]));
  expect(bans.map((b) => b.key)).toEqual([`hw:${MANUAL_HW}`]);
  const undone = await db
    .select()
    .from(riskEvents)
    .where(and(eq(riskEvents.userId, autobanned.id), eq(riskEvents.event, "autoban_undone")));
  expect(JSON.parse(undone[0].detail!)).toEqual({ by: mod.username, eventId: autobanEventId });
  expect(audited("watch.autoban_undone").at(-1)?.target?.id).toBe(autobanned.id);
  expect((await post(mod, `/api/mod/watch/autobans/${autobanEventId}/undo`)).statusCode).toBe(409);
  const row = JSON.parse((await get(mod, "/api/mod/watch/autobans")).body).rows.find(
    (r: { eventId: number }) => r.eventId === autobanEventId,
  );
  expect(row.status).toBe("undone");
  // The watch its ban put on a linked account ends; one from before it stays.
  const watched = await db
    .select({ id: users.id, until: users.watchedUntil })
    .from(users)
    .where(inArray(users.id, [linkedW.id, olderW.id]));
  expect(watched.find((w) => w.id === linkedW.id)?.until).toBeNull();
  expect(watched.find((w) => w.id === olderW.id)?.until).toBeString();
});

test("undo refuses when a person has banned the account since", async () => {
  const res = await post(mod, `/api/mod/watch/autobans/${rebannedEventId}/undo`);
  expect(res.statusCode).toBe(409);
  expect(JSON.parse(res.body)).toEqual({ error: "A person has banned this account since" });
  const [u] = await db.select().from(users).where(eq(users.id, rebanned.id));
  expect(u).toMatchObject({ banReason: "Spamming links", deviceBanExempt: false });
  expect(u.chatBannedUntil).toBeString();
});

test("lists: who may allow and deny what", async () => {
  // An address is the owner's call; a provider a manager's.
  expect((await post(manager, "/api/mod/risk/lists", { list: "allow", kind: "ip", value: ALLOW_IP })).statusCode).toBe(403);
  expect((await post(owner, "/api/mod/risk/lists", { list: "allow", kind: "ip", value: "nope" })).statusCode).toBe(400);
  expect((await post(owner, "/api/mod/risk/lists", { list: "allow", kind: "cidr", value: "0.0.0.0/0" })).statusCode).toBe(400);
  expect((await post(owner, "/api/mod/risk/lists", { list: "allow", kind: "ip", value: ALLOW_IP })).statusCode).toBe(200);
  expect((await post(admin, "/api/mod/risk/lists", { list: "allow", kind: "asn", value: ASN })).statusCode).toBe(403);
  expect((await post(manager, "/api/mod/risk/lists", { list: "allow", kind: "asn", value: ASN })).statusCode).toBe(200);

  // A crowded machine is never banned; a mod without VIEW_RISK denies nothing.
  expect((await post(admin, "/api/mod/risk/lists", { list: "deny", kind: "hw", value: CROWDED_HW })).statusCode).toBe(409);
  expect((await post(mod, "/api/mod/risk/lists", { list: "deny", kind: "did", value: RAW_DID })).statusCode).toBe(403);
  // A manager names the browser by the ref the dossier showed.
  const byRef = await post(manager, "/api/mod/risk/lists", {
    list: "deny",
    kind: "did",
    value: maskRef(RAW_DID, "did"),
    userId: evader.id,
    days: 7,
  });
  expect(byRef.statusCode).toBe(200);
  const [ban] = await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${RAW_DID}`));
  expect(ban).toMatchObject({ sourceUserId: null, bannedBy: manager.username });
  expect(audited("network.list_added").map((a) => [a.note, a.target])).toEqual([
    ["allow ip", undefined],
    ["allow asn", undefined],
    ["deny did", undefined],
  ]);

  const asAdmin = await get(admin, "/api/mod/risk/lists");
  expect(asAdmin.statusCode).toBe(200);
  for (const raw of [ALLOW_IP, RAW_DID, RAW_IP6]) expect(asAdmin.body).not.toContain(raw);
  const lists = JSON.parse(asAdmin.body);
  expect(lists.deviceBans.find((b: { id: string }) => b.id === ban.id)).toMatchObject({
    key: maskRef(RAW_DID, "did"),
    kind: "did",
  });
  expect(lists.allow.find((a: { value: string }) => a.value === ASN)).toMatchObject({ kind: "asn" });
  expect((await get(mod, "/api/mod/risk/lists")).statusCode).toBe(403);
  const asOwner = await get(owner, "/api/mod/risk/lists");
  expect(asOwner.body).toContain(RAW_DID);
  expect(asOwner.body).toContain(ALLOW_IP);

  const ipEntry = JSON.parse(asOwner.body).allow.find((a: { value: string }) => a.value === ALLOW_IP);
  expect((await del(manager, `/api/mod/risk/lists/allow/${ipEntry.id}`)).statusCode).toBe(403);
  expect((await del(owner, `/api/mod/risk/lists/allow/${ipEntry.id}`)).statusCode).toBe(200);
  expect((await del(mod, `/api/mod/risk/lists/deny/${ban.id}`)).statusCode).toBe(403);
  expect((await del(admin, `/api/mod/risk/lists/deny/${ban.id}`)).statusCode).toBe(200);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.id, ban.id))).toEqual([]);
});

test("lists: a deny shorter than a day is refused, never made permanent", async () => {
  const deny = (days: unknown) =>
    post(manager, "/api/mod/risk/lists", { list: "deny", kind: "did", value: DENY_DID, days });
  for (const days of [0.5, -1, "12h"]) expect((await deny(days)).statusCode).toBe(400);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${DENY_DID}`))).toEqual([]);
  expect((await deny(1.5)).statusCode).toBe(200);
  const [ban] = await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${DENY_DID}`));
  const left = Date.parse(ban.expiresAt!) - Date.now();
  expect(left).toBeGreaterThan(1.9 * 86_400_000);
  expect(left).toBeLessThanOrEqual(2 * 86_400_000);
});

test("lists: lifting a device ban needs the hierarchy over every account on it", async () => {
  expect((await del(admin, `/api/mod/risk/lists/deny/${banIds.mgr}`)).statusCode).toBe(403);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.id, banIds.mgr))).toHaveLength(1);
  expect((await del(owner, `/api/mod/risk/lists/deny/${banIds.mgr}`)).statusCode).toBe(200);
});

test("mode: anyone with a tier reads it, only the owner sets it", async () => {
  expect((await get(none, "/api/mod/risk/mode")).statusCode).toBe(403);
  const { mode } = JSON.parse((await get(mod, "/api/mod/risk/mode")).body);
  expect(["log", "enforce"]).toContain(mode);
  expect((await post(manager, "/api/mod/risk/mode", { mode })).statusCode).toBe(403);
  expect((await post(owner, "/api/mod/risk/mode", { mode: "loud" })).statusCode).toBe(400);
  // Set to what it already is: the shared dev database keeps its mode.
  const set = await post(owner, "/api/mod/risk/mode", { mode });
  expect(set.statusCode).toBe(200);
  expect(JSON.parse(set.body)).toEqual({ mode });
});

test("scrapers: owner only, and empty with history: false while there is no ClickHouse", async () => {
  expect((await get(manager, "/api/mod/risk/scrapers")).statusCode).toBe(403);
  const res = await get(owner, "/api/mod/risk/scrapers");
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body)).toEqual({ history: false, hours: 24, sources: [] });
  expect(JSON.parse((await get(owner, "/api/mod/risk/scrapers?hours=6")).body).hours).toBe(6);
  for (const bad of ["0", "x", "169"]) expect((await get(owner, `/api/mod/risk/scrapers?hours=${bad}`)).statusCode).toBe(400);
});

test("stats: admin and up, in the documented shape", async () => {
  expect((await get(mod, "/api/mod/risk/stats")).statusCode).toBe(403);
  const res = await get(admin, "/api/mod/risk/stats");
  expect(res.statusCode).toBe(200);
  const s = JSON.parse(res.body);
  expect(Object.keys(s).sort()).toEqual([
    "autobans24h", "autobansUndone7d", "blocked24h", "coinBlocks24h", "ipQuota", "mode", "signups24h", "textBlocks24h", "watched",
    "wouldAutoban24h", "wouldTextBlock24h",
  ]);
  const counts = ["autobans24h", "autobansUndone7d", "blocked24h", "coinBlocks24h", "signups24h", "textBlocks24h", "watched"];
  for (const k of [...counts, "wouldAutoban24h", "wouldTextBlock24h"]) expect(s[k]).toBeNumber();
  expect(s.signups24h).toBeGreaterThanOrEqual(1);
  // The log-mode rows count only as what would have happened.
  expect(s.wouldAutoban24h).toBeGreaterThanOrEqual(1);
  expect(s.wouldTextBlock24h).toBeGreaterThanOrEqual(1);
  const [enforced] = await db
    .select({ n: count() })
    .from(riskEvents)
    .where(and(eq(riskEvents.event, "autoban"), eq(riskEvents.enforced, true), gte(riskEvents.at, new Date(Date.now() - 86_400_000).toISOString())));
  expect(s.autobans24h).toBe(enforced.n);
});

test("coin blocks: admin and up, naming who it was aimed at", async () => {
  await db.insert(riskEvents).values({
    at: new Date().toISOString(),
    event: "coin_block",
    userId: evader.id,
    username: evader.username,
    action: "block",
    enforced: true,
    signals: JSON.stringify(["coin_linked"]),
    detail: JSON.stringify({ code: "linked", move: "gift_coins", amount: 150, toIds: [alt.id] }),
  });
  expect((await get(mod, "/api/mod/risk/coin-blocks")).statusCode).toBe(403);
  const res = await get(admin, "/api/mod/risk/coin-blocks?limit=50");
  expect(res.statusCode).toBe(200);
  const row = JSON.parse(res.body).rows.find((r: { userId: string }) => r.userId === evader.id);
  expect(row).toMatchObject({
    username: evader.username,
    enforced: true,
    code: "linked",
    move: "gift_coins",
    amount: 150,
    to: [{ id: alt.id, username: alt.username }],
  });
});

test("chess flags: admin and up, naming who the score counted with, and the games behind it", async () => {
  const matchId = `risk-chess-${randomUUID()}`;
  const at = new Date().toISOString();
  // An earlier snapshot of the same score, which the list must not show beside the latest.
  await db.insert(riskEvents).values({
    at: new Date(Date.now() - 60_000).toISOString(),
    event: "chess_flag",
    userId: evader.id,
    username: evader.username,
    action: "log",
    enforced: false,
    signals: "[]",
    detail: JSON.stringify({ score: 104, games: 6, linkedUserIds: [] }),
  });
  await db.insert(riskEvents).values({
    at,
    event: "chess_flag",
    userId: evader.id,
    username: evader.username,
    action: "log",
    enforced: false,
    signals: "[]",
    detail: JSON.stringify({ score: 140, games: 12, counted: 90, near: 84, slips: 1, t1: 80, t3: 88, acpl: 9, hardSeen: 14, hardHit: 13, blunders: 0, linkedUserIds: [alt.id] }),
  });
  await db.insert(chessReviews).values({
    matchId,
    seat: 0,
    userId: evader.id,
    status: "done",
    white: true,
    moves: JSON.stringify(["e4", "e5"]),
    spent: JSON.stringify([100, 200]),
    plies: JSON.stringify([{ r: 1, l: 0, b: 20, g: 30, h: false }]),
    counted: 1,
    near: 1,
    t1: 1,
    at,
  });
  try {
    expect((await get(mod, "/api/mod/risk/chess")).statusCode).toBe(403);
    expect((await get(mod, `/api/mod/risk/chess/${evader.id}`)).statusCode).toBe(403);
    const res = await get(admin, "/api/mod/risk/chess?limit=50");
    expect(res.statusCode).toBe(200);
    const mine = JSON.parse(res.body).rows.filter((r: { userId: string }) => r.userId === evader.id);
    expect(mine).toHaveLength(1);
    const row = mine[0];
    expect(row).toMatchObject({
      username: evader.username,
      enforced: false,
      score: 140,
      games: 12,
      near: 84,
      slips: 1,
      t1: 80,
      hardHit: 13,
      linked: [{ id: alt.id, username: alt.username }],
    });
    const games = await get(admin, `/api/mod/risk/chess/${evader.id}`);
    expect(games.statusCode).toBe(200);
    const game = JSON.parse(games.body).games.find((g: { matchId: string }) => g.matchId === matchId);
    expect(game).toMatchObject({ white: true, status: "done", moves: ["e4", "e5"], spent: [100, 200], counted: 1, near: 1 });
    // The per-move detail is for retuning the filters, not for anyone to read.
    expect(game.plies).toBeUndefined();
  } finally {
    await db.delete(chessReviews).where(eq(chessReviews.matchId, matchId));
  }
});

test("the ban reply grades its alt suggestions, and the unban lifts the bans it caused", async () => {
  const res = await post(mod, "/api/mod/ban", { userId: evader.id, reason: "test", days: 0 });
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body).altSuggestions).toEqual([
    { id: alt.id, username: alt.username, display: alt.username, strength: "definitive", why: ["same browser"] },
  ]);
  const derived = await db.select().from(hardwareBans).where(eq(hardwareBans.sourceUserId, evader.id));
  expect(derived.map((b) => b.fingerprint)).toContain(`did:${EV_DID}`);
  expect((await post(mod, "/api/mod/unban", { userId: evader.id })).statusCode).toBe(200);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.sourceUserId, evader.id))).toEqual([]);
});

test("the old network routes mask addresses and device keys below the owner", async () => {
  const blocked = async (as: { id: string; username: string }) =>
    JSON.parse((await get(as, "/api/mod/blocked-signups")).body).find((r: { id: string }) => r.id === blockedId);
  expect(await blocked(mod)).toMatchObject({ ip: maskRef(RAW_IP, "ip"), fingerprint: maskRef(RAW_FP, "fp") });
  expect(await blocked(owner)).toMatchObject({ ip: RAW_IP, fingerprint: RAW_FP });

  const allow = await get(mod, "/api/mod/ip-allowlist");
  expect(allow.body).not.toContain(RAW_IP6);
  const entry = JSON.parse(allow.body).find((r: { ip: string }) => r.ip === maskRef(RAW_IP6, "ip"));
  expect(entry.note).toBe("school range [ip]");
  expect((await get(owner, "/api/mod/ip-allowlist")).body).toContain(RAW_IP6);

  // Non-routable, so no provider is asked.
  const check = JSON.parse((await get(mod, "/api/mod/ip-check/10.11.12.13")).body);
  expect(check.ip).toBeNull();
  expect(JSON.parse((await get(owner, "/api/mod/ip-check/10.11.12.13")).body).ip).toBe("10.11.12.13");

  const hw = await get(mod, "/api/mod/hw-bans");
  expect(hw.body).not.toContain(MANUAL_HW);
  expect(hw.body).toContain(maskKey(`hw:${MANUAL_HW}`));
  expect((await get(owner, "/api/mod/hw-bans")).body).toContain(`hw:${MANUAL_HW}`);
});

test("the old allowlist routes are gated like the lists", async () => {
  const allow = (as: { id: string; username: string }, ip: string) => post(as, "/api/mod/ip-allow", { ip });
  // A mod could otherwise switch the network check off for everyone.
  expect((await allow(mod, "0.0.0.0/0")).statusCode).toBe(403);
  expect((await allow(manager, ALLOW_IP)).statusCode).toBe(403);
  expect((await allow(owner, "0.0.0.0/0")).statusCode).toBe(400);
  expect((await allow(owner, "nope")).statusCode).toBe(400);
  expect((await allow(admin, ASN2)).statusCode).toBe(403);
  const added = await allow(manager, ASN2.toLowerCase());
  expect(added.statusCode).toBe(200);
  expect(JSON.parse(added.body)).toEqual({ success: true, ip: ASN2 });
  const mine = await db.select().from(ipAllowlist).where(inArray(ipAllowlist.addedBy, everyone.map((p) => p.username)));
  expect(mine.map((r) => r.ip).filter((ip) => ["0.0.0.0/0", "nope", ALLOW_IP].includes(ip))).toEqual([]);
  // Removing has the same gates, so it cannot be used to test a ref.
  expect((await del(mod, `/api/mod/ip-allow/${RAW_IP6}`)).statusCode).toBe(403);
  expect((await del(mod, `/api/mod/ip-allow/x?ip=${encodeURIComponent(`${RAW_IP6}/64`)}`)).statusCode).toBe(403);
  expect(await db.select().from(ipAllowlist).where(eq(ipAllowlist.ip, RAW_IP6))).toHaveLength(1);
  expect((await del(admin, `/api/mod/ip-allow/${ASN2}`)).statusCode).toBe(403);
  expect((await del(manager, `/api/mod/ip-allow/${ASN2}`)).statusCode).toBe(200);
  expect(await db.select().from(ipAllowlist).where(eq(ipAllowlist.ip, ASN2))).toEqual([]);
});

test("the Bans tab: masked keys below the owner, row ids, and lifting by id", async () => {
  const devicesOf = async (as: { id: string; username: string }) => {
    const res = await get(as, "/api/mod/bans");
    expect(res.statusCode).toBe(200);
    return { body: res.body, data: JSON.parse(res.body) };
  };
  const asMod = await devicesOf(mod);
  for (const raw of [MANUAL_HW, PEER_DID, AP_DID]) expect(asMod.body).not.toContain(raw);
  const manual = asMod.data.devices.find((d: { id: string }) => d.id === banIds.peer);
  expect(manual).toMatchObject({
    fingerprint: maskKey(`did:${PEER_DID}`),
    fingerprintPrefix: maskKey(`did:${PEER_DID}`),
    usernames: [peer.username],
  });
  // Banned, with a banned browser that was never their last fingerprint.
  expect(asMod.data.accounts.find((a: { id: string }) => a.id === appellant.id).deviceBanned).toBe(true);
  const asOwner = await devicesOf(owner);
  expect(asOwner.data.devices.find((d: { id: string }) => d.id === banIds.peer).fingerprint).toBe(`did:${PEER_DID}`);

  // Lifting by id: hierarchy over the accounts on the device.
  expect((await del(mod, `/api/mod/hw-ban/id/${banIds.peer}`)).statusCode).toBe(403);
  expect((await del(mod, `/api/mod/hw-ban/did:${PEER_DID}`)).statusCode).toBe(403);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.id, banIds.peer))).toHaveLength(1);
  expect((await del(mod, `/api/mod/hw-ban/id/nope-${tag}`)).statusCode).toBe(404);
  // An admin is staff like the peer; a manager outranks them.
  expect((await del(admin, `/api/mod/hw-ban/id/${banIds.peer}`)).statusCode).toBe(403);
  expect((await del(manager, `/api/mod/hw-ban/id/${banIds.peer}`)).statusCode).toBe(200);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.id, banIds.peer))).toEqual([]);
  expect(audited("network.hardware_unbanned").length).toBeGreaterThanOrEqual(1);

  // Placing one by key does not echo the key back below the owner.
  const placed = await post(mod, "/api/mod/hw-ban", { fingerprint: ECHO_FP, reason: "test", days: 1 });
  expect(placed.statusCode).toBe(200);
  expect(placed.body).not.toContain(ECHO_FP);
  expect(JSON.parse(placed.body).fingerprint).toBe(maskKey(ECHO_FP));
});

test("an old panel lifting by the masked key it was shown lifts the real ban; a lift that finds nothing is a 404 with no audit row", async () => {
  // The Bans tab before masking lifted by the value the list gave it, which a
  // mod is now given as a ref.
  const ref = maskKey(ECHO_FP);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, ECHO_FP))).toHaveLength(1);
  const before = audited("network.hardware_unbanned").length;
  expect((await del(mod, `/api/mod/hw-ban/${ref}`)).statusCode).toBe(200);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, ECHO_FP))).toEqual([]);
  expect(audited("network.hardware_unbanned").length).toBe(before + 1);
  expect((await del(mod, `/api/mod/hw-ban/${ref}`)).statusCode).toBe(404);
  expect((await del(mod, `/api/mod/hw-ban/fp-aaaaaaaa`)).statusCode).toBe(404);
  expect((await del(mod, `/api/mod/hw-ban/never-banned-${tag}`)).statusCode).toBe(404);
  expect(audited("network.hardware_unbanned").length).toBe(before + 1);
});

test("lifting a member's device ban reaches every key they used", async () => {
  const res = await post(mod, "/api/mod/hw-ban/lift", { userId: lifter.id });
  expect(res.statusCode).toBe(200);
  expect(await db.select().from(hardwareBans).where(eq(hardwareBans.id, banIds.lift))).toEqual([]);
  expect((await post(mod, "/api/mod/hw-ban/lift", { userId: lifter.id })).statusCode).toBe(404);
});

test("an approved appeal lifts the automatic bans on the member's devices, not the ones staff placed", async () => {
  const res = await post(owner, `/api/mod/appeals/${appealId}/approve`);
  expect(res.statusCode).toBe(200);
  const left = await db
    .select({ id: hardwareBans.id })
    .from(hardwareBans)
    .where(inArray(hardwareBans.id, [banIds.apDid, banIds.apHw]));
  expect(left.map((b) => b.id)).toEqual([banIds.apHw]);
  const [u] = await db.select({ until: users.chatBannedUntil }).from(users).where(eq(users.id, appellant.id));
  expect(u.until).toBeNull();
});
