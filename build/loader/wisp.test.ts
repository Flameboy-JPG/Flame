import { expect, test } from "bun:test";
import { CLOSE, connectPayload, CONNECT, CONTINUE, DATA, packet, parsePacket, wispConnect } from "./wisp.mjs";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A WebSocket that records what the client sends and lets the test play the server. */
function fakeSocket() {
  const sent: Uint8Array[] = [];
  type Socket = { onmessage: ((e: { data: ArrayBuffer }) => void) | null; onclose: (() => void) | null };
  const made: Socket[] = [];
  class Fake implements Socket {
    binaryType = "";
    onmessage: Socket["onmessage"] = null;
    onerror: (() => void) | null = null;
    onclose: Socket["onclose"] = null;
    constructor(public url: string) {
      made.push(this);
    }
    send(bytes: Uint8Array) {
      sent.push(bytes);
    }
    close() {}
  }
  const say = (bytes: Uint8Array) => made[0].onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
  return { WebSocketImpl: Fake as unknown as typeof WebSocket, sent, say, drop: () => made[0].onclose?.() };
}
const hello = () => packet(CONTINUE, 0, new Uint8Array([128, 0, 0, 0]));

test("a packet is type, little-endian stream id, payload", () => {
  expect([...packet(DATA, 0x01020304, new Uint8Array([9, 8]))]).toEqual([2, 4, 3, 2, 1, 9, 8]);
  expect([...connectPayload("ab", 443)]).toEqual([1, 0xbb, 0x01, 97, 98]);
  const back = parsePacket(packet(CLOSE, 7, new Uint8Array([2])).buffer)!;
  expect([back.type, back.stream, [...back.payload]]).toEqual([4, 7, [2]]);
  expect(parsePacket(new Uint8Array(3).buffer)).toBeNull();
});

test("nothing is sent before the server speaks, and the first thing sent is a CONNECT", async () => {
  const { WebSocketImpl, sent, say } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  // The /wi/ servers drop a client that greets them first.
  expect(sent.length).toBe(0);
  say(hello());
  const wisp = await pending;
  const stream = wisp.open("files.test", 80);
  expect(parsePacket(sent[0].buffer)).toMatchObject({ type: CONNECT, stream: 1 });
  expect([...sent[0].subarray(5)]).toEqual([...connectPayload("files.test", 80)]);
  stream.write(enc.encode("GET / HTTP/1.1\r\n\r\n"));
  expect(parsePacket(sent[1].buffer)).toMatchObject({ type: DATA, stream: 1 });
});

test("data arrives in order and a clean close ends the stream", async () => {
  const { WebSocketImpl, say } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  say(hello());
  const stream = (await pending).open("files.test", 80);
  say(packet(DATA, 1, enc.encode("one")));
  say(packet(DATA, 1, enc.encode("two")));
  say(packet(DATA, 9, enc.encode("someone else's")));
  say(packet(CLOSE, 1, new Uint8Array([2])));
  expect(dec.decode((await stream.read())!)).toBe("one");
  expect(dec.decode((await stream.read())!)).toBe("two");
  expect(await stream.read()).toBeNull();
});

test("two streams on one socket do not mix", async () => {
  const { WebSocketImpl, say } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  say(hello());
  const wisp = await pending;
  const a = wisp.open("a.test", 80);
  const b = wisp.open("b.test", 80);
  const waitB = b.read();
  say(packet(DATA, 2, enc.encode("for b")));
  say(packet(DATA, 1, enc.encode("for a")));
  expect(dec.decode((await waitB)!)).toBe("for b");
  expect(dec.decode((await a.read())!)).toBe("for a");
});

test("a refused host is an error, not an empty file", async () => {
  const { WebSocketImpl, say } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  say(hello());
  const stream = (await pending).open("10.0.0.1", 80);
  say(packet(CLOSE, 1, new Uint8Array([0x48])));
  await expect(stream.read()).rejects.toThrow("refused (0x48)");
});

test("something that is not a wisp server is turned away", async () => {
  const { WebSocketImpl, say } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  say(packet(DATA, 1, enc.encode("hi")));
  await expect(pending).rejects.toThrow("not a wisp server");
});

test("a socket that drops fails the streams waiting on it", async () => {
  const { WebSocketImpl, say, drop } = fakeSocket();
  const pending = wispConnect("wss://example.test/wi/", { WebSocketImpl });
  say(hello());
  const stream = (await pending).open("files.test", 80);
  const waiting = stream.read();
  drop();
  await expect(waiting).rejects.toThrow("socket closed");
});

test("no answer in time is a failure", async () => {
  const { WebSocketImpl } = fakeSocket();
  await expect(wispConnect("wss://example.test/wi/", { WebSocketImpl, timeout: 20 })).rejects.toThrow("no answer");
});
