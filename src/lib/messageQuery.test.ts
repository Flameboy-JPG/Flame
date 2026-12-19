import { expect, test } from "bun:test";
import {
  parseMessageQuery,
  serializeMessageQuery,
  toSearchParams,
  usesStaffFilters,
} from "./messageQuery";

test("words and filters are pulled apart", () => {
  const f = parseMessageQuery('hello from:@Alice has:link mentions:bob in:#General "two words" author:bot');
  expect(f.words).toEqual(["hello", "two words"]);
  expect(f.from).toEqual(["Alice"]);
  expect(f.mentions).toEqual(["bob"]);
  expect(f.has).toEqual(["link"]);
  expect(f.in).toBe("general");
  expect(f.author).toBe("bot");
});

test("repeated keys add up, unknown and half-typed ones stay text or drop", () => {
  const f = parseMessageQuery("from:a from:b has:link has:link has:video from: https://x.com 12:30");
  expect(f.from).toEqual(["a", "b"]);
  expect(f.has).toEqual(["link"]);
  expect(f.words).toEqual(["https://x.com", "12:30"]);
});

test("serializing round-trips", () => {
  const text = 'hi "two words" from:@a mentions:@b has:gif during:2026-09-01 author:user in:#general';
  expect(serializeMessageQuery(parseMessageQuery(text))).toBe(text);
  expect(serializeMessageQuery(parseMessageQuery("in:all"))).toBe("in:all");
});

test("only staff filters count as staff filters", () => {
  expect(usesStaffFilters(parseMessageQuery("hello in:#general"))).toBe(false);
  expect(usesStaffFilters(parseMessageQuery("hello from:a"))).toBe(true);
  expect(usesStaffFilters(parseMessageQuery("before:2026-01-01"))).toBe(true);
});

test("params default to the current channel and read days in local time", () => {
  const out = toSearchParams(parseMessageQuery("hello from:a during:2026-09-01"), "general");
  if (!("params" in out)) throw new Error("expected params");
  const p = out.params;
  expect(p.get("q")).toBe("hello");
  expect(p.get("in")).toBe("general");
  expect(p.getAll("from")).toEqual(["a"]);
  expect(p.get("after")).toBe(new Date(2026, 8, 1).toISOString());
  expect(p.get("before")).toBe(new Date(2026, 8, 2).toISOString());
});

test("after: starts the next day, before: at the start of the day", () => {
  const out = toSearchParams(parseMessageQuery("after:2026-09-01 before:2026-09-10 in:all"), "general");
  if (!("params" in out)) throw new Error("expected params");
  expect(out.params.get("in")).toBe("all");
  expect(out.params.get("after")).toBe(new Date(2026, 8, 2).toISOString());
  expect(out.params.get("before")).toBe(new Date(2026, 8, 10).toISOString());
});

test("an unreadable date is reported, not sent", () => {
  expect(toSearchParams(parseMessageQuery("before:someday"), "general")).toEqual({ badDate: "someday" });
});
