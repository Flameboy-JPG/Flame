import { expect, test } from "bun:test";
import { parseMemberQuery } from "./memberQuery";

// What each filter matches is the server's job now, and is tested there
// against the filter this file used to hold: server/lib/memberQuery.test.ts.

test("@handle parses as an exact handle, not a text word", () => {
  const f = parseMemberQuery("@cherri");

  expect(f.exact).toEqual(["cherri"]);
  expect(f.text).toEqual([]);
});

test("@handle is lowercased, and repeats collect", () => {
  expect(parseMemberQuery("@CherriBot @x8r2").exact).toEqual(["cherribot", "x8r2"]);
});

test("a bare @ constrains nothing", () => {
  const f = parseMemberQuery("@");

  expect(f.exact).toEqual([]);
  expect(f.text).toEqual([]);
});

test("a quoted @handle stays literal text", () => {
  // Consistent with the existing rule that a quoted phrase is always text.
  const f = parseMemberQuery('"@cherri"');

  expect(f.exact).toEqual([]);
  expect(f.text).toEqual(["@cherri"]);
});

test("bare words are separate terms; a quoted phrase is one", () => {
  expect(parseMemberQuery("new name").text).toEqual(["new", "name"]);
  expect(parseMemberQuery('"Display Name"').text).toEqual(["display name"]);
});

test("filters parse into their own fields and the rest is reported", () => {
  const f = parseMemberQuery('role:"Junior Mod" badge:plus is:online no:bio is:nope after:whenever');

  expect(f.roles).toEqual(["junior mod"]);
  expect(f.badges).toEqual(["plus"]);
  expect(f.online).toBe(true);
  expect(f.hasBio).toBe(false);
  expect(f.unknown).toEqual(["is:nope", "after:whenever"]);
});
