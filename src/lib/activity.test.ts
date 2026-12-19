import { afterEach, expect, test } from "bun:test";
import {
  activeFirst,
  fetchActivities,
  getActivity,
  ingestActivity,
  ingestPublicActivities,
  subscribeActivity,
  subscribeActivityFor,
} from "./activity";

test("members with a status move up, everyone else keeps their order", () => {
  const rows = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  ingestActivity("c", { kind: "page", title: "In chat", since: 0 });
  ingestActivity("e", { kind: "music", title: "Song", since: 0 });
  expect(activeFirst(rows).map((r) => r.id)).toEqual(["c", "e", "a", "b", "d"]);
  ingestActivity("c", null);
  expect(activeFirst(rows).map((r) => r.id)).toEqual(["e", "a", "b", "c", "d"]);
  ingestActivity("e", null);
});

test("only the ingested user's own subscribers are woken", () => {
  let mine = 0;
  let other = 0;
  const offMine = subscribeActivityFor("sub-a", () => mine++);
  const offOther = subscribeActivityFor("sub-b", () => other++);
  ingestActivity("sub-a", { kind: "page", title: "In chat", since: 1 });
  expect([mine, other]).toEqual([1, 0]);
  offMine();
  offOther();
  ingestActivity("sub-a", null);
  expect(mine).toBe(1);
});

test("an unchanged status is not re-announced, a changed one is", () => {
  let user = 0;
  let any = 0;
  const off = subscribeActivityFor("same-1", () => user++);
  const offAny = subscribeActivity(() => any++);
  const first = { kind: "music" as const, title: "Song", since: 5, track: { id: 1, title: "t", artist: "x" } };
  ingestActivity("same-1", first);
  // A poll hands back the same status as a brand new object.
  ingestActivity("same-1", JSON.parse(JSON.stringify(first)));
  expect([user, any]).toEqual([1, 1]);
  // The stored object stays the one subscribers already hold.
  expect(getActivity("same-1")).toBe(first);
  ingestActivity("same-1", { ...first, title: "Other song" });
  expect([user, any]).toEqual([2, 2]);
  ingestActivity("same-1", { ...first, title: "Other song", track: { id: 2, title: "t", artist: "x" } });
  expect(user).toBe(3);
  ingestActivity("same-1", null);
  // Clearing something already absent is not news either.
  ingestActivity("same-1", null);
  expect(user).toBe(4);
  off();
  offAny();
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a longer max age keeps a presence-driven refetch from re-asking", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ activities: {} }));
  }) as typeof fetch;
  const settle = () => new Promise((r) => setTimeout(r, 120));

  fetchActivities("tok", ["ttl-1"]);
  await settle();
  expect(urls.length).toBe(1);

  // Fresh under the default window and under a longer one.
  fetchActivities("tok", ["ttl-1"]);
  fetchActivities("tok", ["ttl-1"], 5 * 60_000);
  await settle();
  expect(urls.length).toBe(1);

  // Only a caller asking for a zero window sees it as stale.
  fetchActivities("tok", ["ttl-1"], 0);
  await settle();
  expect(urls.length).toBe(2);
});

test("the public snapshot fills strangers in without undoing newer pushes", () => {
  ingestPublicActivities(1_000, {
    "pub-a": { kind: "page", title: "In chat", since: 500 },
    "pub-b": { kind: "music", title: "Old song", since: 500 },
  });
  expect(getActivity("pub-a")?.title).toBe("In chat");
  // A friend's push lands after the snapshot was cached.
  ingestActivity("pub-b", { kind: "music", title: "New song", since: 2_000 });
  ingestPublicActivities(1_500, { "pub-b": { kind: "music", title: "Old song", since: 500 } });
  expect(getActivity("pub-b")?.title).toBe("New song");
  ingestActivity("pub-b", null);
});

test("a stranger who drops out of the snapshot is cleared, a fresher push is kept", () => {
  ingestPublicActivities(1_000, {
    "pub-c": { kind: "page", title: "In chat", since: 500 },
    "pub-d": { kind: "page", title: "On Cherri", since: 500 },
  });
  ingestActivity("pub-d", { kind: "page", title: "In chat", since: 3_000 });
  ingestActivity("pub-friend", { kind: "page", title: "Friends only", since: 500 });
  ingestPublicActivities(2_000, {});
  expect(getActivity("pub-c")).toBeNull();
  expect(getActivity("pub-d")?.title).toBe("In chat");
  // Never in a snapshot (friends-only scope): not the snapshot's to clear.
  expect(getActivity("pub-friend")?.title).toBe("Friends only");
  ingestActivity("pub-d", null);
  ingestActivity("pub-friend", null);
});
