import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  authHeaders,
  clearSessionToken,
  getSessionToken,
  sessionUserId,
  setSessionToken,
} from "./session";

const g = globalThis as Record<string, unknown>;
const hadStorage = "localStorage" in g;
const savedStorage = g.localStorage;
let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

afterAll(() => {
  if (hadStorage) g.localStorage = savedStorage;
  else delete g.localStorage;
});

// Shaped like server/lib/auth.ts signJwt: base64url, no padding.
const token = (payload: unknown) =>
  `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

test("reads the user id out of a session token", () => {
  expect(sessionUserId(token({ sub: "u_123", username: "ann", iat: 1, exp: 2 }))).toBe("u_123");
  // Bodies that would need two and one characters of padding, and a name whose
  // encoding uses the url-safe alphabet ("-" here).
  expect(sessionUserId(token({ sub: "u_1", username: "a" }))).toBe("u_1");
  expect(sessionUserId(token({ sub: "u_1", username: "ab" }))).toBe("u_1");
  expect(sessionUserId(token({ sub: "u_12", username: "ÿþ?>" }))).toBe("u_12");
});

test("anything that is not a session token reads as signed out", () => {
  expect(sessionUserId(null)).toBeNull();
  expect(sessionUserId("")).toBeNull();
  expect(sessionUserId("not-a-token")).toBeNull();
  expect(sessionUserId("a.%%%.c")).toBeNull();
  expect(sessionUserId(token({ username: "ann" }))).toBeNull();
  expect(sessionUserId(token({ sub: 7 }))).toBeNull();
  expect(sessionUserId(token(null))).toBeNull();
});

// Every browser already signed in holds its token under this key: renaming
// it signs them all out.
test("the token lives under session_token", () => {
  expect(getSessionToken()).toBeNull();
  setSessionToken("tok-a");
  expect([...store]).toEqual([["session_token", "tok-a"]]);
  expect(getSessionToken()).toBe("tok-a");
  store.set("other", "kept");
  clearSessionToken();
  expect([...store]).toEqual([["other", "kept"]]);
  expect(getSessionToken()).toBeNull();
});

test("signed out there is no Authorization header", () => {
  expect(authHeaders()).toEqual({});
  expect(authHeaders(true)).toEqual({ "Content-Type": "application/json" });
});

test("signed in the header carries the token as it is now", () => {
  setSessionToken("tok-a");
  expect(authHeaders()).toEqual({ Authorization: "Bearer tok-a" });
  expect(authHeaders(true)).toEqual({
    "Content-Type": "application/json",
    Authorization: "Bearer tok-a",
  });
  setSessionToken("tok-b");
  expect(authHeaders().Authorization).toBe("Bearer tok-b");
});

test("each call returns its own object", () => {
  const a = authHeaders(true);
  a["X-Extra"] = "1";
  expect(authHeaders(true)).toEqual({ "Content-Type": "application/json" });
});

test("the id is read from the stored token when none is passed", () => {
  expect(sessionUserId()).toBeNull();
  setSessionToken(token({ sub: "u_9" }));
  expect(sessionUserId()).toBe("u_9");
});
