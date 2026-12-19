import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The signer the deploy uses, so a manifest the server takes is one a copy would.
import { generateKey, sign } from "../../build/loader/manifest.mjs";
import { createReleaseStore, releaseReposFrom, verifiedSeq } from "./releaseManifest";

const { publicKey, privateKey } = await generateKey();
const other = await generateKey();

async function signed(seq: number, key = privateKey) {
  const m = JSON.stringify({ v: 1, seq, ref: "abc", sw: "x.js", dir: "b/", docs: [], boot: [], files: {} });
  return JSON.stringify({ s: await sign(new TextEncoder().encode(m), key), m });
}

const REPO = { repo: "o/r", branch: "main", keys: [publicKey] };

test("only a manifest signed by the repo's key is believed", async () => {
  expect(await verifiedSeq(await signed(5), [publicKey])).toBe(5);
  expect(await verifiedSeq(await signed(5, other.privateKey), [publicKey])).toBeNull();
  const tampered = JSON.parse(await signed(5));
  tampered.m = tampered.m.replace('"seq":5', '"seq":9');
  expect(await verifiedSeq(JSON.stringify(tampered), [publicKey])).toBeNull();
  for (const junk of ["", "{}", "not json", '{"s":1,"m":2}', "x".repeat(600_000)]) expect(await verifiedSeq(junk, [publicKey])).toBeNull();
});

test("the store takes only newer publishes and says when it does", async () => {
  const seen: number[] = [];
  const store = createReleaseStore({ repos: [REPO], onNew: (_r, seq) => seen.push(seq) });
  expect(await store.offer("o/r", await signed(10))).toBe("new");
  // A replay of the same or an older signed build is refused.
  expect(await store.offer("o/r", await signed(10))).toBe("old");
  expect(await store.offer("o/r", await signed(3))).toBe("old");
  expect(await store.offer("o/r", await signed(11, other.privateKey))).toBe("bad");
  expect(await store.offer("x/y", await signed(12))).toBe("bad");
  expect(await store.offer("o/r", await signed(12))).toBe("new");
  expect(store.get("o/r")?.seq).toBe(12);
  expect(seen).toEqual([10, 12]);
});

test("what was taken survives a restart, and is checked again on the way back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  const a = createReleaseStore({ repos: [REPO], dir });
  await a.offer("o/r", await signed(20));
  const b = createReleaseStore({ repos: [REPO], dir });
  await new Promise((r) => setTimeout(r, 20));
  expect(b.get("o/r")?.seq).toBe(20);
  writeFileSync(join(dir, "release-o__r.json"), await signed(99, other.privateKey));
  const c = createReleaseStore({ repos: [REPO], dir });
  await new Promise((r) => setTimeout(r, 20));
  expect(c.get("o/r")).toBeNull();
});

// backends.json is not in the repo (see backends.example.json): this checks the real one when it is here.
test.skipIf(!existsSync(join(import.meta.dir, "../../backends.json")))("the repos and keys come from every loader profile in backends.json", () => {
  const repos = releaseReposFrom(join(import.meta.dir, "../../backends.json"));
  const cherri = repos.find((r) => r.repo === "cherriunblocked/svg");
  expect(cherri?.keys.length).toBeGreaterThan(0);
  expect(releaseReposFrom("/nope.json")).toEqual([]);
});
