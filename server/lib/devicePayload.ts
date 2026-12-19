import type { FastifyReply, FastifyRequest } from "fastify";
import { DID_COOKIE, didFromToken, mintDid } from "./auth";
import { cleanDeviceKey } from "./userDevices";

/** The device report register, login and /api/auth/device carry as `d`
 * (src/lib/signals.ts builds it). Every field is the client's word. */
export interface DevicePayloadV2 {
  v: 2;
  did: string;
  lg: string;
  hw: string;
  s: number;
  ua: string;
  ctx: {
    gpu?: string;
    tz?: string;
    locale?: string;
    scr?: string;
    dpr?: number;
    cores?: number;
    mem?: number;
    net?: string;
    fr?: 0 | 1 | 2;
    ao?: string;
    qb?: number;
    ub?: number;
    jh?: number;
    lk?: number;
    plat?: string;
    mob?: 0 | 1;
  };
  c: Record<string, string>;
  hm: string;
  hb: string;
  hp: string;
  x: number;
  e: string[];
  f?: { t0: number; t1: number; kd: number; pc: number; fc: number; pm: number; it: 0 | 1 };
  tm: number;
}

// The client caps itself at 3 KB; past this it is not our client.
export const MAX_DEVICE_PAYLOAD = 8 * 1024;
export const MAX_COMPONENTS = 64;
export const MAX_ERRORED = 32;

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;
const ID = /^[A-Za-z0-9_]{1,128}$/;
const HEX8 = /^[0-9a-f]{8}$/i;
const HEX16 = /^[0-9a-f]{16}$/i;
const COMPONENT = /^[A-Za-z0-9_.-]{1,40}$/;
const SCREEN = /^\d{1,5}x\d{1,5}$/;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const matching = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : "");
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: unknown, min: number, max: number) => (finite(v) ? Math.min(max, Math.max(min, v)) : min);

const CTX_STRINGS = { gpu: 200, tz: 64, locale: 35, net: 20, ao: 200, plat: 40 } as const;
const CTX_NUMBERS = {
  dpr: 16,
  cores: 1024,
  mem: 1024,
  qb: 64,
  ub: 64,
  jh: 64,
  lk: 64,
} as const;
const FORM_MS = 3_600_000;
const FORM_COUNT = 100_000;

/** The `d` field, decoded and checked field by field, or null. Unknown keys
 * are dropped, strings are cut to length, numbers are clamped, and a field of
 * the wrong type reads as empty, so nothing downstream sees a shape it did not
 * ask for. Never throws. */
