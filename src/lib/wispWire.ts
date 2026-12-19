// Zero-dependency masked Protobuf wire codec for POST /api/check/wisp-token.
// Shared by the browser (src/lib/wispAuth.ts) and the Fastify route
// (server/routes/check.ts) so Wisp ticket requests and responses travel as
// opaque size-padded application/x-protobuf frames with zero readable strings.

export const WISP_WIRE_TYPE = "application/x-protobuf";
const WIRE_VER = 2;
const DOM_REQ = 7;
const DOM_RES = 8;

const K = new Uint32Array([
  0x5c3a8e19,
  0xd4172b6f,
  0x89f0c3a5,
  0x3174e2d1,
  0xa6b90547,
  0x72d81f83,
  0xe04c6a9d,
  0x1b9537cf,
]);

const enc = new TextEncoder();
const dec = new TextDecoder();
const rotl = (v: number, n: number): number => ((v << n) | (v >>> (32 - n))) >>> 0;

function randBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  crypto.getRandomValues(out);
  return out;
}

function u32le(b: Uint8Array, off: number): number {
  return (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0;
}

function init(salt: Uint8Array, domain: number): [number, number, number, number, number] {
  let s0 = (K[0]! ^ u32le(salt, 0) ^ Math.imul(domain | 0, 0x9e3779b1)) >>> 0;
  let s1 = (K[1]! ^ u32le(salt, 4) ^ K[4]!) >>> 0;
  let s2 = (K[2]! ^ u32le(salt, 8) ^ K[5]!) >>> 0;
  let s3 = (K[3]! ^ u32le(salt, 12) ^ K[6]!) >>> 0;
  let w = (K[7]! ^ Math.imul(domain + 23, 0x85ebca6b)) >>> 0;
  for (let i = 0; i < 20; i++) {
    s0 = (s0 + s1) >>> 0;
    s3 = rotl(s3 ^ s0, 16);
    s2 = (s2 + s3) >>> 0;
    s1 = rotl(s1 ^ s2, 12);
    s0 = (s0 + s1 + w) >>> 0;
    s3 = rotl(s3 ^ s0, 8);
    s2 = (s2 + s3) >>> 0;
    s1 = rotl(s1 ^ s2, 7);
    w = (w + 0x9e3779b9) >>> 0;
  }
  if ((s0 | s1 | s2 | s3) === 0) s0 = 0x6d2b79f5;
  return [s0, s1, s2, s3, w];
}

function mask(data: Uint8Array, salt: Uint8Array, domain: number): Uint8Array {
  const out = new Uint8Array(data.length);
  let [s0, s1, s2, s3, w] = init(salt, domain);
  for (let i = 0; i < data.length; i += 4) {
    w = (w + 0x9e3779b9) >>> 0;
    const ks = (Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) ^ w) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);

    out[i] = data[i]! ^ (ks & 0xff);
    if (i + 1 < data.length) out[i + 1] = data[i + 1]! ^ ((ks >>> 8) & 0xff);
    if (i + 2 < data.length) out[i + 2] = data[i + 2]! ^ ((ks >>> 16) & 0xff);
    if (i + 3 < data.length) out[i + 3] = data[i + 3]! ^ ((ks >>> 24) & 0xff);
  }
  return out;
}

function tag32(plain: Uint8Array, salt: Uint8Array, domain: number): number {
  const [s0, s1, s2, s3] = init(salt, domain ^ 0x5a);
  let h = (s0 ^ Math.imul(plain.length, 0x85ebca6b)) >>> 0;
  for (let i = 0; i < plain.length; i++) h = Math.imul(h ^ plain[i]!, 0x01000193) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h ^ s1 ^ s2 ^ s3) >>> 0;
}

class PbW {
  private b: Uint8Array;
  private n = 0;
  constructor(cap = 128) {
    this.b = new Uint8Array(cap);
  }
  private grow(extra: number) {
    if (this.n + extra <= this.b.length) return;
    let cap = this.b.length * 2;
    while (cap < this.n + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.b.subarray(0, this.n));
    this.b = next;
  }
  private varint(v: number) {
    let x = v < 0 ? v >>> 0 : Math.floor(v);
    this.grow(10);
    while (x >= 0x80) {
      this.b[this.n++] = (x & 0x7f) | 0x80;
      x = Math.floor(x / 128);
    }
    this.b[this.n++] = x & 0x7f;
  }
  uint(f: number, v: number) {
    this.varint((f << 3) | 0);
    this.varint(v);
  }
  bytes(f: number, d: Uint8Array) {
    this.varint((f << 3) | 2);
    this.varint(d.length);
    this.grow(d.length);
    this.b.set(d, this.n);
    this.n += d.length;
  }
  str(f: number, s: string) {
    if (s) this.bytes(f, enc.encode(s));
  }
  done(): Uint8Array {
    return this.b.subarray(0, this.n);
  }
}

