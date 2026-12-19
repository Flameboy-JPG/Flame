import { expect, test } from "bun:test";
import { createECDH } from "node:crypto";
import {
  encryptPayload,
  generateVapidKeys,
  readVapidKeys,
  sendWebPush,
  vapidAuthorization,
} from "./webPush";

// RFC 8291, Appendix A: fixed keys and salt, known ciphertext.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

test("matches the RFC 8291 encryption vector", () => {
  const out = encryptPayload(Buffer.from(RFC.plaintext, "utf8"), RFC.uaPublic, RFC.auth, {
    salt: Buffer.from(RFC.salt, "base64url"),
    asPrivate: Buffer.from(RFC.asPrivate, "base64url"),
  });
  expect(out.toString("base64url")).toBe(RFC.body);
});

test("rejects malformed subscription keys", () => {
  expect(() => encryptPayload(Buffer.from("x"), "AAAA", RFC.auth)).toThrow();
  expect(() => encryptPayload(Buffer.from("x"), RFC.uaPublic, "AAAA")).toThrow();
});

test("VAPID keys round-trip through the env reader", () => {
  const keys = generateVapidKeys();
  const read = readVapidKeys({
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_SUBJECT: "mailto:ops@example.com",
  });
  expect(read?.publicKey).toBe(keys.publicKey);
  expect(read?.subject).toBe("mailto:ops@example.com");
  expect(readVapidKeys({})).toBeNull();
  expect(readVapidKeys({ VAPID_PUBLIC_KEY: "nope", VAPID_PRIVATE_KEY: "nope" })).toBeNull();
});

test("the VAPID header carries a JWT for the endpoint origin", () => {
  const keys = { ...generateVapidKeys(), subject: "mailto:ops@example.com" };
  const header = vapidAuthorization(keys, "https://push.example.com/send/abc", 1_700_000_000_000);
  expect(header.startsWith("vapid t=")).toBe(true);
  expect(header.endsWith(`, k=${keys.publicKey}`)).toBe(true);
  const jwt = header.slice("vapid t=".length, header.indexOf(", k="));
  const [h, c, sig] = jwt.split(".");
  expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  expect(claims.aud).toBe("https://push.example.com");
  expect(claims.sub).toBe("mailto:ops@example.com");
  expect(claims.exp).toBe(1_700_000_000 + 12 * 3600);
  expect(Buffer.from(sig, "base64url").length).toBe(64);
});

test("a 410 from the push service marks the subscription gone", async () => {
  const keys = { ...generateVapidKeys(), subject: "mailto:ops@example.com" };
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const sub = {
    endpoint: "https://push.example.com/send/abc",
    p256dh: ua.getPublicKey().toString("base64url"),
    auth: Buffer.alloc(16, 7).toString("base64url"),
  };
  const calls: { headers: Record<string, string>; bodyLength: number }[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    calls.push({ headers, bodyLength: (init?.body as Buffer).length });
    return new Response(null, { status: 410 });
  }) as typeof fetch;
  const result = await sendWebPush(keys, sub, JSON.stringify({ title: "hi" }), { fetchImpl });
  expect(result).toEqual({ ok: false, status: 410, gone: true });
  expect(calls[0].headers["Content-Encoding"]).toBe("aes128gcm");
  expect(calls[0].headers.Authorization.startsWith("vapid t=")).toBe(true);
  // 21-byte header, 65-byte key, ciphertext = payload + delimiter + 16-byte tag.
  expect(calls[0].bodyLength).toBe(21 + 65 + JSON.stringify({ title: "hi" }).length + 1 + 16);
});
