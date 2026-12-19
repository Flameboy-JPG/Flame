// HTTP/1.1 GET over a byte stream, for the one case fetch() cannot serve: a
// request that has to leave through a wisp stream. Plain HTTP only. What comes
// back is checked against the signed manifest by the caller, so nothing here
// has to be trusted, only parsed.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function requestBytes(host, path) {
  return encoder.encode(
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nAccept-Encoding: gzip\r\nConnection: close\r\nUser-Agent: Mozilla/5.0\r\n\r\n`,
  );
}

function concat(chunks, total) {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function indexOf(bytes, pattern, from = 0) {
  outer: for (let i = from; i <= bytes.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) if (bytes[i + j] !== pattern[j]) continue outer;
    return i;
  }
  return -1;
}

const CRLF = encoder.encode("\r\n");
const HEAD_END = encoder.encode("\r\n\r\n");

/** `{ status, headers }` and where the body starts, or null while the head is incomplete. */
export function parseHead(bytes) {
  const end = indexOf(bytes, HEAD_END);
  if (end < 0) return null;
  const lines = decoder.decode(bytes.subarray(0, end)).split("\r\n");
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(lines[0])?.[1] ?? NaN);
  if (!Number.isInteger(status)) throw new Error("http: not a response");
  const headers = new Map();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status, headers, bodyAt: end + 4 };
}

/** The body out of chunked framing, or null while the last chunk has not arrived. */
export function dechunk(bytes) {
  const parts = [];
  let total = 0;
  let at = 0;
  for (;;) {
    const eol = indexOf(bytes, CRLF, at);
    if (eol < 0) return null;
    const size = parseInt(decoder.decode(bytes.subarray(at, eol)).split(";")[0], 16);
    if (!Number.isInteger(size) || size < 0) throw new Error("http: bad chunk");
    if (size === 0) return concat(parts, total);
    const start = eol + 2;
    if (start + size + 2 > bytes.length) return null;
    parts.push(bytes.subarray(start, start + size));
    total += size;
    at = start + size + 2;
  }
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Reads one response from `read()` (resolves a chunk, or null at the end).
 * Stops as soon as the body is complete instead of waiting for the close: a
 * server that ignores `Connection: close` would otherwise hold the caller.
 * `limit` caps what is buffered, so a wrong or hostile source cannot fill memory.
 */
export async function readResponse(read, { limit = 64 * 1024 * 1024 } = {}) {
  const chunks = [];
  let total = 0;
  let head = null;
  for (;;) {
    const chunk = await read();
    if (chunk) {
      chunks.push(chunk);
      total += chunk.length;
      if (total > limit) throw new Error("http: too large");
    }
    if (!head) {
      // Joined only until the head is in, which is the first chunk or two.
      head = parseHead(concat(chunks, total));
      if (!head) {
        if (!chunk) throw new Error("http: connection closed early");
        continue;
      }
    }
    const length = head.headers.has("content-length") ? Number(head.headers.get("content-length")) : null;
    const chunked = /chunked/i.test(head.headers.get("transfer-encoding") ?? "");
    const complete = !chunk || (chunked ? endsChunked(chunks) : length != null && total - head.bodyAt >= length);
    if (!complete) continue;
    const rest = concat(chunks, total).subarray(head.bodyAt);
    let body;
    if (chunked) {
      body = dechunk(rest);
      // The five closing bytes can also be the end of a data chunk.
      if (!body && chunk) continue;
    } else if (length != null) body = rest.length >= length ? rest.subarray(0, length) : null;
    else body = rest;
    if (!body) throw new Error("http: connection closed early");
    if (/gzip/i.test(head.headers.get("content-encoding") ?? "")) body = await gunzip(body);
    return { status: head.status, headers: head.headers, body };
  }
}

// "0\r\n\r\n" at the very end, possibly split across the last two chunks.
function endsChunked(chunks) {
  const tail = [];
  for (let i = chunks.length - 1; i >= 0 && tail.length < 5; i--)
    for (let j = chunks[i].length - 1; j >= 0 && tail.length < 5; j--) tail.unshift(chunks[i][j]);
  return tail.length === 5 && tail[0] === 48 && tail[1] === 13 && tail[2] === 10 && tail[3] === 13 && tail[4] === 10;
}
