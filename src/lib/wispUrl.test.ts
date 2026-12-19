import { expect, test } from "bun:test";
import { decodeWispUrl, encodeWispUrl, wispForBackend } from "./wispUrl";

const URL_ = "wss://shop.kristenblackburnvolleyballcamps.com/wi/";

test("round-trips", () => {
  expect(decodeWispUrl(encodeWispUrl(URL_))).toBe(URL_);
});

test("encoded form leaks neither the host nor the wss:// prefix", () => {
  const enc = encodeWispUrl(URL_);
  expect(enc).not.toContain("kristen");
  expect(enc).not.toContain(btoa("wss://").slice(0, 8));
});

test("empty and garbage decode to empty", () => {
  expect(encodeWispUrl("")).toBe("");
  expect(decodeWispUrl("")).toBe("");
  expect(decodeWispUrl("%%%")).toBe("");
});

test("the proxy uses the wisp listed with the pool entry the api settled on", () => {
  const apis = ["https://a.test", "https://b.test", "https://c.test"];
  const wisps = ["wss://w.a.test/wi/", "wss://w.b.test/wi/", ""];
  // The baked default is the first entry's; the api failed over to the second.
  expect(wispForBackend(wisps[0], apis[1], apis, wisps)).toBe(wisps[1]);
  expect(wispForBackend(wisps[1], apis[0], apis, wisps)).toBe(wisps[0]);
  // An address the user typed in Settings is theirs to keep.
  expect(wispForBackend("wss://mine.test/", apis[1], apis, wisps)).toBe("wss://mine.test/");
  // An entry with no wisp of its own, an api outside the pool, and a build with no pool change nothing.
  expect(wispForBackend(wisps[0], apis[2], apis, wisps)).toBe(wisps[0]);
  expect(wispForBackend(wisps[0], "https://elsewhere.test", apis, wisps)).toBe(wisps[0]);
  expect(wispForBackend("wss://only.test/", "", [], [])).toBe("wss://only.test/");
});
