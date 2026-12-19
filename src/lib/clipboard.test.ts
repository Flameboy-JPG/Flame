import { afterEach, expect, test } from "bun:test";
import { copyText } from "./clipboard";

const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function setNavigator(value: unknown) {
  Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
}

afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "navigator", saved);
  else delete (globalThis as Record<string, unknown>).navigator;
});

test("a copy that lands is true and reaches the clipboard", async () => {
  const written: string[] = [];
  setNavigator({ clipboard: { writeText: async (t: string) => void written.push(t) } });
  expect(await copyText("hello")).toBe(true);
  expect(written).toEqual(["hello"]);
});

test("a refused copy is false, not a rejection", async () => {
  setNavigator({ clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) } });
  expect(await copyText("x")).toBe(false);
});

test("a clipboard that throws before returning a promise is false too", async () => {
  setNavigator({
    clipboard: {
      writeText: () => {
        throw new Error("sync");
      },
    },
  });
  expect(await copyText("x")).toBe(false);
});

test("no navigator.clipboard (insecure context) is false", async () => {
  setNavigator({});
  expect(await copyText("x")).toBe(false);
});
