import { describe, expect, test } from "bun:test";
import { MAX_MUTE_MINUTES } from "./modActions";
import {
  VC_MUTE_PREFIX,
  chatMinutesFor,
  isVcMuteReason,
  vcMuteReason,
  voiceMuteActive,
} from "./voiceMute";

const NOW = Date.parse("2026-10-07T12:00:00Z");

describe("voiceMuteActive", () => {
  test("not muted is never active", () => {
    expect(voiceMuteActive({ voiceMuted: false, voiceMutedUntil: null }, NOW)).toBe(false);
    expect(voiceMuteActive({ voiceMuted: false, voiceMutedUntil: "2099-01-01T00:00:00Z" }, NOW)).toBe(false);
  });
  test("no end is permanent", () => {
    expect(voiceMuteActive({ voiceMuted: true, voiceMutedUntil: null }, NOW)).toBe(true);
  });
  test("an end holds until it passes", () => {
    expect(voiceMuteActive({ voiceMuted: true, voiceMutedUntil: "2026-10-07T12:00:01Z" }, NOW)).toBe(true);
    expect(voiceMuteActive({ voiceMuted: true, voiceMutedUntil: "2026-10-07T12:00:00Z" }, NOW)).toBe(false);
  });
});

describe("reason prefix", () => {
  test("is added and recognised", () => {
    expect(vcMuteReason("mic spam")).toBe("VC mute: mic spam");
    expect(isVcMuteReason(vcMuteReason("x"))).toBe(true);
    expect(isVcMuteReason("Spam (6 messages in 8s)")).toBe(false);
    expect(isVcMuteReason(null)).toBe(false);
    expect(VC_MUTE_PREFIX.endsWith(" ")).toBe(true);
  });
});

describe("chatMinutesFor", () => {
  test("a short VC mute is its own length, a permanent or huge one is the chat cap", () => {
    expect(chatMinutesFor(30)).toBe(30);
    expect(chatMinutesFor(null)).toBe(MAX_MUTE_MINUTES);
    expect(chatMinutesFor(MAX_MUTE_MINUTES * 5)).toBe(MAX_MUTE_MINUTES);
  });
});
