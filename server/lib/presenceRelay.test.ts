import { expect, test } from "bun:test";
import {
  applyRelayedPresence,
  relayKey,
  relayKeyOk,
  relayUser,
  relayVisitor,
  takeRelayBatch,
} from "./presenceRelay";
import { clearPresence, countOnline, isUserOnline } from "./realtime";

test("a worker's heartbeats collect into one batch, each id once", () => {
  takeRelayBatch();
  relayUser("u1", null);
  relayUser("u1", "v-old");
  relayVisitor("v1");
  relayVisitor("v1");
  expect(takeRelayBatch()).toEqual({ users: ["u1"], visitors: ["v1"], signedIn: ["v-old"] });
  expect(takeRelayBatch()).toBeNull();
});

test("chat marks a batch as seen: users online, visitors counted, a signed-in browser counted once", () => {
  const before = countOnline();
  expect(applyRelayedPresence({ users: ["relay-user"], visitors: ["relay-v1", "relay-v2"] })).toBe(3);
  expect(isUserOnline("relay-user")).toBe(true);
  expect(countOnline()).toBe(before + 3);
  // relay-v2's browser signed in as relay-user.
  applyRelayedPresence({ users: ["relay-user"], signedIn: ["relay-v2"] });
  expect(countOnline()).toBe(before + 2);
  for (const id of ["relay-user", "anon:relay-v1"]) clearPresence(id);
});

test("a batch that is not lists of short strings marks nobody", () => {
  const before = countOnline();
  expect(applyRelayedPresence(null)).toBe(0);
  expect(applyRelayedPresence({ users: "everyone", visitors: [7, "", "x".repeat(65), { id: 1 }] })).toBe(0);
  expect(countOnline()).toBe(before);
});

test("only the derived key opens the relay", () => {
  expect(relayKeyOk(relayKey())).toBe(true);
  expect(relayKeyOk(relayKey().replace(/.$/, (c) => (c === "0" ? "1" : "0")))).toBe(false);
  expect(relayKeyOk("")).toBe(false);
  expect(relayKeyOk(undefined)).toBe(false);
  expect(relayKeyOk([relayKey()])).toBe(false);
});
