import { expect, test } from "bun:test";
import { STOMP_ASSETS, STOMP_DIR, STOMP_EPOXY_DIR, STOMP_RENAMES, servedName, shipped, sourceName } from "./stompPaths";

test("the folders are neutral and end in a slash", () => {
  for (const dir of [STOMP_DIR, STOMP_EPOXY_DIR]) {
    expect(dir).toMatch(/^\/[a-z0-9]+\/$/);
    expect(dir).not.toMatch(/setup|proxy|transport/i);
  }
  expect(STOMP_DIR).not.toBe(STOMP_EPOXY_DIR);
});

test("no served name is one flag-guard refuses", () => {
  // build/flag-guard.mjs NAME_RULES
  for (const to of Object.values(STOMP_RENAMES)) expect(to).not.toMatch(/setup|proxy|transport/i);
  for (const from of Object.keys(STOMP_RENAMES)) expect(from).toMatch(/setup|proxy|transport/i);
});

test("a renamed file is found again under the name it has in the package", () => {
  expect(servedName("transportWorker.js")).toBe("tw.js");
  expect(sourceName("tw.js")).toBe("transportWorker.js");
  expect(servedName("serviceWorker.js")).toBe("serviceWorker.js");
  expect(sourceName("serviceWorker.js")).toBe("serviceWorker.js");
});

test("the engine is told the new name", () => {
  expect(STOMP_ASSETS.transportWorker as string).toBe(STOMP_RENAMES["transportWorker.js"]);
});

test("maps, declarations and the pin's record are not shipped", () => {
  expect(shipped("controller.mjs")).toBe(true);
  expect(shipped("core.wasm")).toBe(true);
  expect(shipped("controller.mjs.map")).toBe(false);
  expect(shipped("types/hooks.d.ts")).toBe(false);
  expect(shipped("types\\hooks.d.ts")).toBe(false);
  expect(shipped("source.json")).toBe(false);
});
