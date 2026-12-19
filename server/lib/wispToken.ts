// Short-lived, statelessly verified Wisp access tickets minted after an Ahki
// browser check (or an existing valid _cv gate cookie). Verified locally by
// nginx on standalone epoxy-server edges and by Caddy on /socket* using only
// WISP_TOKEN_SECRET — never JWT_SECRET or CHECK_SECRET.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const KEY_DOMAIN = "ahki-wisp-v1";
export const DEFAULT_WISP_TOKEN_TTL_SEC = 1800; // 30 minutes
const MIN_TTL_SEC = 60;
const MAX_TTL_SEC = 86_400;
const MAX_TOKEN_LEN = 256;
const TOKEN_PATH_RE = /\/s\/([A-Za-z0-9_-]{16,180}\.[A-Za-z0-9_-]{40,46})(?:\/|$|\?)/;

const env = (name: string) => (process.env[name] ?? "").trim();

export function wispSecrets(): string[] {
  const cur = env("WISP_TOKEN_SECRET");
  const prev = env("WISP_TOKEN_SECRET_PREV");
  const out: string[] = [];
  if (cur) out.push(cur);
  if (prev && prev !== cur) out.push(prev);
  return out;
}

export function wispTokenEnabled(): boolean {
  return wispSecrets().length > 0;
}

export function wispTokenTtlSec(): number {
  const n = Number(env("WISP_TOKEN_TTL_SEC"));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WISP_TOKEN_TTL_SEC;
  return Math.min(MAX_TTL_SEC, Math.max(MIN_TTL_SEC, Math.round(n)));
}

export function wispTokenCheckIp(): boolean {
  return env("WISP_TOKEN_CHECK_IP") === "1";
}

/** Coarse browser + OS family, matching ahki-check's uaFamily() verbatim so
 * nginx/Caddy verifiers apply the exact same stack binding as _cv. */
export function wispUaFamily(ua: string): string {
  const s = ua || "";
  const browser =
    /Edg\//i.test(s) ? "edge" :
    /OPR\//i.test(s) ? "opera" :
    /Firefox\//i.test(s) ? "ff" :
    /Chrome\/|CriOS\//i.test(s) ? "cr" :
    /Safari\//i.test(s) ? "sf" : "other";
  const os =
    /CrOS/i.test(s) ? "cros" :
    /iPhone|iPad|iPod/i.test(s) ? "ios" :
    /Android/i.test(s) ? "and" :
    /Windows/i.test(s) ? "win" :
    /Macintosh|Mac OS X/i.test(s) ? "mac" :
    /Linux/i.test(s) ? "lin" : "other";
  return `${browser}|${os}`;
}

/** Normalizes a client IP to IPv4 /24 or IPv6 /64 so shared school/carrier NAT
 * pools stay stable while still preventing cross-network token sharing. */
