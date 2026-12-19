import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DENY, scanDir, scanName, scanText } from "./flag-guard.mjs";

const root = resolve(import.meta.dir, "..");

test("every DENY token is caught in a planted file, in any case", () => {
  for (const { token } of DENY) {
    const hits = scanText("chunk.js", `var a="${token.toUpperCase()}";`);
    expect(hits.map((h: { token: string }) => h.token)).toContain(token);
  }
});

test("the allowlist lets the Legal address through and nothing else", () => {
  expect(scanText("bundle.js", 'mail:"admin@fern.best"')).toEqual([]);
  expect(scanText("bundle.js", 'mail:"ADMIN@FERN.BEST"')).toEqual([]);
  const hits = scanText("bundle.js", 'wisp:"wss://fern.best/w/",mail:"admin@fern.best"');
  expect(hits.length).toBe(1);
  expect(hits[0].context).toContain("wss://fern.best");
});

test("NAME_RULES fail a setup, proxy or transport name", () => {
  for (const name of ["setup-abc.js", "Proxy-Runtime.js", "vendor-transport-x.js", "proxy"]) expect(scanName(name).length).toBe(1);
  for (const name of ["vendor-net-core-abc.js", "urlcodec-abc.js", "index.html"]) expect(scanName(name)).toEqual([]);
});

test("PAIR_RULE fails a history call near the marker, and History.prototype in a document", () => {
  const pair = (text: string, name = "a.js") => scanText(name, text).filter((h: { rule: string }) => h.rule === "PAIR_RULE");
  expect(pair('w.__cherriHs={ps:history.pushState}').length).toBe(1);
  expect(pair(`history.replaceState(null,"");${" ".repeat(250)}__cherriHs`).length).toBe(1);
  expect(pair(`history.pushState(null,"");${" ".repeat(400)}__cherriHs`)).toEqual([]);
  expect(pair("var p=History.prototype.pushState", "index.html").length).toBe(1);
  expect(pair("var p=History.prototype.pushState", "index.svg").length).toBe(1);
  expect(pair("var p=History.prototype.pushState", "bundle.js")).toEqual([]);
});

test("scanDir walks a tree and reports names and contents with their path", () => {
  const dir = mkdtempSync(join(tmpdir(), "flags-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "proxy-codec-x.js"), "ok");
  writeFileSync(join(dir, "assets", "app.css"), ".a{background:url(/cloaks/x.png)}");
  writeFileSync(join(dir, "assets", "font.woff2"), "scramjet");
  writeFileSync(join(dir, "index.html"), "<meta content=__cherriHs><script>history.pushState()</script>");
  const hits = scanDir(dir).map((h: { file: string; rule: string }) => `${h.file} ${h.rule}`).sort();
  expect(hits).toEqual(["assets/app.css DENY", "assets/proxy-codec-x.js NAME_RULES", "index.html PAIR_RULE"]);
});

test("the real index.html passes PAIR_RULE", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  expect(scanText("index.html", html).filter((h: { rule: string }) => h.rule === "PAIR_RULE")).toEqual([]);
});

test("no app code under src/ builds a launch link with the old u key", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!/\.test\.[cm]?[jt]sx?$/.test(entry.name)) {
        const text = readFileSync(full, "utf8");
        if (text.includes("/?u=") || text.includes("/embed?u=")) offenders.push(full.slice(root.length + 1));
      }
    }
  };
  walk(join(root, "src"));
  expect(offenders).toEqual([]);
});
