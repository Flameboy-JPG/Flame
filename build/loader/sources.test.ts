import { expect, test } from "bun:test";
import { encodeWispUrl } from "../../src/lib/wispUrl";
import { docFor, fill, firstOf, hide, httpTarget, show, timed, typeOf, usable } from "./sources.mjs";

test("a wisp address is kept the way the app's bundle keeps its own", () => {
  const url = "wss://tunnel.example.test/wi/";
  expect(hide(url)).toBe(encodeWispUrl(url));
  expect(hide(url)).not.toContain("wss");
  expect(show(hide(url))).toBe(url);
  expect(show("not base64 !!")).toBe("");
  expect(show(btoa("//:sptth"))).toBe("");
  // As a list is mapped: the index it is handed is not a pattern to match.
  expect([hide(url), hide(url)].map(show)).toEqual([url, url]);
  // A page keeps the hosts it can be shown from the same way.
  expect(show(hide("https://cdn.test/gh/a/b@main/"), /^https?:\/\//)).toBe("https://cdn.test/gh/a/b@main/");
  expect(show(hide("javascript:alert(1)"), /^https?:\/\//)).toBe("");
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a promise that takes too long is given up on", async () => {
  expect(await timed(Promise.resolve("in time"), 50)).toBe("in time");
  await expect(timed(sleep(200), 20)).rejects.toThrow("timeout");
});

test("the next source starts when one fails, without waiting", async () => {
  const tried: string[] = [];
  const t0 = Date.now();
  const got = await firstOf(["a", "b", "c"], async (source: string) => {
    tried.push(source);
    if (source !== "c") throw new Error("down");
    return `from ${source}`;
  }, 5000);
  expect(got).toBe("from c");
  expect(tried).toEqual(["a", "b", "c"]);
  expect(Date.now() - t0).toBeLessThan(1000);
});

test("a source that says nothing is not waited for, and is stopped once another delivers", async () => {
  const stopped: string[] = [];
  const got = await firstOf(["silent", "quick", "never asked"], (source: string, _alive: () => void, signal: AbortSignal) => {
    signal.addEventListener("abort", () => stopped.push(source));
    return source === "silent" ? new Promise(() => {}) : Promise.resolve(source);
  }, 30);
  expect(got).toBe("quick");
  expect(stopped).toEqual(["silent"]);
});

test("a source that is answering is not raced, however long it takes", async () => {
  const tried: string[] = [];
  const got = await firstOf(["slow", "spare"], async (source: string, alive: () => void) => {
    tried.push(source);
    alive();
    await sleep(120);
    return source;
  }, 20);
  expect(got).toBe("slow");
  expect(tried).toEqual(["slow"]);
});

test("a source that stops halfway hands over to the next", async () => {
  const got = await firstOf(["breaks", "spare"], async (source: string, alive: () => void) => {
    alive();
    await sleep(30);
    if (source === "breaks") throw new Error("cut off");
    return source;
  }, 10);
  expect(got).toBe("spare");
});

test("with every source failed there is nothing", async () => {
  await expect(firstOf(["a", "b"], () => Promise.reject(new Error("down")), 10)).rejects.toThrow("no source left");
  await expect(firstOf([], () => Promise.resolve(1), 10)).rejects.toThrow("no source left");
});

test("a base gets its commit", () => {
  expect(fill("https://cdn.test/gh/a/b@{ref}/", "abc123")).toBe("https://cdn.test/gh/a/b@abc123/");
});

test("a source that failed is left alone until the time is up", () => {
  const list = ["a", "b", "c"];
  const hour = 3_600_000;
  expect(usable(list, {}, 10 * hour, 6 * hour)).toEqual(list);
  expect(usable(list, { b: 9 * hour }, 10 * hour, 6 * hour)).toEqual(["a", "c"]);
  expect(usable(list, { b: 3 * hour }, 10 * hour, 6 * hour)).toEqual(list);
  expect(usable(list, { a: 9 * hour, b: 9 * hour, c: 9 * hour }, 10 * hour, 6 * hour)).toEqual([]);
});

test("only the entry is answered with a build's document", () => {
  const docs = ["index.svg", "index.html"];
  expect(docFor("index.svg", docs)).toBe("index.svg");
  expect(docFor("index.html", docs)).toBe("index.html");
  expect(docFor("", docs)).toBe("index.html");
  expect(docFor("", ["index.svg"])).toBe("index.svg");
  expect(docFor("assets/index.html", docs)).toBeNull();
  expect(docFor("x7/page", docs)).toBeNull();
});

test("a wisp stream is only ever opened for plain http", () => {
  expect(httpTarget("http://files.test/a/b.js?x=1")).toEqual({ host: "files.test", port: 80, path: "/a/b.js?x=1", hostHeader: "files.test" });
  expect(httpTarget("http://127.0.0.1:4712/x")).toMatchObject({ port: 4712, hostHeader: "127.0.0.1:4712" });
  expect(() => httpTarget("https://files.test/a")).toThrow("not plain http");
});

test("a file gets the type the page will accept", () => {
  expect(typeOf("assets/bundle-abc.js")).toBe("text/javascript");
  expect(typeOf("a/b.WASM")).toBe("application/wasm");
  expect(typeOf("index.svg")).toBe("image/svg+xml");
  expect(typeOf("assets/x.woff2")).toBe("font/woff2");
  expect(typeOf("LICENSE")).toBe("application/octet-stream");
});