export function normalizeWispNet(rawIp: string): string {
  let ip = (rawIp || "").trim().toLowerCase();
  if (!ip) return "";
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((n) => n > 255)) return "";
    return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }
  if (!ip.includes(":")) return "";
  const [left, right, extra] = ip.split("::");
  if (extra !== undefined) return "";
  const lParts = left ? left.split(":").filter(Boolean) : [];
  const rParts = right ? right.split(":").filter(Boolean) : [];
  const missing = 8 - (lParts.length + rParts.length);
  if (right !== undefined ? missing < 0 : missing !== 0) return "";
  const full = [...lParts, ...Array<string>(Math.max(0, missing)).fill("0"), ...rParts];
  if (full.length !== 8 || full.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return "";
  return `${full.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

function deriveKey(secret: string): Buffer {
  return createHmac("sha256", secret).update(KEY_DOMAIN).digest();
}

function ipTagFor(ip: string | undefined, key: Buffer): string {
  const net = normalizeWispNet(ip ?? "");
  if (!net) return "*";
  return createHmac("sha256", key).update(`ip:${net}`).digest("hex").slice(0, 12);
}

export interface MintWispTokenInput {
  userAgent: string;
  ip?: string;
  secret?: string;
  ttlSec?: number;
  now?: number;
}

export interface MintedWispToken {
  token: string;
  /** Expiry timestamp in milliseconds. */
  exp: number;
  nonce: string;
}

/** Mints a signed Wisp ticket (`<base64url(payload)>.<base64url(hmac)>`).
 * Payload is comma-delimited ASCII (`1,<expSec>,<uaFam>,<ipTag>,<nonce>`) so
 * nginx njs/Lua/sidecar verifiers can parse it without JSON overhead. */
export function mintWispToken(input: MintWispTokenInput): MintedWispToken | null {
  const secret = input.secret ?? wispSecrets()[0];
  if (!secret) return null;
  const nowMs = input.now ?? Date.now();
  const ttl = Math.min(MAX_TTL_SEC, Math.max(MIN_TTL_SEC, Math.round(input.ttlSec ?? wispTokenTtlSec())));
  const expSec = Math.floor(nowMs / 1000) + ttl;
  const key = deriveKey(secret);
  const uaFam = wispUaFamily(input.userAgent);
  const ipTag = ipTagFor(input.ip, key);
  const nonce = randomBytes(4).toString("hex");
  const body = Buffer.from(`1,${expSec},${uaFam},${ipTag},${nonce}`, "utf8").toString("base64url");
  const mac = createHmac("sha256", key).update(body).digest("base64url");
  return { token: `${body}.${mac}`, exp: expSec * 1000, nonce };
}

export type VerifyWispResult =
  | { ok: true; nonce: string; exp: number; ipMatch: boolean }
  | { ok: false; reason: "disabled" | "format" | "sig" | "expired" | "ua" | "ip" };

export interface VerifyWispTokenInput {
  userAgent?: string;
  ip?: string;
  checkIp?: boolean;
  secrets?: string[];
  now?: number;
}

export function verifyWispToken(raw: unknown, input: VerifyWispTokenInput = {}): VerifyWispResult {
  const secrets = input.secrets ?? wispSecrets();
  if (!secrets.length) return { ok: false, reason: "disabled" };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_TOKEN_LEN) {
    return { ok: false, reason: "format" };
  }
  const [body, mac, extra] = raw.split(".");
  if (!body || !mac || extra !== undefined) return { ok: false, reason: "format" };

  const got = Buffer.from(mac, "base64url");
  let matchedKey: Buffer | null = null;
  for (const secret of secrets) {
    const key = deriveKey(secret);
    const want = createHmac("sha256", key).update(body).digest();
    if (got.length === want.length && timingSafeEqual(got, want)) {
      matchedKey = key;
      break;
    }
  }
  if (!matchedKey) return { ok: false, reason: "sig" };

  let decoded: string;
  try {
    decoded = Buffer.from(body, "base64url").toString("utf8");
  } catch {
    return { ok: false, reason: "format" };
  }
  const parts = decoded.split(",");
  if (parts.length !== 5) return { ok: false, reason: "format" };
  const [ver, expStr, uaFam, ipTag, nonce] = parts;
  const expSec = Number(expStr);
  if (ver !== "1" || !Number.isInteger(expSec) || !nonce) return { ok: false, reason: "format" };

  const nowSec = Math.floor((input.now ?? Date.now()) / 1000);
  if (expSec <= nowSec) return { ok: false, reason: "expired" };
  if (input.userAgent !== undefined && uaFam !== wispUaFamily(input.userAgent)) {
    return { ok: false, reason: "ua" };
  }
  const ipMatch = ipTag === "*" || !input.ip || ipTag === ipTagFor(input.ip, matchedKey);
  if ((input.checkIp ?? wispTokenCheckIp()) && !ipMatch) {
    return { ok: false, reason: "ip" };
  }
  return { ok: true, nonce, exp: expSec * 1000, ipMatch };
}

/** Pulls `<token>` out of a tokenized Wisp path such as `/wi/s/<token>/` or
 * `/socket/s/<token>/`. Returns null when no `/s/<token>` segment is present. */
export function extractWispTokenFromUri(uri: unknown): string | null {
  if (typeof uri !== "string" || !uri) return null;
  const m = TOKEN_PATH_RE.exec(uri);
  return m ? m[1] : null;
}
