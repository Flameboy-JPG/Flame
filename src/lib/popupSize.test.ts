import { expect, test } from "bun:test";
import { preferredExtent } from "./popupSize";

test("a page that only fills the frame keeps the frame's size", () => {
  expect(preferredExtent({ viewport: 320, root: 320, rootScroll: 320, body: 320, bodyScroll: 320 })).toBe(320);
});

test("a body with a width of its own is what the popup wants, narrower or wider", () => {
  expect(preferredExtent({ viewport: 320, root: 320, rootScroll: 320, body: 300, bodyScroll: 300 })).toBe(300);
  // Wider than the frame: the body's box, and the root scrolls to show it.
  expect(preferredExtent({ viewport: 320, root: 320, rootScroll: 380, body: 380, bodyScroll: 380 })).toBe(380);
});

test("height follows the content, down as well as up", () => {
  // An auto-height root is as tall as its content, shorter than the frame.
  expect(preferredExtent({ viewport: 420, root: 196.4, rootScroll: 420, body: 196.4, bodyScroll: 196 })).toBe(197);
  expect(preferredExtent({ viewport: 420, root: 540, rootScroll: 540, body: 540, bodyScroll: 540 })).toBe(540);
});

test("content the root's own box does not cover still counts", () => {
  // A root pinned short with the content spilling out of the body.
  expect(preferredExtent({ viewport: 100, root: 60, rootScroll: 100, body: 60, bodyScroll: 410 })).toBe(410);
  // Positioned content that only the root's scroll extent sees.
  expect(preferredExtent({ viewport: 100, root: 100, rootScroll: 350, body: 100, bodyScroll: 100 })).toBe(350);
});

test("an empty document leaves the frame alone", () => {
  expect(preferredExtent({ viewport: 320, root: 320, rootScroll: 320, body: 0, bodyScroll: 0 })).toBe(320);
  expect(preferredExtent({ viewport: 420, root: 0, rootScroll: 420, body: 0, bodyScroll: 0 })).toBe(420);
});