class PbR {
  private p = 0;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
  }
  get eof(): boolean {
    return this.p >= this.b.length;
  }
  private varint(): number {
    let r = 0;
    let m = 1;
    for (let i = 0; i < 10; i++) {
      if (this.p >= this.b.length) throw new Error("eof");
      const x = this.b[this.p++]!;
      r += (x & 0x7f) * m;
      if ((x & 0x80) === 0) return r;
      m *= 128;
    }
    throw new Error("varint");
  }
  tag() {
    const t = this.varint();
    return { f: Math.floor(t / 8), w: t & 7 };
  }
  uint() {
    return this.varint();
  }
  bytes(): Uint8Array {
    const len = this.varint();
    if (len < 0 || this.p + len > this.b.length) throw new Error("len");
    const out = this.b.subarray(this.p, this.p + len);
    this.p += len;
    return out;
  }
  str(): string {
    return dec.decode(this.bytes());
  }
  skip(w: number) {
    if (w === 0) this.varint();
    else if (w === 1) this.p += 8;
    else if (w === 2) this.bytes();
    else if (w === 5) this.p += 4;
    else throw new Error("wire");
    if (this.p > this.b.length) throw new Error("eof");
  }
}

function wrap(plain: Uint8Array, domain: number, minPad: number, maxPad: number): Uint8Array {
  const salt = randBytes(16);
  const blob = mask(plain, salt, domain);
  const seq = tag32(plain, salt, domain);
  const padLen = minPad + (randBytes(1)[0]! % Math.max(1, maxPad - minPad + 1));
  const w = new PbW(blob.length + padLen + 48);
  w.uint(1, WIRE_VER);
  w.bytes(2, salt);
  w.bytes(3, blob);
  w.uint(4, Date.now());
  w.uint(5, seq);
  w.bytes(6, randBytes(padLen));
  return w.done();
}

function unwrap(raw: Uint8Array, domain: number): Uint8Array | null {
  try {
    const r = new PbR(raw);
    let ver = 0;
    let salt: Uint8Array | null = null;
    let blob: Uint8Array | null = null;
    let seq = -1;
    while (!r.eof) {
      const { f, w } = r.tag();
      if (f === 1 && w === 0) ver = r.uint();
      else if (f === 2 && w === 2) salt = r.bytes();
      else if (f === 3 && w === 2) blob = r.bytes();
      else if (f === 5 && w === 0) seq = r.uint() >>> 0;
      else r.skip(w);
    }
    if (ver !== WIRE_VER || !salt || salt.length !== 16 || !blob || seq < 0) return null;
    const plain = mask(blob, salt, domain);
    return tag32(plain, salt, domain) === seq ? plain : null;
  } catch {
    return null;
  }
}

export interface WispTokenReqWire {
  pass?: string;
  d?: string;
}

export type WispTokenResWire =
  | { status: "ok"; token: string; exp: number }
  | { status: "off" }
  | { status: "check" }
  | { status: "fail" };

export function encodeWispReq(req: WispTokenReqWire): Uint8Array {
  const w = new PbW(192);
  if (req.pass) w.str(1, req.pass);
  if (req.d) w.str(2, req.d);
  return wrap(w.done(), DOM_REQ, 24, 64);
}

export function decodeWispReq(raw: Uint8Array): WispTokenReqWire | null {
  const plain = unwrap(raw, DOM_REQ);
  if (!plain) return null;
  try {
    const r = new PbR(plain);
    const out: WispTokenReqWire = {};
    while (!r.eof) {
      const { f, w } = r.tag();
      if (f === 1 && w === 2) out.pass = r.str();
      else if (f === 2 && w === 2) out.d = r.str();
      else r.skip(w);
    }
    return out;
  } catch {
    return null;
  }
}

export function encodeWispRes(res: WispTokenResWire): Uint8Array {
  const w = new PbW(160);
  const code = res.status === "ok" ? 1 : res.status === "off" ? 2 : res.status === "check" ? 3 : 4;
  w.uint(1, code);
  if (res.status === "ok") {
    w.str(2, res.token);
    w.uint(3, res.exp);
  }
  const minPad = code === 1 ? 16 : 110;
  const maxPad = code === 1 ? 56 : 170;
  return wrap(w.done(), DOM_RES, minPad, maxPad);
}

export function decodeWispRes(raw: Uint8Array): WispTokenResWire | null {
  const plain = unwrap(raw, DOM_RES);
  if (!plain) return null;
  try {
    const r = new PbR(plain);
    let code = 0;
    let token = "";
    let exp = 0;
    while (!r.eof) {
      const { f, w } = r.tag();
      if (f === 1 && w === 0) code = r.uint();
      else if (f === 2 && w === 2) token = r.str();
      else if (f === 3 && w === 0) exp = r.uint();
      else r.skip(w);
    }
    if (code === 1 && token && exp) return { status: "ok", token, exp };
    if (code === 2) return { status: "off" };
    if (code === 3) return { status: "check" };
    if (code === 4) return { status: "fail" };
    return null;
  } catch {
    return null;
  }
}
