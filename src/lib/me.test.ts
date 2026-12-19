import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  ME_REFRESHED,
  getMe,
  getModAccess,
  getMyPermissions,
  isStaff,
  refreshMe,
  refreshMeFor,
} from "./me";

const g = globalThis as Record<string, unknown>;
const GLOBALS = ["window", "localStorage", "fetch"];
const saved = GLOBALS.map((k) => [k, k in g, g[k]] as const);

let store: Map<string, string>;
let calls: { path: string; auth: string }[];
let events: string[];
let respond: (path: string, auth: string) => Response;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  store = new Map([["session_token", "tok-a"]]);
  calls = [];
  events = [];
  respond = (path, auth) => json({ user: { id: auth, username: path } });
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  g.window = { dispatchEvent: (e: Event) => events.push(e.type) > 0 };
  g.fetch = async (path: string, init: { headers: { Authorization: string } }) => {
    const auth = init.headers.Authorization.replace("Bearer ", "");
    calls.push({ path, auth });
    return respond(path, auth);
  };
  refreshMe();
  events = [];
});

afterAll(() => {
  for (const [k, had, v] of saved) {
    if (had) g[k] = v;
    else delete g[k];
  }
});

test("callers at once and callers later share one request", async () => {
  const [a, b] = await Promise.all([getMe(), getMe()]);
  expect(a?.id).toBe("tok-a");
  expect(b).toBe(a);
  expect(await getMe()).toBe(a);
  expect(calls).toEqual([{ path: "/api/auth/me", auth: "tok-a" }]);
});

test("no token is nobody, with no request", async () => {
  store.delete("session_token");
  expect(await getMe()).toBeNull();
  expect(await getModAccess()).toBeNull();
  expect(await getMyPermissions()).toBeNull();
  expect(calls).toEqual([]);
});

test("another token never gets the previous user's answer", async () => {
  const first = getMe();
  // Signed in as someone else while the first request is still out.
  store.set("session_token", "tok-b");
  expect((await getMe())?.id).toBe("tok-b");
  expect((await first)?.id).toBe("tok-a");
  expect((await getMe())?.id).toBe("tok-b");
  expect(calls.map((c) => c.auth)).toEqual(["tok-a", "tok-b"]);
});

test("a refused token is an answer, a failure is not", async () => {
  respond = () => json({ error: "Unauthorized" }, 401);
  expect(await getMe()).toBeNull();
  expect(await getMe()).toBeNull();
  expect(calls.length).toBe(1);

  respond = () => json({ error: "boom" }, 500);
  await expect(getModAccess()).rejects.toThrow();
  respond = () => json({ panel: true, activity: false });
  expect((await getModAccess())?.panel).toBe(true);
  expect(calls.filter((c) => c.path === "/api/mod/access").length).toBe(2);
});

test("staff is a panel answer; signed out, refused or unknown is not", async () => {
  respond = () => json({ panel: true });
  expect(await isStaff()).toBe(true);
  refreshMe();
  respond = () => json({ panel: false, activity: true });
  expect(await isStaff()).toBe(false);
  refreshMe();
  respond = () => json({ error: "boom" }, 500);
  expect(await isStaff()).toBe(false);
  store.delete("session_token");
  expect(await isStaff()).toBe(false);
});

test("the three answers are fetched separately, once each", async () => {
  respond = (path) =>
    path === "/api/me/permissions"
      ? json({ permissions: 8, mediaRevoked: false })
      : path === "/api/mod/access"
        ? json({ panel: true, activity: true })
        : json({ user: { id: "u1", username: "x" } });
  await Promise.all([getMe(), getModAccess(), getMyPermissions(), getMyPermissions()]);
  expect((await getMyPermissions())?.permissions).toBe(8);
  expect((await getModAccess())?.activity).toBe(true);
  expect(calls.map((c) => c.path).sort()).toEqual([
    "/api/auth/me",
    "/api/me/permissions",
    "/api/mod/access",
  ]);
});

test("refreshMe drops the answers and tells the holders", async () => {
  respond = () => json({ user: { id: "u1", username: "x", email: null } });
  expect((await getMe())?.email).toBeNull();
  respond = () => json({ user: { id: "u1", username: "x", email: "a@b.c" } });
  expect((await getMe())?.email).toBeNull();
  refreshMe();
  expect(events).toEqual([ME_REFRESHED]);
  expect((await getMe())?.email).toBe("a@b.c");
  expect(calls.length).toBe(2);
});

test("refreshMeFor refreshes once per pushed frame", async () => {
  const frame = { type: "pfp_reset" };
  await getMe();
  refreshMeFor(frame);
  // The second listener of the same frame: the first one's refetch stands.
  const refetch = getMe();
  refreshMeFor(frame);
  expect(getMe()).toBe(refetch);
  expect(events).toEqual([ME_REFRESHED]);
  refreshMeFor({ type: "pfp_reset" });
  expect(events).toEqual([ME_REFRESHED, ME_REFRESHED]);
  await refetch;
  expect(calls.length).toBe(2);
});

test("a rotated token is stored and keeps the answer", async () => {
  respond = () => json({ token: "tok-new", user: { id: "u1", username: "x" } });
  expect((await getMe())?.id).toBe("u1");
  expect(store.get("session_token")).toBe("tok-new");
  await getMe();
  expect(calls.length).toBe(1);
});

test("a rotated token does not overwrite a newer sign-in", async () => {
  respond = () => json({ token: "tok-new", user: { id: "u1", username: "x" } });
  const first = getMe();
  store.set("session_token", "tok-b");
  await first;
  expect(store.get("session_token")).toBe("tok-b");
});
