import { describe, expect, test } from "bun:test";
import { accept, FORMAT, generateKey, parse, sha256, sign, verify } from "./manifest.mjs";

const enc = new TextEncoder();
const sample = (over: Record<string, unknown> = {}) => ({
  v: FORMAT,
  seq: 10,
  id: "abc1234",
  ref: "0123456789abcdef",
  dir: "b/",
  sw: "w.js",
  docs: ["index.svg"],
  boot: ["index.svg", "w.js"],
  files: { "index.svg": ["aGFzaA==", 10], "w.js": ["aGFzaA==", 20] },
  ...over,
});

describe("signature", () => {
  test("a manifest verifies with its key and with nothing else", async () => {
    const mine = await generateKey();
    const other = await generateKey();
    const bytes = enc.encode(JSON.stringify(sample()));
    const sig = await sign(bytes, mine.privateKey);
    expect(await verify(bytes, sig, [mine.publicKey])).toBe(true);
    // A retired key listed beside the live one must not get in the way.
    expect(await verify(bytes, sig, [other.publicKey, mine.publicKey])).toBe(true);
    expect(await verify(bytes, sig, [other.publicKey])).toBe(false);
    expect(await verify(bytes, sig, [])).toBe(false);
  });

  test("one changed byte, a cut signature or junk is refused", async () => {
    const { publicKey, privateKey } = await generateKey();
    const bytes = enc.encode(JSON.stringify(sample()));
    const sig = await sign(bytes, privateKey);
    const changed = bytes.slice();
    changed[5] ^= 1;
    expect(await verify(changed, sig, [publicKey])).toBe(false);
    expect(await verify(bytes, sig.slice(0, 40), [publicKey])).toBe(false);
    expect(await verify(bytes, "not base64 !!", [publicKey])).toBe(false);
    expect(await verify(bytes, sig, ["not a key"])).toBe(false);
  });
});

describe("parse", () => {
  test("a complete manifest comes back as it is", () => {
    expect(parse(JSON.stringify(sample())).seq).toBe(10);
  });

  test("a newer format is recognised without being read", () => {
    expect(parse(JSON.stringify({ v: FORMAT + 1, anything: true }))).toEqual({ v: FORMAT + 1 });
  });

  test("a manifest that names a file it does not list is refused", () => {
    expect(() => parse(JSON.stringify(sample({ sw: "missing.js" })))).toThrow("unlisted");
    expect(() => parse(JSON.stringify(sample({ boot: ["nope.css"] })))).toThrow("unlisted");
    expect(() => parse(JSON.stringify(sample({ warm: ["nope.woff2"] })))).toThrow("unlisted");
    expect(parse(JSON.stringify(sample({ warm: ["w.js"] }))).warm).toEqual(["w.js"]);
    expect(() => parse(JSON.stringify(sample({ seq: 0 })))).toThrow();
    expect(() => parse(JSON.stringify(sample({ files: { "index.svg": ["x"] } })))).toThrow();
    expect(() => parse("[]")).toThrow();
  });
});

test("only a higher sequence replaces the build a copy runs", () => {
  const m = parse(JSON.stringify(sample()));
  expect(accept(m, 9)).toBe("ok");
  expect(accept(m, 10)).toBe("old");
  expect(accept(m, 11)).toBe("old");
  expect(accept({ v: FORMAT + 1 }, 0)).toBe("format");
});

test("sha256 is the base64 form fetch's integrity option takes", async () => {
  expect(await sha256(enc.encode("abc"))).toBe("ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
});
