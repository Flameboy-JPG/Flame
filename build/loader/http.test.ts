import { expect, test } from "bun:test";
import { dechunk, parseHead, readResponse, requestBytes } from "./http.mjs";

const enc = new TextEncoder();
const dec = new TextDecoder();
/** A reader that hands out `text` in pieces of `size` bytes, then the end. */
function pieces(bytes: Uint8Array, size: number, hold = false) {
  let at = 0;
  return () => {
    if (at >= bytes.length) return hold ? new Promise<null>(() => {}) : Promise.resolve(null);
    const chunk = bytes.subarray(at, at + size);
    at += size;
    return Promise.resolve(chunk);
  };
}
const join = (...parts: (string | Uint8Array)[]) => {
  const bytes = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};

test("the request asks for a close and names the host", () => {
  const text = dec.decode(requestBytes("example.test:8080", "/a/b.js?x=1"));
  expect(text.startsWith("GET /a/b.js?x=1 HTTP/1.1\r\nHost: example.test:8080\r\n")).toBe(true);
  expect(text).toContain("Connection: close\r\n");
  expect(text.endsWith("\r\n\r\n")).toBe(true);
});

test("a body with a length is read, whatever the pieces it arrives in", async () => {
  const raw = join("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 11\r\n\r\nhello world");
  for (const size of [1, 7, 64, 4096]) {
    const res = await readResponse(pieces(raw, size));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(dec.decode(res.body)).toBe("hello world");
  }
});

test("it stops at the length when the server keeps the connection open", async () => {
  const raw = join("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
  const res = await readResponse(pieces(raw, 5, true));
  expect(dec.decode(res.body)).toBe("ok");
});

test("a chunked body is put back together", async () => {
  const raw = join("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "5\r\nhello\r\n", "6;ext=1\r\n world\r\n", "0\r\n\r\n");
  for (const size of [1, 3, 9, 4096]) expect(dec.decode((await readResponse(pieces(raw, size, true))).body)).toBe("hello world");
});

test("data that ends like the closing chunk does not end the body", async () => {
  // The first data chunk is the five bytes "0\r\n\r\n" itself.
  const raw = join("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "5\r\n0\r\n\r\n\r\n", "3\r\nend\r\n", "0\r\n\r\n");
  const first = raw.length - enc.encode("3\r\nend\r\n0\r\n\r\n").length;
  let step = 0;
  const read = () => Promise.resolve(step++ === 0 ? raw.subarray(0, first) : step === 2 ? raw.subarray(first) : null);
  expect(dec.decode((await readResponse(read)).body)).toBe("0\r\n\r\nend");
});

test("gzip is undone", async () => {
  const body = Bun.gzipSync(enc.encode("squeezed ".repeat(200)));
  const raw = join(`HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: ${body.length}\r\n\r\n`, body);
  expect(dec.decode((await readResponse(pieces(raw, 100))).body)).toBe("squeezed ".repeat(200));
});

test("a body with no framing runs to the close", async () => {
  const raw = join("HTTP/1.0 404 Not Found\r\n\r\ngone");
  const res = await readResponse(pieces(raw, 3));
  expect(res.status).toBe(404);
  expect(dec.decode(res.body)).toBe("gone");
});

test("a response cut short is an error, not a short file", async () => {
  await expect(readResponse(pieces(join("HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nshort"), 8))).rejects.toThrow("closed early");
  await expect(readResponse(pieces(join("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel"), 8))).rejects.toThrow("closed early");
  await expect(readResponse(pieces(join("HTTP/1.1 200 O"), 8))).rejects.toThrow("closed early");
  await expect(readResponse(pieces(join("SSH-2.0-OpenSSH\r\n\r\n"), 8))).rejects.toThrow("not a response");
});

test("more than the limit is refused", async () => {
  const raw = join("HTTP/1.1 200 OK\r\nContent-Length: 5000\r\n\r\n", new Uint8Array(5000));
  await expect(readResponse(pieces(raw, 512), { limit: 1024 })).rejects.toThrow("too large");
});

test("the pieces themselves", () => {
  expect(parseHead(enc.encode("HTTP/1.1 200 OK\r\nA: b\r\n"))).toBeNull();
  expect(dechunk(enc.encode("3\r\nab"))).toBeNull();
  expect(() => dechunk(enc.encode("zz\r\nab\r\n"))).toThrow("bad chunk");
});
