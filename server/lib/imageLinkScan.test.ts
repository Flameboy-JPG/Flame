import { expect, test } from "bun:test";
import {
  decideImageLinkResult,
  IMAGE_LINK_UNAVAILABLE_ERROR,
  parseImageLinkVerdict,
  scanImageForLinks,
  type ImageLinkVerdict,
} from "./imageLinkScan";

test("parseImageLinkVerdict requires matching canary token and exact schema", () => {
  const valid = parseImageLinkVerdict(
    '{"token":"f00baa","has_link":true,"has_qr":false,"has_obfuscated_link":false,"prompt_injection":false,"urls":["https://example.com"],"reason":"url in screenshot"}',
    "f00baa",
  );
  expect(valid).toEqual({
    hasLink: true,
    hasQr: false,
    hasObfuscatedLink: false,
    promptInjection: false,
    urls: ["https://example.com"],
    reason: "url in screenshot",
  });

  // Wrong canary token rejected.
  expect(
    parseImageLinkVerdict(
      '{"token":"000000","has_link":false,"has_qr":false,"has_obfuscated_link":false,"prompt_injection":false,"urls":[],"reason":"ok"}',
      "f00baa",
    ),
  ).toBeNull();

  // Missing boolean field rejected.
  expect(
    parseImageLinkVerdict('{"token":"f00baa","has_link":false,"urls":[]}', "f00baa"),
  ).toBeNull();
});

test("decideImageLinkResult blocks QR codes, prompt injection, obfuscated links, and external URLs", async () => {
  const base: ImageLinkVerdict = {
    hasLink: false,
    hasQr: false,
    hasObfuscatedLink: false,
    promptInjection: false,
    urls: [],
    reason: "",
  };

  // Clean image passes in both modes.
  expect(await decideImageLinkResult(base, "chat")).toEqual({ blocked: false });
  expect(await decideImageLinkResult(base, "profile")).toEqual({ blocked: false });

  // QR code blocked in both modes.
  expect((await decideImageLinkResult({ ...base, hasQr: true }, "chat")).blocked).toBe(true);
  expect((await decideImageLinkResult({ ...base, hasQr: true }, "profile")).blocked).toBe(true);

  // Prompt injection inside image blocked in both modes.
  expect((await decideImageLinkResult({ ...base, promptInjection: true }, "chat")).blocked).toBe(true);

  // Obfuscated link blocked in both modes.
  expect((await decideImageLinkResult({ ...base, hasObfuscatedLink: true }, "chat")).blocked).toBe(true);

  // .gg invite blocked even when extractLinks doesn't parse leading-dot .gg.
  const invite = await decideImageLinkResult(
    { ...base, hasLink: true, urls: [".gg/coolserver"] },
    "chat",
    async () => [],
  );
  expect(invite.blocked).toBe(true);

  // Verified Cherri link allowed in chat, blocked in profile.
  const cherriVerdict: ImageLinkVerdict = {
    ...base,
    hasLink: true,
    urls: ["https://cherrion.top"],
  };
  expect(await decideImageLinkResult(cherriVerdict, "chat", async () => [])).toEqual({ blocked: false });
  expect((await decideImageLinkResult(cherriVerdict, "profile", async () => [])).blocked).toBe(true);

  // External link blocked in chat when blockedHosts refuses it.
  const external = await decideImageLinkResult(
    { ...base, hasLink: true, urls: ["https://proxy.example.com"] },
    "chat",
    async () => ["proxy.example.com"],
  );
  expect(external.blocked).toBe(true);
  if (external.blocked) expect(external.hosts).toEqual(["image:proxy.example.com"]);
});

test("scanImageForLinks fails closed on unavailable verdict unless failOpen is set", async () => {
  const buf = Buffer.from("fake");
  const closed = await scanImageForLinks(
    buf,
    { mode: "chat" },
    { configured: true, failOpen: false, inspect: async () => "unavailable" },
  );
  expect(closed).toEqual({
    blocked: true,
    unavailable: true,
    reason: IMAGE_LINK_UNAVAILABLE_ERROR,
  });

  const open = await scanImageForLinks(
    buf,
    { mode: "chat" },
    { configured: true, failOpen: true, inspect: async () => "unavailable" },
  );
  expect(open).toEqual({ blocked: false });

  // Skipped when AI gateway is unconfigured (local dev/tests).
  const unconfigured = await scanImageForLinks(
    buf,
    { mode: "chat" },
    { configured: false, inspect: async () => "unavailable" },
  );
  expect(unconfigured).toEqual({ blocked: false });
});
