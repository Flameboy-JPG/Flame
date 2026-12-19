// Finishes the manifest loader-pack.ts drafted: names the commit the files are
// at, stamps the sequence, signs it, and writes the one file a copy reads.
//
//   bun scripts/loader-sign.ts --ref <commit> [--out svg] [--key build/.release-key.json]
//   (BRAND=fern: svg-fern and build/.release-key-fern.json)
//
// m.json is an envelope, { s: signature, m: manifest text }: one request, so a
// mirror can never hand out a manifest and a signature of different ages.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse, sign, verify } from "../build/loader/manifest.mjs";
import { arg } from "./loader-conf.ts";

const root = resolve(import.meta.dir, "..");
const out = resolve(root, arg("out") || (process.env.BRAND === "fern" ? "svg-fern" : "svg"));
const die = (msg: string): never => {
  console.error(`[loader-sign] ${msg}`);
  process.exit(1);
};
const ref = arg("ref") || die("--ref <commit> is required");
const keyPath = resolve(root, arg("key") || `build/.release-key${process.env.BRAND === "fern" ? "-fern" : ""}.json`);
if (!existsSync(keyPath)) die(`no private key at ${keyPath} (bun scripts/loader-key.ts makes one; it is never committed)`);
const draftPath = join(out, "m.draft.json");
if (!existsSync(draftPath)) die(`no ${draftPath}: run loader-pack.ts first`);
const { keys, manifest: draft } = JSON.parse(readFileSync(draftPath, "utf8")) as { keys: string[]; manifest: Record<string, unknown> };
// The time of publishing: later builds get a higher number without anyone
// keeping count, and a copy refuses to go back to a lower one.
const text = JSON.stringify({ ...draft, ref, seq: Number(arg("seq")) || Date.now() });
parse(text);
const bytes = new TextEncoder().encode(text);
const s = await sign(bytes, JSON.parse(readFileSync(keyPath, "utf8")));
// Signed with a key no copy trusts, every copy would refuse the build and say
// nothing. Better to stop here.
if (!(await verify(bytes, s, keys))) die(`the key in ${keyPath} is not one of the profile's "keys"`);
writeFileSync(join(out, "m.json"), JSON.stringify({ s, m: text }));
rmSync(draftPath);
console.log(`[loader-sign] m.json: build ${draft.id} at ${ref}, ${bytes.length} bytes signed`);
