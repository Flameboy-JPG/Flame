import { expect, test } from "bun:test";
import {
  MAX_NOTE_LENGTH,
  MAX_TODOS,
  addTodo,
  moveItem,
  normalizeSizes,
  snapSize,
  normalizeNote,
  normalizeTodos,
  normalizeWidgets,
  toggleWidget,
  type Todo,
} from "./homeWidgets";

test("widgets: absent is the default, unknown and repeated are dropped, empty is kept", () => {
  expect(normalizeWidgets(undefined)).toEqual(["clock"]);
  expect(normalizeWidgets(["notes", "weather", "notes", 3])).toEqual(["notes"]);
  expect(normalizeWidgets([])).toEqual([]);
});

test("todos: malformed entries are dropped and the list is capped", () => {
  const good = { id: "a", text: "homework", done: false };
  expect(normalizeTodos([good, { id: "b" }, null, "x"])).toEqual([good]);
  expect(normalizeTodos("nope")).toEqual([]);
  const many = Array.from({ length: MAX_TODOS + 5 }, (_, i) => ({ id: String(i), text: "t", done: false }));
  expect(normalizeTodos(many)).toHaveLength(MAX_TODOS);
});

test("note is a capped string", () => {
  expect(normalizeNote(42)).toBe("");
  expect(normalizeNote("x".repeat(MAX_NOTE_LENGTH + 10))).toHaveLength(MAX_NOTE_LENGTH);
});

test("adding a todo trims, refuses blank and stops at the cap", () => {
  expect(addTodo([], "  read  ", "1")).toEqual([{ id: "1", text: "read", done: false }]);
  expect(addTodo([], "   ", "1")).toEqual([]);
  const full: Todo[] = Array.from({ length: MAX_TODOS }, (_, i) => ({ id: String(i), text: "t", done: false }));
  expect(addTodo(full, "more", "x")).toBe(full);
});

test("switching one on adds it at the end and keeps the rest in place", () => {
  expect(toggleWidget(["notes", "todo"], "clock", true)).toEqual(["notes", "todo", "clock"]);
  expect(toggleWidget(["clock", "notes"], "clock", true)).toEqual(["clock", "notes"]);
  expect(toggleWidget(["clock", "notes"], "clock", false)).toEqual(["notes"]);
});

test("sizes: unknown widgets and bad values are dropped, numbers are clamped", () => {
  expect(normalizeSizes(undefined)).toEqual({});
  expect(normalizeSizes({ clock: { w: 7, h: 0 }, weather: { w: 1, h: 1 }, notes: { w: "2", h: 1 } })).toEqual({
    clock: { w: 3, h: 1 },
  });
});

test("moving an item", () => {
  expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  const same = ["a"];
  expect(moveItem(same, 0, 5)).toBe(same);
});

test("a resize snaps to the nearest whole column and row", () => {
  const unit = { col: 200, row: 176, gap: 8 };
  // Half a column wider is not yet a column; most of one is.
  expect(snapSize({ w: 1, h: 1 }, 90, 0, unit, 3)).toEqual({ w: 1, h: 1 });
  expect(snapSize({ w: 1, h: 1 }, 130, 0, unit, 3)).toEqual({ w: 2, h: 1 });
  expect(snapSize({ w: 1, h: 1 }, 1000, 1000, unit, 3)).toEqual({ w: 3, h: 2 });
  expect(snapSize({ w: 3, h: 2 }, -1000, -1000, unit, 3)).toEqual({ w: 1, h: 1 });
  // One column on a phone: the width stays as it was.
  expect(snapSize({ w: 2, h: 1 }, 500, 200, unit, 1)).toEqual({ w: 2, h: 2 });
});