export function parseDevicePayload(raw: unknown): DevicePayloadV2 | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_DEVICE_PAYLOAD || !B64URL.test(raw)) return null;
  let o: Obj | null;
  try {
    o = obj(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
  } catch {
    return null;
  }
  if (!o || o.v !== 2) return null;

  const ctxIn = obj(o.ctx) ?? {};
  const ctx: DevicePayloadV2["ctx"] = {};
  for (const [k, max] of Object.entries(CTX_STRINGS))
    if (typeof ctxIn[k] === "string") ctx[k as keyof typeof CTX_STRINGS] = (ctxIn[k] as string).slice(0, max);
  for (const [k, max] of Object.entries(CTX_NUMBERS))
    if (finite(ctxIn[k])) ctx[k as keyof typeof CTX_NUMBERS] = clamp(ctxIn[k], 0, max);
  if (typeof ctxIn.scr === "string" && SCREEN.test(ctxIn.scr)) ctx.scr = ctxIn.scr;
  if (ctxIn.fr === 0 || ctxIn.fr === 1 || ctxIn.fr === 2) ctx.fr = ctxIn.fr;
  if (ctxIn.mob === 0 || ctxIn.mob === 1) ctx.mob = ctxIn.mob;

  const c: Record<string, string> = {};
  let components = 0;
  for (const [k, v] of Object.entries(obj(o.c) ?? {})) {
    if (components >= MAX_COMPONENTS) break;
    if (COMPONENT.test(k) && typeof v === "string" && HEX8.test(v)) {
      c[k] = v.toLowerCase();
      components++;
    }
  }

  const fIn = obj(o.f);
  const f: DevicePayloadV2["f"] = fIn
    ? {
        t0: clamp(fIn.t0, 0, FORM_MS),
        t1: clamp(fIn.t1, 0, FORM_MS),
        kd: Math.round(clamp(fIn.kd, 0, FORM_COUNT)),
        pc: Math.round(clamp(fIn.pc, 0, FORM_COUNT)),
        fc: Math.round(clamp(fIn.fc, 0, FORM_COUNT)),
        pm: Math.round(clamp(fIn.pm, 0, FORM_COUNT)),
        it: fIn.it === 1 ? 1 : 0,
      }
    : undefined;

  return {
    v: 2,
    did: str(o.did, 200),
    lg: matching(o.lg, ID),
    hw: matching(o.hw, ID),
    s: Math.round(clamp(o.s, 0, 15)),
    ua: str(o.ua, 300),
    ctx,
    c,
    hm: matching(o.hm, HEX16).toLowerCase(),
    hb: matching(o.hb, HEX16).toLowerCase(),
    hp: matching(o.hp, HEX16).toLowerCase(),
    x: Math.round(clamp(o.x, 0, 0xffff)),
    e: (Array.isArray(o.e) ? o.e : [])
      .filter((v): v is string => typeof v === "string")
      .slice(0, MAX_ERRORED)
      .map((v) => v.slice(0, 40)),
    ...(f ? { f } : {}),
    tm: clamp(o.tm, 0, 60_000),
  };
}

/** What one request says about the device it came from. INTEL's assessSignup
 * and assessLogin take it as is. */
export interface DeviceContext {
  /** Raw device id, verified. */
  did: string | null;
  /** The server made `did` on this request: the client had none. */
  didMinted: boolean;
  /** The signed form of `did`, as the client keeps it. */
  didToken: string | null;
  /** The FingerprintJS visitor id (or its fb_ fallback). */
  hw: string | null;
  /** The legacy salted fingerprint. */
  fp: string | null;
  payload: DevicePayloadV2 | null;
}

/** The device facts in a request body: `d`, then the older loose fields.
 * The device id comes from `d.did`, else `did` (AI-chat guests send only that),
 * else the cookie. Never mints; see withDid. */
export function deviceContext(req: FastifyRequest, body: unknown): DeviceContext {
  const b = obj(body) ?? {};
  const payload = parseDevicePayload(b.d);
  const cookie = (req.cookies as Record<string, string | undefined> | undefined)?.[DID_COOKIE];
  for (const token of [payload?.did, b.did, cookie]) {
    const did = didFromToken(req, token);
    if (did) return { ...facts(b, payload), did, didMinted: false, didToken: token as string };
  }
  return { ...facts(b, payload), did: null, didMinted: false, didToken: null };
}

function facts(b: Obj, payload: DevicePayloadV2 | null) {
  return {
    hw: cleanDeviceKey(payload?.hw || b.hardware),
    fp: cleanDeviceKey(b.fingerprint),
    payload,
  };
}

/** `ctx` with a device id, minting one when the request carried none. */
export function withDid(ctx: DeviceContext, reply: FastifyReply): DeviceContext {
  if (ctx.did) return ctx;
  const { id, token } = mintDid(reply);
  return { ...ctx, did: id, didMinted: true, didToken: token };
}

/** The token a reply hands back for the client to adopt: one just minted, or
 * one it sent from somewhere other than `d` (its cookie, or an older store),
 * which is the one it should keep everywhere. Undefined when it already has it. */
export function replyDid(ctx: DeviceContext): string | undefined {
  if (!ctx.didToken) return undefined;
  return ctx.didMinted || ctx.didToken !== ctx.payload?.did ? ctx.didToken : undefined;
}
