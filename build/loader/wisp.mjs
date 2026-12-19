// A wisp v1 client, as small as fetching a file needs: one WebSocket, a TCP
// stream per request. The app's own proxy speaks wisp through epoxy or libcurl,
// which are megabytes of WASM; a copy that cannot reach the mirror has no way
// to get those yet.
//
// Never send the 32-byte "wisp magic" greeting the app used to send to /socket
// paths: the /wi/ servers this talks to do not expect it and drop the socket.
//
// ponytail: a stream sends one DATA packet (the request) and never waits for
// credit. The server's opening CONTINUE grants far more than that; add the
// per-stream CONTINUE accounting if a request body ever goes through here.

export const CONNECT = 1;
export const DATA = 2;
export const CONTINUE = 3;
export const CLOSE = 4;
const TCP = 1;

const encoder = new TextEncoder();

/** type (1 byte), stream id (4 bytes, little-endian), payload. */
export function packet(type, stream, payload = new Uint8Array(0)) {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, stream, true);
  out.set(payload, 5);
  return out;
}

/** stream type (1 byte), port (2 bytes, little-endian), hostname. */
export function connectPayload(host, port) {
  const name = encoder.encode(host);
  const out = new Uint8Array(3 + name.length);
  out[0] = TCP;
  new DataView(out.buffer).setUint16(1, port, true);
  out.set(name, 3);
  return out;
}

export function parsePacket(data) {
  const bytes = new Uint8Array(data);
  if (bytes.length < 5) return null;
  return { type: bytes[0], stream: new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, true), payload: bytes.subarray(5) };
}

/**
 * Opens the socket and waits for the server's first CONTINUE, which is how a
 * wisp server says it is one. Resolves to `{ open(host, port), close() }`;
 * `open` gives `{ write(bytes), read(): Promise<Uint8Array | null>, close() }`,
 * where `read` resolves null at the end and rejects if the server refused.
 */
export function wispConnect(url, { timeout = 8000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(url);
    ws.binaryType = "arraybuffer";
    const streams = new Map();
    let next = 1;
    let up = false;
    const fail = (why) => {
      clearTimeout(timer);
      for (const s of streams.values()) s.end(new Error(why));
      streams.clear();
      try {
        ws.close();
      } catch {
        // already closed
      }
      if (!up) reject(new Error(why));
    };
    const timer = setTimeout(() => fail("wisp: no answer"), timeout);
    ws.onerror = () => fail("wisp: socket error");
    ws.onclose = () => fail("wisp: socket closed");
    ws.onmessage = (event) => {
      const p = parsePacket(event.data);
      if (!p) return;
      if (!up) {
        if (p.type !== CONTINUE || p.stream !== 0) return fail("wisp: not a wisp server");
        up = true;
        clearTimeout(timer);
        resolve({ open, close: () => fail("wisp: closed") });
        return;
      }
      const s = streams.get(p.stream);
      if (!s) return;
      if (p.type === DATA) s.push(p.payload.slice());
      else if (p.type === CLOSE) {
        streams.delete(p.stream);
        // 0x01 and 0x02 are the two ordinary ends; anything else is the server
        // saying it could not or would not reach the host.
        s.end(s.got || p.payload[0] <= 2 ? null : new Error(`wisp: refused (0x${(p.payload[0] ?? 0).toString(16)})`));
      }
    };

    function open(host, port) {
      const id = next++;
      const queue = [];
      let waiting = null;
      let done = false;
      let error = null;
      const s = {
        got: 0,
        push(chunk) {
          s.got += chunk.length;
          if (waiting) {
            const w = waiting;
            waiting = null;
            w.resolve(chunk);
          } else queue.push(chunk);
        },
        end(why) {
          done = true;
          error = why;
          if (waiting) {
            const w = waiting;
            waiting = null;
            if (why) w.reject(why);
            else w.resolve(null);
          }
        },
      };
      streams.set(id, s);
      ws.send(packet(CONNECT, id, connectPayload(host, port)));
      return {
        write: (bytes) => ws.send(packet(DATA, id, bytes)),
        read: () => {
          if (queue.length) return Promise.resolve(queue.shift());
          if (done) return error ? Promise.reject(error) : Promise.resolve(null);
          return new Promise((res, rej) => (waiting = { resolve: res, reject: rej }));
        },
        close: () => {
          if (!streams.delete(id)) return;
          s.end(null);
          try {
            ws.send(packet(CLOSE, id, new Uint8Array([2])));
          } catch {
            // the socket went first
          }
        },
      };
    }
  });
}
