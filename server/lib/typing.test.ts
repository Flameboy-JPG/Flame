import { describe, expect, test } from "bun:test";
import {
  TYPING_FRAME_INTERVAL_MS,
  TYPING_HOLD_MS,
  createTypingBatcher,
  type TypingFrame,
} from "./typing";

// What src/pages/Chat.tsx does: one ping per 2.5 s of typing, and a name is
// dropped 3 s after the last frame that carried it.
const CLIENT_PING_MS = 2500;
const CLIENT_KEEP_MS = 3000;

function harness() {
  let t = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const frames: { at: number; room: string; ids: string[]; old: string }[] = [];
  const batcher = createTypingBatcher(
    (room: string, frame: TypingFrame) =>
      frames.push({ at: t, room, ids: frame.users.map((u) => u.userId), old: frame.userId }),
    {
      now: () => t,
      setTimeout: (fn, ms) => {
        timers.set(++seq, { at: t + ms, fn });
        return seq;
      },
      clearTimeout: (id) => void timers.delete(id as number),
    },
  );
  /** Runs every timer due up to `at`, in order, then lands the clock there. */
  const runTo = (at: number) => {
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > at) break;
      timers.delete(next[0]);
      t = next[1].at;
      next[1].fn();
    }
    t = at;
  };
  return { batcher, frames, runTo, timers };
}

describe("typing batcher", () => {
  test("a lone typer is sent at once, at the pace of their pings", () => {
    const h = harness();
    for (const at of [0, CLIENT_PING_MS, 2 * CLIENT_PING_MS]) {
      h.runTo(at);
      h.batcher.ping("general", "a", "Ann");
    }
    h.runTo(60_000);
    expect(h.frames.map((f) => f.at)).toEqual([0, 2500, 5000]);
    expect(h.frames.every((f) => f.ids.join() === "a")).toBe(true);
  });

  test("ten typers in one second cost two frames, not ten", () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      h.runTo(i * 90);
      h.batcher.ping("general", `u${i}`, `User ${i}`);
    }
    h.runTo(TYPING_FRAME_INTERVAL_MS);
    expect(h.frames.map((f) => f.at)).toEqual([0, 1000]);
    expect(h.frames[1].ids).toHaveLength(10);
  });

  test("rooms are batched separately and a user is listed once", () => {
    const h = harness();
    h.batcher.ping("general", "a", "Ann");
    h.batcher.ping("general", "a", "Ann");
    h.batcher.ping("games", "b", "Bo");
    h.runTo(TYPING_FRAME_INTERVAL_MS);
    expect(h.frames).toEqual([
      { at: 0, room: "general", ids: ["a"], old: "a" },
      { at: 0, room: "games", ids: ["b"], old: "b" },
      { at: 1000, room: "general", ids: ["a"], old: "a" },
    ]);
  });

  test("a busy room never blinks a typer and never exceeds a frame a second", () => {
    const h = harness();
    // Six people typing steadily with unrelated phases and slightly different
    // paces, so their pings keep drifting across each other's frames.
    const typers = [0, 410, 990, 1300, 1999, 2480].map((offset, i) => ({
      id: `u${i}`,
      next: offset,
      every: CLIENT_PING_MS + i * 37,
    }));
    const END = 120_000;
    for (;;) {
      const due = typers.reduce((a, b) => (b.next < a.next ? b : a));
      if (due.next > END) break;
      h.runTo(due.next);
      h.batcher.ping("general", due.id, due.id);
      due.next += due.every;
    }
    h.runTo(END);

    for (let i = 1; i < h.frames.length; i++)
      expect(h.frames[i].at - h.frames[i - 1].at).toBeGreaterThanOrEqual(
        TYPING_FRAME_INTERVAL_MS,
      );
    for (const typer of typers) {
      const seen = h.frames.filter((f) => f.ids.includes(typer.id)).map((f) => f.at);
      const gaps = seen.slice(1).map((at, i) => at - seen[i]);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(CLIENT_KEEP_MS);
    }
  });

  test("a typer who stopped is not carried past the hold", () => {
    const h = harness();
    h.batcher.ping("general", "gone", "Gone");
    // Someone else keeps the room sending frames.
    for (let at = 500; at <= 10_000; at += 1000) {
      h.runTo(at);
      h.batcher.ping("general", "busy", "Busy");
    }
    h.runTo(20_000);
    const last = h.frames.filter((f) => f.ids.includes("gone")).at(-1)!;
    expect(last.at).toBeLessThanOrEqual(TYPING_HOLD_MS);
    expect(h.frames.at(-1)!.ids).toEqual(["busy"]);
  });

  test("stop removes a typer from every later frame", () => {
    const h = harness();
    h.batcher.ping("general", "a", "Ann");
    h.batcher.ping("general", "b", "Bo");
    h.batcher.stop("general", "a");
    h.runTo(TYPING_FRAME_INTERVAL_MS);
    expect(h.frames.map((f) => f.ids)).toEqual([["a"], ["b"]]);
    h.runTo(5000);
    h.batcher.ping("general", "c", "Cy");
    h.batcher.ping("general", "d", "Di");
    h.batcher.stop("general", "d");
    h.runTo(20_000);
    expect(h.frames.some((f) => f.ids.includes("d"))).toBe(false);
  });

  test("a room that goes quiet is forgotten, timers and all", () => {
    const h = harness();
    h.batcher.ping("general", "a", "Ann");
    h.batcher.ping("games", "b", "Bo");
    expect(h.batcher.roomCount()).toBe(2);
    h.runTo(TYPING_HOLD_MS + 2 * TYPING_FRAME_INTERVAL_MS);
    expect(h.batcher.roomCount()).toBe(0);
    expect(h.timers.size).toBe(0);
  });
  test("a build from before the batched frame is shown every typer in turn", () => {
    const h = harness();
    // Three people typing steadily. An old build reads only the typer named
    // at the top level, holds a name for 3 s, and skips a frame naming itself.
    const lastNamed = new Map<string, number>();
    let longestGap = 0;
    for (let at = 0; at <= 20_000; at += 100) {
      h.runTo(at);
      for (const [id, phase] of [["a", 0], ["b", 700], ["c", 1500]] as const) {
        if (at >= phase && (at - phase) % CLIENT_PING_MS === 0) h.batcher.ping("general", id, id);
      }
    }
    for (const f of h.frames) {
      expect(f.ids).toContain(f.old);
      if (f.at < 4000) { lastNamed.set(f.old, f.at); continue; }
      for (const id of ["a", "b", "c"]) longestGap = Math.max(longestGap, f.at - (lastNamed.get(id) ?? 0));
      lastNamed.set(f.old, f.at);
    }
    // Never more than the 3 s an old build keeps a name on screen.
    expect(new Set(h.frames.map((f) => f.old))).toEqual(new Set(["a", "b", "c"]));
    expect(longestGap).toBeLessThanOrEqual(3000);
  });
});
