import { expect, test } from "bun:test";
import { typersIn } from "./chatTyping";

test("reads the one-typer frame", () => {
  expect(typersIn({ type: "typing", userId: "u1", username: "ana" }, "me")).toEqual([
    { id: "u1", username: "ana" },
  ]);
});

test("reads the batched frame, without yourself or repeats", () => {
  const frame = {
    type: "typing",
    users: [
      { userId: "u1", username: "ana" },
      { userId: "me", username: "self" },
      { userId: "u2", username: "bo" },
      { userId: "u1", username: "ana" },
    ],
  };
  expect(typersIn(frame, "me")).toEqual([
    { id: "u1", username: "ana" },
    { id: "u2", username: "bo" },
  ]);
});

test("a frame naming nobody usable yields nothing", () => {
  expect(typersIn({ type: "typing", userId: "me", username: "self" }, "me")).toEqual([]);
  expect(typersIn({ type: "typing" }, "me")).toEqual([]);
  expect(typersIn({ type: "typing", users: [] }, "me")).toEqual([]);
  expect(typersIn({ type: "typing", users: [null, { userId: 7 }, { userId: "u3" }] }, "me")).toEqual([]);
  expect(typersIn(null)).toEqual([]);
});

test("a batched frame wins over stray top-level fields", () => {
  expect(
    typersIn({ type: "typing", userId: "u9", username: "old", users: [{ userId: "u1", username: "ana" }] }),
  ).toEqual([{ id: "u1", username: "ana" }]);
});
