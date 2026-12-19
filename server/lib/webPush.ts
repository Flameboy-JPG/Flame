import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";

// Web Push without a library: RFC 8291 (message encryption), RFC 8188
// (aes128gcm content encoding) and RFC 8292 (VAPID). node:crypto has every
// primitive, and the whole thing is small enough that a dependency would
// be mostly wrapper. The RFC 8291 Appendix A vector is in the test.

export type PushSubscriptionRecord = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 60 * 60;

function b64url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

function info(label: string, ...parts: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from(label, "ascii"), Buffer.from([0]), ...parts]);
}

/** Encrypts `plaintext` for the subscription's keys. `salt` and `asPrivate`
 * exist so the RFC test vector can pin the random inputs. */
export function encryptPayload(
  plaintext: Buffer,
  p256dh: string,
  auth: string,
  opts: { salt?: Buffer; asPrivate?: Buffer } = {},
): Buffer {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04)
    throw new Error("p256dh must be an uncompressed P-256 point");
  if (authSecret.length !== 16) throw new Error("auth secret must be 16 bytes");

  const ecdh = createECDH("prime256v1");
  if (opts.asPrivate) ecdh.setPrivateKey(opts.asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = opts.salt ?? randomBytes(16);

  const ikm = Buffer.from(
    hkdfSync("sha256", shared, authSecret, info("WebPush: info", uaPublic, asPublic), 32),
  );
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, info("Content-Encoding: aes128gcm"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, info("Content-Encoding: nonce"), 12));

  // One record: the payload, then the 0x02 delimiter that marks the last one.
  const padded = Buffer.concat([plaintext, Buffer.from([2])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

export type VapidKeys = { publicKey: string; privateKey: string; subject: string };

// Public key is the 65-byte uncompressed point, private the 32-byte scalar,
// both base64url: the format `web-push generate-vapid-keys` prints, so keys
// made with that tool drop straight into .env.
export function readVapidKeys(env: NodeJS.ProcessEnv = process.env): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim() || "mailto:admin@localhost";
  if (!publicKey || !privateKey) return null;
  if (fromB64url(publicKey).length !== 65 || fromB64url(privateKey).length !== 32) return null;
  return { publicKey, privateKey, subject };
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

export function vapidAuthorization(
  keys: VapidKeys,
  endpoint: string,
  now: number = Date.now(),
): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(
    Buffer.from(
      JSON.stringify({
        aud,
        exp: Math.floor(now / 1000) + VAPID_TTL_SECONDS,
        sub: keys.subject,
      }),
    ),
  );
  const pub = fromB64url(keys.publicKey);
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64url(pub.subarray(1, 33)),
      y: b64url(pub.subarray(33, 65)),
      d: keys.privateKey,
    },
    format: "jwk",
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

export type PushResult = { ok: true } | { ok: false; status: number; gone: boolean };

/** Delivers one payload. `gone` means the subscription is dead and should be
 * dropped, which is what a 404 or 410 from the push service means. */
export async function sendWebPush(
  keys: VapidKeys,
  sub: PushSubscriptionRecord,
  payload: string,
  opts: { ttlSeconds?: number; fetchImpl?: typeof fetch } = {},
): Promise<PushResult> {
  const body = encryptPayload(Buffer.from(payload, "utf8"), sub.p256dh, sub.auth);
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      "Content-Length": String(body.length),
      TTL: String(opts.ttlSeconds ?? 60 * 60 * 24),
      Urgency: "high",
      Authorization: vapidAuthorization(keys, sub.endpoint),
    },
    body: new Uint8Array(body),
    // A push service that stalls used to hold the fan-out open indefinitely.
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return { ok: true };
  return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410 };
}
