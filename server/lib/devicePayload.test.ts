import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { mintDid } from "./auth";
import {
  MAX_DEVICE_PAYLOAD,
  deviceContext,
  parseDevicePayload,
  replyDid,
  withDid,
} from "./devicePayload";

const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

const valid = {
  v: 2,
  did: "0199f0aa-0000-7000-8000-000000000000.sig",
  lg: "a".repeat(64),
  hw: "0123456789abcdef0123456789abcdef",
  s: 13,
  ua: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)",
  ctx: { gpu: "ANGLE (Intel)", tz: "Europe/London", scr: "1366x768", dpr: 1.25, cores: 4, fr: 0, plat: "Chrome OS", mob: 0 },
  c: { canvas: "0a1b2c3d", fonts: "deadbeef" },
  hm: "0123456789abcdef",
  hb: "fedcba9876543210",
  hp: "00112233445566aa",
  x: 5,
  e: ["audio"],
  f: { t0: 1200, t1: 9000, kd: 14, pc: 0, fc: 2, pm: 30, it: 1 },
  tm: 85,
};

describe("parseDevicePayload", () => {
  test("a well-formed payload comes back as sent", () => {
    expect(parseDevicePayload(encode(valid))).toEqual(valid as never);
  });

  test("anything not a v2 object in base64url is null, and nothing throws", () => {
    expect(parseDevicePayload(undefined)).toBeNull();
    expect(parseDevicePayload(42)).toBeNull();
    expect(parseDevicePayload("")).toBeNull();
    expect(parseDevicePayload("!!not base64!!")).toBeNull();
    expect(parseDevicePayload(Buffer.from("{not json").toString("base64url"))).toBeNull();
    expect(parseDevicePayload(encode([1, 2]))).toBeNull();
    expect(parseDevicePayload(encode(null))).toBeNull();
    expect(parseDevicePayload(encode({ ...valid, v: 1 }))).toBeNull();
    expect(parseDevicePayload(encode({ ...valid, v: "2" }))).toBeNull();
  });

  test("over 8 KB encoded is refused before decoding", () => {
    const big = encode({ ...valid, ua: "x".repeat(MAX_DEVICE_PAYLOAD) });
    expect(big.length).toBeGreaterThan(MAX_DEVICE_PAYLOAD);
    expect(parseDevicePayload(big)).toBeNull();
  });

  test("wrong types read as empty, unknown keys are dropped", () => {
    const p = parseDevicePayload(
      encode({
        v: 2,
        did: 7,
        lg: "has spaces in it",
        hw: { not: "a string" },
        s: "15",
        ua: ["x"],
        ctx: { tz: 5, scr: "huge", fr: 3, mob: true, dpr: "2", evil: "<script>" },
        c: "nope",
        hm: "xyz",
        x: null,
        e: "audio",
        f: "fast",
        extra: "dropped",
      }),
    );
    expect(p).toEqual({
      v: 2,
      did: "",
      lg: "",
      hw: "",
      s: 0,
      ua: "",
      ctx: {},
      c: {},
      hm: "",
      hb: "",
      hp: "",
      x: 0,
      e: [],
      tm: 0,
    });
  });

  test("strings are cut, numbers clamped, maps capped", () => {
    const c: Record<string, string> = {};
    for (let i = 0; i < 100; i++) c[`k${i}`] = "0a1b2c3d";
    c["bad key!"] = "0a1b2c3d";
    c.badvalue = "zzzzzzzz";
    const p = parseDevicePayload(
      encode({
        ...valid,
        ua: "u".repeat(400),
        s: 99,
        x: 1e9,
        tm: -5,
        ctx: { gpu: "g".repeat(500), cores: 1e6, dpr: Infinity, qb: -3 },
        c,
        e: Array.from({ length: 40 }, () => "e".repeat(45)),
        f: { t0: 1e12, t1: -1, kd: 3.6, pc: "x", fc: 0, pm: 0, it: 7 },
      }),
    )!;
    expect(p.ua).toHaveLength(300);
    expect(p.s).toBe(15);
    expect(p.x).toBe(0xffff);
    expect(p.tm).toBe(0);
    expect(p.ctx.gpu).toHaveLength(200);
    expect(p.ctx.cores).toBe(1024);
    expect(p.ctx.qb).toBe(0);
    expect("dpr" in p.ctx).toBe(false);
    expect(Object.keys(p.c)).toHaveLength(64);
    expect(p.c["bad key!"]).toBeUndefined();
    expect(p.e).toHaveLength(32);
    expect(p.e[0]).toHaveLength(40);
    expect(p.f).toEqual({ t0: 3_600_000, t1: 0, kd: 4, pc: 0, fc: 0, pm: 0, it: 0 });
  });
});

describe("deviceContext", () => {
  const app = Fastify();
  let reply: FastifyReply;
  const req = (cookies: Record<string, string> = {}) =>
    ({ unsignCookie: app.unsignCookie, cookies }) as unknown as FastifyRequest;
  beforeAll(async () => {
    await app.register(cookie, { secret: "device-payload-test-secret" });
    await app.ready();
    reply = { signCookie: app.signCookie } as unknown as FastifyReply;
  });
  afterAll(() => app.close());

  test("the id comes from d, else the body, else the cookie; bad ones are skipped", () => {
    const a = mintDid(reply);
    const b = mintDid(reply);
    const c = mintDid(reply);
    const d = (did: string) => encode({ ...valid, did });
    expect(deviceContext(req({ cherri_dev: c.token }), { d: d(a.token), did: b.token }).did).toBe(a.id);
    expect(deviceContext(req({ cherri_dev: c.token }), { d: d("forged.sig"), did: b.token }).did).toBe(b.id);
    expect(deviceContext(req({ cherri_dev: c.token }), { did: "junk" }).didToken).toBe(c.token);
    expect(deviceContext(req(), {})).toEqual({
      did: null,
      didMinted: false,
      didToken: null,
      hw: null,
      fp: null,
      payload: null,
    });
    expect(deviceContext(req(), null).did).toBeNull();
  });

  test("hardware from d, else the loose field; typed or oversized keys are refused", () => {
    expect(deviceContext(req(), { d: encode(valid), hardware: "other", fingerprint: " fp1 " })).toMatchObject({
      hw: valid.hw,
      fp: "fp1",
    });
    expect(deviceContext(req(), { hardware: "hw2", fingerprint: "did:0199f0aa" })).toMatchObject({
      hw: "hw2",
      fp: null,
    });
    expect(deviceContext(req(), { hardware: "hw:x", fingerprint: "f".repeat(201) })).toMatchObject({
      hw: null,
      fp: null,
    });
  });

  test("withDid mints only when there is none, and replyDid hands back what the client lacks", () => {
    const a = mintDid(reply);
    const kept = deviceContext(req(), { d: encode({ ...valid, did: a.token }) });
    expect(withDid(kept, reply)).toBe(kept);
    expect(replyDid(kept)).toBeUndefined();

    const fromCookie = deviceContext(req({ cherri_dev: a.token }), {});
    expect(replyDid(fromCookie)).toBe(a.token);

    const minted = withDid(deviceContext(req(), {}), reply);
    expect(minted.didMinted).toBe(true);
    expect(minted.did).toMatch(/^[0-9a-f-]{36}$/);
    expect(replyDid(minted)).toBe(minted.didToken!);
  });
});
