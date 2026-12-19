import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ProxyFault } from "./proxy/faults";
import { chosenEngine } from "./stompEngine";
import { openStompTab, stompChosen } from "./stompTab";

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

test("only the stomp setting opens a tab on the second engine", () => {
  expect(stompChosen("stomp")).toBe(true);
  expect(stompChosen("default")).toBe(false);
  expect(stompChosen("")).toBe(false);
  expect(stompChosen("scramjet")).toBe(false);
  expect(chosenEngine("stomp")).toBe("stomp");
  expect(chosenEngine("default")).toBe("default");
});

test("the setting's default is the engine every release has had", async () => {
  const { DEFAULTS } = await import("./settings");
  expect(DEFAULTS.engine).toBe("default");
});

test("with no service worker the engine fails with SW01, once, and the tab is told", async () => {
  // bun has no navigator.serviceWorker, which is the browser this code refuses.
  const failures: unknown[] = [];
  const element = {} as HTMLIFrameElement;
  const tab = openStompTab(element, { start: () => {}, navigate: () => {} }, (err) => failures.push(err));
  // Asked before the engine's module has even loaded: held, not lost, not thrown.
  expect(() => {
    tab.go("https://example.com/");
    tab.back();
    tab.forward();
    tab.reload();
  }).not.toThrow();
  expect(tab.element).toBe(element);
  await new Promise((r) => setTimeout(r, 50));
  expect(failures).toHaveLength(1);
  expect(failures[0]).toBeInstanceOf(ProxyFault);
  expect((failures[0] as ProxyFault).code).toBe("SW01");
});

test("a tab that was closed before the engine answered is not told of its failure", async () => {
  const failures: unknown[] = [];
  const tab = openStompTab({} as HTMLIFrameElement, { start: () => {}, navigate: () => {} }, (err) => failures.push(err));
  tab.dispose();
  await new Promise((r) => setTimeout(r, 50));
  expect(failures).toHaveLength(0);
});
