import { describe, expect, test } from "bun:test";
import type { KeyboardEvent } from "react";
import { counterText, editorKeys, resolveEdit, type EditField } from "./inlineEdit";

const bio: EditField[] = [{ key: "bio", label: "Bio", type: "textarea", initial: "hello", maxLength: 10 }];
const email: EditField[] = [
  { key: "email", label: "Recovery email", type: "email", initial: "a@b.co" },
  { key: "password", label: "Current password", type: "password", required: "Enter your current password." },
];

describe("resolveEdit", () => {
  test("an untouched draft, or one that differs only by outer spaces, is unchanged", () => {
    expect(resolveEdit(bio, { bio: "hello" })).toEqual({ kind: "unchanged" });
    expect(resolveEdit(bio, { bio: "  hello\n" })).toEqual({ kind: "unchanged" });
  });

  test("a changed draft is saved trimmed, and blank is a value when nothing requires it", () => {
    expect(resolveEdit(bio, { bio: " hi " })).toEqual({ kind: "save", values: { bio: "hi" } });
    expect(resolveEdit(bio, { bio: "   " })).toEqual({ kind: "save", values: { bio: "" } });
  });

  test("over the limit names the field", () => {
    expect(resolveEdit(bio, { bio: "12345678901" })).toEqual({
      kind: "error",
      message: "Bio must be 10 characters or fewer.",
    });
  });

  test("a missing required field is reported before a bad format", () => {
    expect(resolveEdit(email, { email: "nope", password: "" })).toEqual({
      kind: "error",
      message: "Enter your current password.",
    });
    expect(resolveEdit(email, { email: "nope", password: "pw" })).toEqual({
      kind: "error",
      message: "That doesn't look like a valid email.",
    });
  });

  test("a password is sent as typed and a blank email is allowed", () => {
    expect(resolveEdit(email, { email: " ", password: " pw " })).toEqual({
      kind: "save",
      values: { email: "", password: " pw " },
    });
  });

  test("a missing draft key counts as blank", () => {
    expect(resolveEdit(email, {}).kind).toBe("error");
  });
});

test("counterText only appears near the limit", () => {
  expect(counterText(290, 350)).toBeNull();
  expect(counterText(291, 350)).toBe("291/350");
  expect(counterText(350, 350)).toBe("350/350");
});

describe("editorKeys", () => {
  const press = (key: string, opts: { shiftKey?: boolean; isComposing?: boolean; busy?: boolean } = {}) => {
    const calls: string[] = [];
    let prevented = false;
    const handler = editorKeys(opts.busy ?? false, () => calls.push("save"), () => calls.push("cancel"));
    handler({
      key,
      shiftKey: !!opts.shiftKey,
      nativeEvent: { isComposing: !!opts.isComposing },
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    return { calls, prevented };
  };

  test("Enter saves, Escape cancels", () => {
    expect(press("Enter")).toEqual({ calls: ["save"], prevented: true });
    expect(press("Escape").calls).toEqual(["cancel"]);
  });

  test("Shift+Enter and IME keys are left to the browser", () => {
    expect(press("Enter", { shiftKey: true })).toEqual({ calls: [], prevented: false });
    expect(press("Enter", { isComposing: true })).toEqual({ calls: [], prevented: false });
  });

  test("a held Enter does not save twice", () => {
    expect(press("Enter", { busy: true })).toEqual({ calls: [], prevented: true });
  });
});
