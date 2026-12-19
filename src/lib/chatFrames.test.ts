import { expect, test } from "bun:test";
import {
  HELD_FRAMES_MAX,
  MAX_MESSAGES_IN_MEMORY,
  appendMessage,
  applyStreamFrame,
  countNewerThan,
  createFrameHold,
  frameKind,
  type FrameMessage,
} from "./chatFrames";

const row = (id: number, content = `m${id}`): FrameMessage => ({ id, content });
const list = (...ids: number[]) => ids.map((id) => row(id));
const run = (prev: FrameMessage[], frames: object[]) => frames.reduce(applyStreamFrame<FrameMessage>, prev);

test("a new row is appended once", () => {
  const prev = list(1, 2);
  const next = applyStreamFrame(prev, row(3));
  expect(next.map((m) => m.id)).toEqual([1, 2, 3]);
  expect(applyStreamFrame(next, row(3))).toBe(next);
});

test("frames about rows that are not loaded hand back the same list", () => {
  const prev = list(1, 2);
  expect(applyStreamFrame(prev, { type: "reaction", messageId: 9, reactions: [] })).toBe(prev);
  expect(applyStreamFrame(prev, { type: "edit", messageId: 9, content: "x" })).toBe(prev);
  expect(applyStreamFrame(prev, { type: "delete", messageId: 9 })).toBe(prev);
  expect(applyStreamFrame(prev, { type: "something_new" })).toBe(prev);
  expect(applyStreamFrame(prev, { type: "poll_update" })).toBe(prev);
});

test("reaction, edit and delete change only their row", () => {
  const prev = list(1, 2, 3);
  const reacted = applyStreamFrame(prev, { type: "reaction", messageId: 2, reactions: ["r"] });
  expect(reacted[1].reactions).toEqual(["r"]);
  expect(reacted[0]).toBe(prev[0]);

  const edited = applyStreamFrame(prev, {
    type: "edit",
    messageId: 2,
    content: "new",
    editedAt: "2026-10-10T00:00:00.000Z",
  });
  expect(edited[1]).toEqual({ id: 2, content: "new", editedAt: "2026-10-10T00:00:00.000Z", linkCheckJson: undefined });

  // A /check card resolving sends no text.
  const card = applyStreamFrame(prev, { type: "edit", messageId: 2, linkCheckJson: "{}" });
  expect(card[1].content).toBe("m2");
  expect(card[1].linkCheckJson).toBe("{}");
  expect(typeof card[1].editedAt).toBe("string");

  expect(applyStreamFrame(prev, { type: "delete", messageId: 2 }).map((m) => m.id)).toEqual([1, 3]);
});

test("a held run lands as if each frame had arrived live", () => {
  const prev = list(1, 2);
  const frames = [
    row(3),
    { type: "edit", messageId: 3, content: "three", editedAt: "t" },
    row(4),
    { type: "delete", messageId: 1 },
    { type: "reaction", messageId: 4, reactions: ["r"] },
    row(5),
    { type: "delete", messageId: 5 },
  ];
  const out = run(prev, frames);
  expect(out.map((m) => [m.id, m.content])).toEqual([
    [2, "m2"],
    [3, "three"],
    [4, "m4"],
  ]);
  expect(out[2].reactions).toEqual(["r"]);
  // Twice over (a reconnect's gap-fill already brought the rows) changes nothing more.
  expect(run(out, frames).map((m) => m.id)).toEqual([2, 3, 4]);
});

test("a long run keeps the newest rows only", () => {
  const prev = list(1, 2, 3);
  const frames = Array.from({ length: MAX_MESSAGES_IN_MEMORY + 50 }, (_, i) => row(4 + i));
  const out = run(prev, frames);
  expect(out.length).toBe(MAX_MESSAGES_IN_MEMORY);
  expect(out[out.length - 1].id).toBe(MAX_MESSAGES_IN_MEMORY + 53);
  expect(out[0].id).toBe(54);
  expect(appendMessage(out, row(1000)).length).toBe(MAX_MESSAGES_IN_MEMORY);
});

test("countNewerThan counts what a batch added", () => {
  expect(countNewerThan(list(1, 2, 3, 4), 2)).toBe(2);
  expect(countNewerThan(list(1, 2), 2)).toBe(0);
  // A word-filter notice sits on a fraction just past the newest row.
  expect(countNewerThan([...list(1, 2), { id: 2.5 }], 2)).toBe(1);
});

