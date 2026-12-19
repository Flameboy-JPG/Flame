import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { siteProof } from "./auth";
import {
  blockedLinkHosts,
  checkCommandLink,
  extractLinks,
  isBlockedIp,
  isCherriDocument,
  isJitsiHost,
  offersLinkByDm,
} from "./linkAllow";

test("extractLinks finds schemes, www and bare domains", () => {
  expect(extractLinks("see https://a.example.com/x, ok")).toEqual(["https://a.example.com/x"]);
  expect(extractLinks("go to www.example.org.")).toEqual(["https://www.example.org"]);
  expect(extractLinks("try foo.example.com/path!")).toEqual(["https://foo.example.com/path"]);
  expect(extractLinks("(http://x.io)")).toEqual(["http://x.io"]);
});

test("extractLinks leaves non-links alone", () => {
  expect(extractLinks("node.js is fine, e.g. this")).toEqual([]);
  expect(extractLinks("mail a@gmail.com")).toEqual([]);
  expect(extractLinks("example.community")).toEqual([]);
});

test("extractLinks sees through spaced-out links and newer TLDs", () => {
  expect(extractLinks("hummus . sys42 . net/invite/x")).toEqual(["https://hummus.sys42.net/invite/x"]);
  expect(extractLinks("d283k. cloudfront .net/ (delete spaces)")).toEqual(["https://d283k.cloudfront.net/"]);
  expect(extractLinks("https : //paste.c-net.org/x")).toEqual(["https://paste.c-net.org/x"]);
  expect(extractLinks("htt ps ://pluh.arvito.cfd/")).toEqual(["https://pluh.arvito.cfd/"]);
  expect(extractLinks("vtx.chat or bolt.new")).toEqual(["https://vtx.chat", "https://bolt.new"]);
});

test("extractLinks leaves spaced sentences alone", () => {
  expect(extractLinks("everybody. is. going. to. die")).toEqual([]);
  expect(extractLinks("close one. gg. me too")).toEqual([]);
  expect(extractLinks("this. is. real. lol. so")).toEqual([]);
});

test("isJitsiHost matches on the hostname only", () => {
  expect(isJitsiHost("meet.jit.si")).toBe(true);
  expect(isJitsiHost("jit.si")).toBe(true);
  expect(isJitsiHost("jitsi.example.org")).toBe(true);
  expect(isJitsiHost("notjit.si")).toBe(false);
  expect(isJitsiHost("spam.com")).toBe(false);
});

test("isCherriDocument recognises the real root document", () => {
  const html = readFileSync(path.join(import.meta.dir, "../../index.html"), "utf8");
  expect(isCherriDocument(html)).toBe(true);
  expect(isCherriDocument("<html><title>cherri</title></html>")).toBe(false);
  expect(isCherriDocument("<html><title>other</title>__cherriHs</html>")).toBe(false);
});

test("the root document carries the marker without the history pattern", () => {
  const html = readFileSync(path.join(import.meta.dir, "../../index.html"), "utf8");
  for (const s of ["History.prototype", "pushState", "replaceState"]) expect(html).not.toContain(s);
});

test("isCherriDocument also accepts Fern's title, and only exactly that", () => {
  expect(isCherriDocument("<html><title>fern</title>__cherriHs</html>")).toBe(true);
  expect(isCherriDocument("<html><title> Fern </title>__cherriHs</html>")).toBe(true);
  expect(isCherriDocument("<html><title>fern</title></html>")).toBe(false);
  expect(isCherriDocument("<html><title>ferns</title>__cherriHs</html>")).toBe(false);
  expect(isCherriDocument("<html><title>fern cherri</title>__cherriHs</html>")).toBe(false);
});

test("isBlockedIp covers private, loopback and mapped ranges", () => {
  for (const ip of ["127.0.0.2", "::ffff:10.0.0.1", "::ffff:7f00:1", "169.254.169.254", "fd00::1", "::1", "0.1.2.3", "junk"])
    expect(isBlockedIp(ip)).toBe(true);
  for (const ip of ["1.1.1.1", "2606:4700::1111"]) expect(isBlockedIp(ip)).toBe(false);
});

test("blockedLinkHosts passes jitsi and blocks internal addresses without fetching", async () => {
  expect(await blockedLinkHosts("join meet.jit.si/room")).toEqual([]);
  expect(await blockedLinkHosts("no links here")).toEqual([]);
  expect(await blockedLinkHosts("http://127.0.0.1/ and meet.jit.si")).toEqual(["127.0.0.1"]);
  expect(await blockedLinkHosts("http://[::ffff:127.0.0.1]/")).toEqual(["[::ffff:7f00:1]"]);
});

test("checkCommandLink finds the /check target the way the client does", () => {
  expect(checkCommandLink("/check example.com")).toBe("https://example.com");
  expect(checkCommandLink("/check lightspeed foo.gq/x")).toBe("https://foo.gq/x");
  expect(checkCommandLink("/check https://example.com")).toBe("https://example.com");
  expect(checkCommandLink("/check filters")).toBeNull();
  expect(checkCommandLink("hi /check example.com")).toBeNull();
});

test("offersLinkByDm needs a DM word and a link word, the second maybe in the parent", () => {
  const asked = () => "when is the link?";
  expect(offersLinkByDm("to breeze? can dm it", asked)).toBe(true);
  expect(offersLinkByDm("check DMS", asked)).toBe(true);
  expect(offersLinkByDm("dm me for the link")).toBe(true);
  expect(offersLinkByDm("i got the url, ill pm u")).toBe(true);
  expect(offersLinkByDm("Message me and I’ll send the link")).toBe(true);
});

test("offersLinkByDm leaves ordinary chat alone", () => {
  const asked = () => "when is the link?";
  expect(offersLinkByDm("to breeze? can dm it")).toBe(false);
  expect(offersLinkByDm("can someone dm me rq", () => "anyone on?")).toBe(false);
  expect(offersLinkByDm("the link is down")).toBe(false);
  expect(offersLinkByDm("soon", asked)).toBe(false);
  expect(offersLinkByDm("don't dm links, post them here")).toBe(false);
  expect(offersLinkByDm("we can't dm it", asked)).toBe(false);
  expect(offersLinkByDm("the link goes up at 5 pm")).toBe(false);
  // The parent is only read when the text has the DM half.
  expect(
    offersLinkByDm("hello", () => {
      throw new Error("read the parent");
    }),
  ).toBe(false);
});

test("a host that shows the gate page passes when it signs the nonce as this backend, and only then", async () => {
  // An address literal: no DNS, and a public one, so only fetch is faked.
  const fetched: string[] = [];
  const fake = spyOn(globalThis, "fetch").mockImplementation((async (input: URL | string) => {
    const url = new URL(String(input));
    fetched.push(url.pathname);
    if (url.pathname !== "/api/site/proof") return new Response("<title>Astronomy Basics</title>");
    const nonce = url.searchParams.get("n") ?? "";
    return new Response(url.hostname === "93.184.216.34" ? siteProof(nonce) : siteProof(`${nonce}x`));
  }) as typeof fetch);
  try {
    expect(await blockedLinkHosts("http://93.184.216.34/chat")).toEqual([]);
    expect(await blockedLinkHosts("http://93.184.216.35/chat")).toEqual(["93.184.216.35"]);
    expect(fetched).toEqual(["/chat", "/api/site/proof", "/chat", "/api/site/proof"]);
  } finally {
    fake.mockRestore();
  }
});
