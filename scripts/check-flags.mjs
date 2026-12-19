// bun run check:flags <dir>: the build's flag gate, run by hand on any tree.
import { existsSync } from "node:fs";
import { checkFlags } from "../build/flag-guard.mjs";

const dir = process.argv[2];
if (!dir || !existsSync(dir)) {
  console.error("usage: bun run check:flags <dir>");
  process.exit(2);
}
process.exit(checkFlags(dir, "check-flags") ? 1 : 0);