test("frameKind tells list frames from poll nudges and from noise", () => {
  expect(frameKind(row(1))).toBe("list");
  expect(frameKind({ type: "reaction", messageId: 1 })).toBe("list");
  expect(frameKind({ type: "edit", messageId: 1 })).toBe("list");
  expect(frameKind({ type: "delete", messageId: 1 })).toBe("list");
  expect(frameKind({ type: "poll_update", pollId: "p1", totalVotes: 3 })).toBe("poll");
  expect(frameKind({ type: "poll_update" })).toBe(null);
  expect(frameKind({ type: "ping" })).toBe(null);
  expect(frameKind({ type: "hello" })).toBe(null);
  expect(frameKind({ type: "typing", users: [] })).toBe(null);
});

function hold() {
  const runs: number[][] = [];
  const h = createFrameHold((frames) => runs.push(frames.map((f) => (f as { id: number }).id)));
  return { h, runs };
}

test("shown, each frame is applied as it arrives", () => {
  const { h, runs } = hold();
  h.take(row(1));
  h.take({ type: "ping" });
  h.take(row(2));
  expect(runs).toEqual([[1], [2]]);
});

test("hidden, frames wait and land as one run in order on return", () => {
  const { h, runs } = hold();
  h.setShown(false);
  h.take(row(1));
  h.take({ type: "hello" });
  h.take(row(2));
  h.take(row(3));
  expect(runs).toEqual([]);
  h.setShown(true);
  expect(runs).toEqual([[1, 2, 3]]);
  // Nothing is applied twice, and live frames flow again.
  h.setShown(true);
  h.take(row(4));
  expect(runs).toEqual([[1, 2, 3], [4]]);
});

test("a full buffer is applied while still hidden", () => {
  const { h, runs } = hold();
  h.setShown(false);
  for (let i = 1; i <= HELD_FRAMES_MAX + 2; i++) h.take(row(i));
  expect(runs.length).toBe(1);
  expect(runs[0].length).toBe(HELD_FRAMES_MAX);
  h.setShown(true);
  expect(runs[1]).toEqual([HELD_FRAMES_MAX + 1, HELD_FRAMES_MAX + 2]);
});

test("flush applies early for a reconnect and clear drops a left room's frames", () => {
  const { h, runs } = hold();
  h.setShown(false);
  h.take(row(1));
  h.flush();
  expect(runs).toEqual([[1]]);
  h.take(row(2));
  h.clear();
  h.setShown(true);
  expect(runs).toEqual([[1]]);
});

test("a casino frame swaps the card without marking it edited", () => {
  const list: FrameMessage[] = [{ id: 1, content: "", casinoJson: '{"status":"playing"}' }];
  const next = applyStreamFrame(list, { type: "casino", messageId: 1, casinoJson: '{"status":"done"}' });
  expect(next[0].casinoJson).toBe('{"status":"done"}');
  expect(next[0].editedAt).toBeUndefined();
  expect(frameKind({ type: "casino", messageId: 1, casinoJson: "{}" })).toBe("list");
  // Crash repeats its card once a second; an unchanged one is no update.
  expect(applyStreamFrame(next, { type: "casino", messageId: 1, casinoJson: '{"status":"done"}' })).toBe(next);
  expect(applyStreamFrame(next, { type: "casino", messageId: 9, casinoJson: "{}" })).toBe(next);
});

test("a play frame rewrites its card without marking it edited, and a repeat changes nothing", () => {
  const list = [{ id: 1, content: "", playJson: "{}", editedAt: null }];
  const next = applyStreamFrame(list, { type: "play", messageId: 1, playJson: '{"status":"done"}' });
  expect(next[0].playJson).toBe('{"status":"done"}');
  expect(next[0].editedAt).toBeNull();
  expect(applyStreamFrame(next, { type: "play", messageId: 1, playJson: '{"status":"done"}' })).toBe(next);
  expect(applyStreamFrame(next, { type: "play", messageId: 2, playJson: "{}" })).toBe(next);
  expect(frameKind({ type: "play" })).toBe("list");
});
