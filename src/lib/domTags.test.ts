import { describe, expect, test } from "bun:test";
import { isTypingElement, tagIs } from "./domTags";

// In an XML document (the SVG build) tagName keeps the case it was created
// with, so an input reports "input", not "INPUT". localName is the same in
// both kinds of document, and these stand-ins model each.
const el = (localName: string, extra: Record<string, unknown> = {}) => ({ localName, ...extra });

describe("tagIs", () => {
  test("matches whatever case the document reports", () => {
    expect(tagIs(el("input"), "input")).toBe(true);
    expect(tagIs(el("INPUT"), "input")).toBe(true);
    expect(tagIs(el("input"), "INPUT")).toBe(true);
  });
  test("any of several names", () => {
    expect(tagIs(el("iframe"), "input", "iframe")).toBe(true);
    expect(tagIs(el("div"), "input", "iframe")).toBe(false);
  });
  test("nothing is nothing", () => {
    expect(tagIs(null, "input")).toBe(false);
    expect(tagIs(undefined, "input")).toBe(false);
  });
});

describe("isTypingElement", () => {
  test("inputs, textareas and selects, in either case", () => {
    for (const n of ["input", "INPUT", "textarea", "TEXTAREA", "select", "SELECT"])
      expect(isTypingElement(el(n))).toBe(true);
  });
  test("editable content", () => {
    expect(isTypingElement(el("div", { isContentEditable: true }))).toBe(true);
    expect(isTypingElement(el("div", { isContentEditable: false }))).toBe(false);
  });
  test("buttons and the shadow host are not typing targets", () => {
    expect(isTypingElement(el("button"))).toBe(false);
    expect(isTypingElement(el("main"))).toBe(false);
    expect(isTypingElement(null)).toBe(false);
  });
});
