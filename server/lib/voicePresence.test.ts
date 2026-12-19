import { expect, test } from "bun:test";
import {
  getVoiceParticipants,
  heartbeatVoicePresence,
  joinVoicePresence,
  leaveVoicePresence,
  setOpenVoiceRooms,
  setVoiceServerMuted,
  voiceRoomsChanged,
} from "./voicePresence";

const who = (id: string) => ({ userId: id, username: id, pfp: "" });

test("join, heartbeat and leave keep the roster in step", () => {
  joinVoicePresence("vc-a", who("u1"));
  expect(getVoiceParticipants("vc-a").map((p) => p.userId)).toEqual(["u1"]);
  expect(heartbeatVoicePresence("vc-a", "u1")).toBe(true);
  expect(heartbeatVoicePresence("vc-a", "nobody")).toBe(false);
  leaveVoicePresence("vc-a", "u1");
  expect(getVoiceParticipants("vc-a")).toEqual([]);
});

test("a server mute is exposed on the roster and survives a rejoin", () => {
  joinVoicePresence("vc-b", who("u2"));
  expect(setVoiceServerMuted("vc-b", "u2", true)).toBe(true);
  expect(getVoiceParticipants("vc-b")[0].serverMuted).toBe(true);
  joinVoicePresence("vc-b", who("u2"));
  expect(getVoiceParticipants("vc-b")[0].serverMuted).toBe(true);
  expect(setVoiceServerMuted("vc-b", "u2", false)).toBe(true);
  expect(getVoiceParticipants("vc-b")[0].serverMuted).toBe(false);
  expect(setVoiceServerMuted("vc-b", "ghost", true)).toBe(false);
  leaveVoicePresence("vc-b", "u2");
});

test("a stored mute shows on join, even after a leave", () => {
  joinVoicePresence("vc-c", { ...who("u3"), serverMuted: true });
  expect(getVoiceParticipants("vc-c")[0].serverMuted).toBe(true);
  leaveVoicePresence("vc-c", "u3");
  joinVoicePresence("vc-c", { ...who("u3"), serverMuted: false });
  expect(getVoiceParticipants("vc-c")[0].serverMuted).toBe(false);
  leaveVoicePresence("vc-c", "u3");
});

test("only rooms everyone may see carry their roster in the change frame", async () => {
  joinVoicePresence("vc-open", who("u4"));
  joinVoicePresence("vc-closed", who("u5"));
  setOpenVoiceRooms(async (names) => new Set(names.filter((n) => n === "vc-open")));
  expect(await voiceRoomsChanged(["vc-open", "vc-closed"])).toEqual({
    type: "voice_rooms_changed",
    rooms: [
      { name: "vc-open", participants: [{ userId: "u4", username: "u4", pfp: "", serverMuted: false }] },
      { name: "vc-closed" },
    ],
  });
  leaveVoicePresence("vc-open", "u4");
  leaveVoicePresence("vc-closed", "u5");
});

test("a failing audience check sends names only", async () => {
  joinVoicePresence("vc-fail", who("u6"));
  setOpenVoiceRooms(async () => {
    throw new Error("db down");
  });
  expect(await voiceRoomsChanged(["vc-fail"])).toEqual({
    type: "voice_rooms_changed",
    rooms: [{ name: "vc-fail" }],
  });
  setOpenVoiceRooms(async () => new Set());
  leaveVoicePresence("vc-fail", "u6");
});
