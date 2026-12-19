// Makes the release key a loader mirror is signed with.
//
//   bun scripts/loader-key.ts [--out build/.release-key.json]     (BRAND=fern: build/.release-key-fern.json)
//
// The private half is written to a gitignored file and must be backed up: a
// copy only takes a build signed by a key it was built with, so without the
// file no existing copy can ever be updated again. The public half is printed
// for the profile's "keys" in backends.json. That list can hold several, which
// is how a key is replaced: add the new one, publish, and sign with it later.
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateKey } from "../build/loader/manifest.mjs";
import { arg } from "./loader-conf.ts";

const path = resolve(import.meta.dir, "..", arg("out") || `build/.release-key${process.env.BRAND === "fern" ? "-fern" : ""}.json`);
if (existsSync(path)) {
  console.error(`[loader-key] ${path} exists. Refusing to replace a key copies may depend on.`);
  process.exit(1);
}
const { publicKey, privateKey } = await generateKey();
writeFileSync(path, `${JSON.stringify(privateKey)}\n`, { mode: 0o600 });
console.log(`[loader-key] private key written to ${path} (back it up, never commit it)`);
console.log(`[loader-key] public key, for "keys" in the profile's loader block:\n${publicKey}`);
