import { describe, expect, test } from "bun:test";
import {
  activeTypers,
  addPending,
  dropPending,
  getDmState,
  applySafetyNotice,
  isSafetyDismissed,
  pruneSafetyDismissed,
  conversationTitle,
  mergeOlder,
  removeMessage,
  sameReactions,
  toggleReactionLocal,
  unreadTotal,
  upsertConversation,
  upsertMessage,
  type DmConversation,
  type DmMessage,
} from "./dms";

const conv = (id: string, at: string | null, over: Partial<DmConversation> = {}): DmConversation => ({
  id,
  kind: "dm",
  name: null,
  ownerId: null,
  members: [
    { id: "me", username: "me" },
    { id: "u" + id, username: "user" + id, displayName: "User " + id },
  ],
  lastMessageAt: at,
  lastMessage: null,
  unread: 0,
  request: null,
  ...over,
});
const msg = (id: number, content = "hi"): DmMessage => ({
  id,
  fromUserId: "a",
  username: "a",
  avatarUrl: "",
  content,
  sentAt: "2026-01-01T00:00:00Z",
  replyToId: null,
});

describe("conversations", () => {
  test("upsert sorts newest first and keeps prev when unchanged", () => {
    const a = conv("a", "2026-01-01T00:00:00Z");
    const b = conv("b", "2026-01-02T00:00:00Z");
    const list = upsertConversation(upsertConversation([], a), b);
    expect(list.map((c) => c.id)).toEqual(["b", "a"]);
    expect(upsertConversation(list, { ...a })).toBe(list);
    expect(upsertConversation(list, { ...a, unread: 2 })[0].id).toBe("b");
  });
  test("unread total and titles", () => {
    expect(unreadTotal([conv("a", null, { unread: 2 }), conv("b", null, { unread: 3 })])).toBe(5);
    expect(conversationTitle(conv("a", null), "me")).toBe("User a");
    expect(conversationTitle(conv("a", null, { kind: "group", name: "Crew" }), "me")).toBe("Crew");
    expect(conversationTitle(conv("a", null, { kind: "group" }), "me")).toBe("User a");
  });
});

describe("messages", () => {
  test("upsert orders by id and ignores identical repeats", () => {
    const l = upsertMessage(upsertMessage([], msg(2)), msg(1));
    expect(l.map((m) => m.id)).toEqual([1, 2]);
    expect(upsertMessage(l, msg(2))).toBe(l);
    expect(upsertMessage(l, msg(2, "edited"))[1].content).toBe("edited");
  });
  test("remove and mergeOlder", () => {
    const l = [msg(3), msg(4)];
    expect(removeMessage(l, 9)).toBe(l);
    expect(removeMessage(l, 3).length).toBe(1);
    expect(mergeOlder(l, [msg(3), msg(1)]).map((m) => m.id)).toEqual([1, 3, 4]);
    expect(mergeOlder(l, [msg(4)])).toBe(l);
  });
  test("typers expire", () => {
    const t = [{ id: "a", username: "a", at: 1000 }];
    expect(activeTypers(t, 2000).length).toBe(1);
    expect(activeTypers(t, 6000).length).toBe(0);
  });
});

describe("reactions", () => {
  test("toggling adds, joins, leaves and drops an emptied group", () => {
    let g = toggleReactionLocal(undefined, "👍", "me");
    expect(g).toEqual([{ emoji: "👍", userIds: ["me"] }]);
    g = toggleReactionLocal(g, "👍", "you");
    expect(g[0].userIds).toEqual(["me", "you"]);
    g = toggleReactionLocal(g, "👍", "me");
    expect(g[0].userIds).toEqual(["you"]);
    expect(toggleReactionLocal(g, "👍", "you")).toEqual([]);
  });

  test("an upsert with the same reactions keeps the list, a changed one replaces it", () => {
    const m = { id: 1, fromUserId: "u", username: "u", avatarUrl: "", content: "x", sentAt: "t", replyToId: null } as DmMessage;
    const withR = { ...m, reactions: [{ emoji: "👍", userIds: ["a"] }] };
    const prev = [withR];
    expect(upsertMessage(prev, { ...withR, reactions: [{ emoji: "👍", userIds: ["a"] }] })).toBe(prev);
    expect(upsertMessage(prev, { ...withR, reactions: [] })[0].reactions).toEqual([]);
    expect(sameReactions(undefined, [])).toBe(true);
  });
});

describe("safety notices", () => {
  test("applySafetyNotice sets, dedupes and ignores unknown kinds", () => {
    const list = [conv("1", null)];
    const n = { kind: "grooming" as const, at: "2026-01-01T00:00:00Z" };
    const a = applySafetyNotice(list, "1", n);
    expect(a[0].safetyNotice).toEqual(n);
    expect(applySafetyNotice(a, "1", { ...n })).toBe(a);
    expect(applySafetyNotice(list, "nope", n)).toBe(list);
    expect(applySafetyNotice(list, "1", { kind: "x" as never, at: "" })).toBe(list);
    expect(applySafetyNotice(a, "1", null)[0].safetyNotice).toBeNull();
  });
  test("dismissals expire after 7 days and are pruned", () => {
    const now = 10 * 24 * 3600 * 1000;
    const map = { "a:grooming": now - 1000, "b:age_gap": now - 8 * 24 * 3600 * 1000 };
    expect(isSafetyDismissed(map, "a:grooming", now)).toBe(true);
    expect(isSafetyDismissed(map, "b:age_gap", now)).toBe(false);
    expect(pruneSafetyDismissed(map, now)).toEqual({ "a:grooming": now - 1000 });
    const live = { "a:grooming": now };
    expect(pruneSafetyDismissed(live, now)).toBe(live);
  });
});

test("a pending send shows until it is dropped, and only its own row goes", () => {
  const a = addPending("c1", "hello", null);
  const b = addPending("c1", "again", 7);
  expect(getDmState().pending.c1.map((p) => [p.content, p.replyToId])).toEqual([["hello", null], ["again", 7]]);
  dropPending("c1", a);
  expect(getDmState().pending.c1.map((p) => p.key)).toEqual([b]);
  const before = getDmState();
  dropPending("c1", a);
  expect(getDmState()).toBe(before);
  dropPending("c1", b);
  expect(getDmState().pending.c1).toEqual([]);
});
