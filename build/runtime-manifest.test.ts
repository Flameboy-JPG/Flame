import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateManifest, nonceThemeCss, themeKeysIn } from "./runtime-manifest.mjs";

const css = readFileSync(resolve(import.meta.dir, "../src/App.css"), "utf8");

test("every data-theme key App.css names gets a nonce of its own", () => {
  const keys = themeKeysIn(css);
  expect(keys).toContain("midnight");
  const { themes } = generateManifest(keys);
  expect(Object.keys(themes).sort()).toEqual([...keys].sort());
  const nonces = Object.values(themes);
  expect(new Set(nonces).size).toBe(nonces.length);
  for (const nonce of nonces) expect(nonce).toMatch(/^[a-z0-9]{6}$/);
});

test("the nonced stylesheet names no theme and keeps every selector", () => {
  const { themes } = generateManifest(themeKeysIn(css));
  const out = nonceThemeCss(css, themes);
  for (const key of Object.keys(themes)) expect(out).not.toContain(`[data-theme="${key}"]`);
  const selectors = (text: string) => text.match(/\[data-theme="/g)?.length ?? 0;
  expect(selectors(out)).toBe(selectors(css));
});
