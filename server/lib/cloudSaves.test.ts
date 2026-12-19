import { describe, expect, test } from "bun:test";
import { lsForResponse, splitLegacyBlob, stripDeviceLocalKeys } from "./cloudSaves";

describe("splitLegacyBlob", () => {
  test("one row per origin, from either map", () => {
    const rows = splitLegacyBlob(
      JSON.stringify({ "https://a": { k: "1" }, "https://b": { k: "2" } }),
      JSON.stringify({ "https://b": { db: {} }, "https://c": { db: {} } }),
    );
    expect(rows.map((r) => r.origin).sort()).toEqual(["https://a", "https://b", "https://c"]);
    const a = rows.find((r) => r.origin === "https://a")!;
    expect(JSON.parse(a.ls)).toEqual({ k: "1" });
    expect(a.idb).toBeNull();
    const c = rows.find((r) => r.origin === "https://c")!;
    expect(JSON.parse(c.ls)).toEqual({});
    expect(JSON.parse(c.idb!)).toEqual({ db: {} });
  });

  test("garbage in the legacy column yields no rows rather than a throw", () => {
    expect(splitLegacyBlob("not json", null)).toEqual([]);
    expect(splitLegacyBlob("[1,2]", "null")).toEqual([]);
  });
});

describe("stripDeviceLocalKeys", () => {
  test("drops the music queue, keeps everything else", () => {
    const ls = stripDeviceLocalKeys({
      cherri_music_queue_v1: "[...]",
      cherri_music_favs_v2: "[]",
      other: "x",
    });
    expect(ls).toEqual({ cherri_music_favs_v2: "[]", other: "x" });
  });

  test("drops the device ids, so an old row cannot hand one to another device", () => {
    const ls = stripDeviceLocalKeys<Record<string, string>>({
      cherri_dev: "id.sig",
      cherri_dev_hello: "1",
      cherri_device: "legacy",
      cherri_device_synced: "1",
      cherri_visitor_token: "v",
      cherri_bookmarks: "[]",
    });
    expect(ls).toEqual({ cherri_bookmarks: "[]" });
  });

  test("passes non-objects through", () => {
    expect(stripDeviceLocalKeys(null)).toBeNull();
    expect(stripDeviceLocalKeys([1])).toEqual([1]);
  });
});

describe("lsForResponse", () => {
  const roundTrip = (s: string) => JSON.stringify(stripDeviceLocalKeys(JSON.parse(s)));

  test("hands back the stored string itself when there is nothing to strip", () => {
    const stored = JSON.stringify({ a: 'q"uote', "1": "\u2028 é", nested: '{"k":1}' });
    expect(lsForResponse(stored)).toBe(stored);
    expect(lsForResponse(stored)).toBe(roundTrip(stored));
  });

  test("strips the queue from a row saved before uploads were stripped", () => {
    const stored = JSON.stringify({ keep: "1", cherri_music_queue_v1: "[1,2]" });
    expect(lsForResponse(stored)).toBe('{"keep":"1"}');
  });

  test("strips a device id from a row saved before the client skipped it", () => {
    const stored = JSON.stringify({ keep: "1", cherri_dev: "id.sig", cherri_device: "x", cherri_visitor_token: "v" });
    expect(lsForResponse(stored)).toBe('{"keep":"1"}');
  });

  test("the key name inside a value is left alone", () => {
    const stored = JSON.stringify({ note: "see cherri_music_queue" });
    expect(lsForResponse(stored)).toBe(roundTrip(stored));
  });
});
