import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { channels, users } from "../data/schema";
import { PERMISSIONS } from "./permissions";
import { invalidateUser } from "./userCache";
import {
  VOICE_CHANNEL_LOCKED_ERROR,
  evictFromVoiceChannel,
  voiceChannelRefusal,
} from "./voiceLock";
import { getVoiceParticipants, joinVoicePresence, leaveVoicePresence } from "./voicePresence";

const tag = randomBytes(6).toString("hex");
const member = `vl-member-${tag}`;
const granted = `vl-granted-${tag}`;
const revoked = `vl-revoked-${tag}`;
const room = `vl-room-${tag}`;
const ids = [member, granted, revoked];

beforeAll(async () => {
  // Brand-new accounts with no messages: none of them has earned trust.
  const now = new Date().toISOString();
  for (const id of ids)
    await db.insert(users).values({
      id,
      username: id.replace(/-/g, "_"),
      passwordHash: "x",
      display: id,
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
      trustOverride: id === granted ? "granted" : id === revoked ? "revoked" : null,
    });
  await db.insert(channels).values({ name: room, kind: "voice", locked: true, createdBy: member, createdAt: now });
});

afterAll(async () => {
  for (const id of ids) leaveVoicePresence(room, id);
  await db.delete(channels).where(eq(channels.name, room));
  await db.delete(users).where(inArray(users.id, ids));
  ids.forEach(invalidateUser);
});

const open = { locked: false, trustedOnly: false };
const locked = { locked: true, trustedOnly: false };
const trustedOnly = { locked: false, trustedOnly: true };

test("an open channel refuses nobody", async () => {
  expect(await voiceChannelRefusal(member, open, 0)).toBeNull();
});

test("a locked channel lets in LOCKDOWN holders and nobody else", async () => {
  expect(await voiceChannelRefusal(member, locked, 0)).toBe(VOICE_CHANNEL_LOCKED_ERROR);
  // Ordinary staff are shut out too, as they are from posting in a locked channel.
  expect(await voiceChannelRefusal(member, locked, PERMISSIONS.MANAGE_CHANNELS)).toBe(
    VOICE_CHANNEL_LOCKED_ERROR,
  );
  expect(await voiceChannelRefusal(member, locked, PERMISSIONS.LOCKDOWN)).toBeNull();
});

test("a trusted-only channel lets in staff and trusted members", async () => {
  const refused = await voiceChannelRefusal(member, trustedOnly, 0);
  expect(refused).toStartWith("Only trusted members can join this voice channel.");
  expect(refused).toContain("more messages");
  expect(await voiceChannelRefusal(member, trustedOnly, PERMISSIONS.MANAGE_MESSAGES)).toBeNull();
  expect(await voiceChannelRefusal(granted, trustedOnly, 0)).toBeNull();
  expect(await voiceChannelRefusal(revoked, trustedOnly, 0)).toContain(
    "Staff have turned this off for your account.",
  );
});

test("evicting a locked channel removes only those it now refuses", async () => {
  // A role-less member and the granted one: neither holds LOCKDOWN.
  joinVoicePresence(room, { userId: member, username: member, pfp: "" });
  joinVoicePresence(room, { userId: granted, username: granted, pfp: "" });
  expect(await evictFromVoiceChannel(room)).toBe(2);
  expect(getVoiceParticipants(room)).toEqual([]);

  await db.update(channels).set({ locked: false, trustedOnly: true }).where(eq(channels.name, room));
  joinVoicePresence(room, { userId: member, username: member, pfp: "" });
  joinVoicePresence(room, { userId: granted, username: granted, pfp: "" });
  expect(await evictFromVoiceChannel(room)).toBe(1);
  expect(getVoiceParticipants(room).map((p) => p.userId)).toEqual([granted]);
});
