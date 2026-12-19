import { expect, test } from "bun:test";
import { formatDuration, formatSeconds, modNoticeText, pickNoticeRoom, slowmodeNoticeText } from "./modNotices";

test("durations pick the largest whole unit", () => {
  expect(formatDuration(1)).toBe("1 minute");
  expect(formatDuration(5)).toBe("5 minutes");
  expect(formatDuration(60)).toBe("1 hour");
  expect(formatDuration(90)).toBe("1.5 hours");
  expect(formatDuration(1440)).toBe("1 day");
  expect(formatDuration(1440 * 7)).toBe("7 days");
});

test("notices name the member and outcome, never the moderator", () => {
  expect(modNoticeText("muted", "sam", { minutes: 60, reason: "spam" })).toBe(
    "🔇 @sam was timed out for 1 hour. Reason: spam",
  );
  expect(modNoticeText("warned", "sam", { reason: "  " })).toBe("⚠️ @sam was warned.");
  expect(modNoticeText("banned", "sam", { days: 7 })).toBe("🔨 @sam was banned for 7 days.");
  expect(modNoticeText("banned", "sam", { reason: "alt" })).toBe(
    "🔨 @sam was permanently banned. Reason: alt",
  );
  expect(modNoticeText("unbanned", "sam")).toBe("🕊️ @sam was unbanned.");
  expect(modNoticeText("unmuted", "sam")).toBe("🔊 @sam's timeout was lifted.");
  expect(modNoticeText("kicked", "sam", { reason: "raid" })).toBe(
    "👢 @sam was kicked. Reason: raid",
  );
  expect(modNoticeText("excused", "sam")).toBe("✅ @sam had an infraction excused.");
});

test("CherriBot names itself on automatic actions", () => {
  expect(modNoticeText("muted", "sam", { minutes: 1440, by: "CherriBot", reason: "spam" })).toBe(
    "🔇 @sam was timed out for 1 day by CherriBot. Reason: spam",
  );
  expect(modNoticeText("banned", "sam", { by: "CherriBot" })).toBe(
    "🔨 @sam was permanently banned by CherriBot.",
  );
});

test("notices skip channels members can't post in", () => {
  const rooms = [
    { name: "announcements", locked: false, restricted: true },
    { name: "rules", locked: true, restricted: false },
    { name: "general", locked: false, restricted: false },
    { name: "gaming", locked: false, restricted: false },
  ];
  expect(pickNoticeRoom("gaming", rooms)).toBe("gaming");
  expect(pickNoticeRoom("announcements", rooms)).toBe("general");
  expect(pickNoticeRoom("rules", rooms)).toBe("general");
  expect(pickNoticeRoom("staff-only", rooms)).toBe("general");
  expect(pickNoticeRoom(null, rooms)).toBe("general");
  expect(pickNoticeRoom("general", rooms.slice(0, 2))).toBeNull();
  // A channel staff moved above #general does not take its notices.
  const moved = [{ name: "suggest-games", locked: false, restricted: false }, ...rooms];
  expect(pickNoticeRoom(null, moved)).toBe("general");
  expect(pickNoticeRoom("suggest-games", moved)).toBe("suggest-games");
  expect(pickNoticeRoom(null, moved.filter((r) => r.name !== "general"))).toBe("suggest-games");
});

test("slowmode notices say how often, or that it is off", () => {
  expect(formatSeconds(0.5)).toBe("0.5 seconds");
  expect(formatSeconds(1)).toBe("1 second");
  expect(formatSeconds(10)).toBe("10 seconds");
  expect(formatSeconds(90)).toBe("1.5 minutes");
  expect(formatSeconds(3600)).toBe("1 hour");
  expect(slowmodeNoticeText(10)).toBe("🐢 Slowmode is on: one message every 10 seconds.");
  expect(slowmodeNoticeText(0)).toBe("🐇 Slowmode is off.");
});
