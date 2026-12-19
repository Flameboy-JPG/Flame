import { describe, expect, test } from "bun:test";
import {
  extractWispTokenFromUri,
  mintWispToken,
  normalizeWispNet,
  verifyWispToken,
  wispUaFamily,
} from "./wispToken";

const CHROME_CROS =
  "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const SECRET = "test-wisp-secret-0123456789abcdef";

describe("wispToken", () => {
  test("normalizes IPv4 to /24 and IPv6 to padded /64", () => {
    expect(normalizeWispNet("198.51.100.42")).toBe("198.51.100.0/24");
    expect(normalizeWispNet("::ffff:198.51.100.42")).toBe("198.51.100.0/24");
    expect(normalizeWispNet("2a0f:b240:c2:1::5")).toBe("2a0f:b240:00c2:0001::/64");
    expect(normalizeWispNet("2a0f:b240:00c2:0001:abcd:ef01:2345:6789")).toBe("2a0f:b240:00c2:0001::/64");
    expect(normalizeWispNet("not-an-ip")).toBe("");
  });

  test("mints and verifies tokens with UA family, expiry, IP prefix, and secret rotation", () => {
    const t0 = 1_750_000_000_000;
    const minted = mintWispToken({
      userAgent: CHROME_CROS,
      ip: "198.51.100.42",
      secret: SECRET,
      ttlSec: 1800,
      now: t0,
    });
    expect(minted).not.toBeNull();
    expect(minted!.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(minted!.exp).toBe(t0 + 1800 * 1000);

    // Same /24 + same UA family passes.
    const ok = verifyWispToken(minted!.token, {
      userAgent: CHROME_CROS,
      ip: "198.51.100.99",
      checkIp: true,
      secrets: [SECRET],
      now: t0 + 60_000,
    });
    expect(ok).toEqual({ ok: true, nonce: minted!.nonce, exp: minted!.exp, ipMatch: true });

    // Different /24 reports ipMatch: false (passes when checkIp is false, rejects when true).
    const diffIpLoose = verifyWispToken(minted!.token, {
      userAgent: CHROME_CROS,
      ip: "203.0.113.5",
      checkIp: false,
      secrets: [SECRET],
      now: t0 + 60_000,
    });
    expect(diffIpLoose).toEqual({ ok: true, nonce: minted!.nonce, exp: minted!.exp, ipMatch: false });

    const diffIpStrict = verifyWispToken(minted!.token, {
      userAgent: CHROME_CROS,
      ip: "203.0.113.5",
      checkIp: true,
      secrets: [SECRET],
      now: t0 + 60_000,
    });
    expect(diffIpStrict).toEqual({ ok: false, reason: "ip" });

    // Different browser/OS family is rejected.
    expect(
      verifyWispToken(minted!.token, { userAgent: CHROME_WIN, secrets: [SECRET], now: t0 + 60_000 }),
    ).toEqual({ ok: false, reason: "ua" });
    expect(
      verifyWispToken(minted!.token, { userAgent: "curl/8.7.1", secrets: [SECRET], now: t0 + 60_000 }),
    ).toEqual({ ok: false, reason: "ua" });

    // Expired token is rejected.
    expect(
      verifyWispToken(minted!.token, { userAgent: CHROME_CROS, secrets: [SECRET], now: t0 + 1801_000 }),
    ).toEqual({ ok: false, reason: "expired" });

    // Tampered signature is rejected.
    const tampered = `${minted!.token.slice(0, -1)}${minted!.token.endsWith("A") ? "B" : "A"}`;
    expect(verifyWispToken(tampered, { userAgent: CHROME_CROS, secrets: [SECRET], now: t0 + 1000 })).toEqual({
      ok: false,
      reason: "sig",
    });

    // Previous secret still verifies during key rotation.
    expect(
      verifyWispToken(minted!.token, {
        userAgent: CHROME_CROS,
        secrets: ["new-rotated-secret", SECRET],
        now: t0 + 1000,
      }).ok,
    ).toBe(true);
  });

  test("extracts tokens cleanly from /wi/s/<tok>/ and /socket/s/<tok>/ URIs", () => {
    const minted = mintWispToken({ userAgent: CHROME_CROS, secret: SECRET })!;
    expect(extractWispTokenFromUri(`/wi/s/${minted.token}/`)).toBe(minted.token);
    expect(extractWispTokenFromUri(`/socket/s/${minted.token}/`)).toBe(minted.token);
    expect(extractWispTokenFromUri(`/wi/s/${minted.token}?foo=1`)).toBe(minted.token);
    expect(extractWispTokenFromUri("/wi/")).toBeNull();
    expect(extractWispTokenFromUri("/socket/")).toBeNull();
    expect(extractWispTokenFromUri("/wi/s/too-short/")).toBeNull();
  });

  test("uaFamily matches expected coarse browser|os pairs", () => {
    expect(wispUaFamily(CHROME_CROS)).toBe("cr|cros");
    expect(wispUaFamily(CHROME_WIN)).toBe("cr|win");
    expect(wispUaFamily("curl/8.7.1")).toBe("other|other");
  });
});
