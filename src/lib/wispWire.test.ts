import { expect, test } from "bun:test";
import { decodeWispReq, decodeWispRes, encodeWispReq, encodeWispRes } from "./wispWire";

test("wisp-token request and response round-trip through masked protobuf with zero plaintext leaks", () => {
  const req = { pass: "opaque-aead-pass-value", d: "device-payload-123" };
  const rawReq = encodeWispReq(req);
  const reqStr = Buffer.from(rawReq).toString("latin1");
  expect(reqStr).not.toContain("opaque-aead");
  expect(reqStr).not.toContain("device-payload");
  expect(decodeWispReq(rawReq)).toEqual(req);
  expect(decodeWispReq(encodeWispReq({}))).toEqual({});

  // Tampered blob fails integrity tag.
  const bad = new Uint8Array(rawReq);
  bad[24]! ^= 0xff;
  expect(decodeWispReq(bad)).toBeNull();

  const tok = `${"a".repeat(52)}.${"b".repeat(43)}`;
  const exp = 1_796_000_000_000;
  const rawOk = encodeWispRes({ status: "ok", token: tok, exp });
  const rawOff = encodeWispRes({ status: "off" });
  const rawCheck = encodeWispRes({ status: "check" });
  const rawFail = encodeWispRes({ status: "fail" });

  for (const buf of [rawOk, rawOff, rawCheck, rawFail]) {
    const s = Buffer.from(buf).toString("latin1");
    for (const leak of ["ok", "off", "check", "fail", "wisp", "Verification", "aaaaaaaa"]) {
      expect(s).not.toContain(leak);
    }
    expect(buf.length).toBeGreaterThan(140);
  }
  expect(decodeWispRes(rawOk)).toEqual({ status: "ok", token: tok, exp });
  expect(decodeWispRes(rawOff)).toEqual({ status: "off" });
  expect(decodeWispRes(rawCheck)).toEqual({ status: "check" });
  expect(decodeWispRes(rawFail)).toEqual({ status: "fail" });
  // Cross-domain decode rejected.
  expect(decodeWispRes(rawReq)).toBeNull();
  expect(decodeWispReq(rawOk)).toBeNull();
});
