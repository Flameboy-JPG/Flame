import { readdirSync, readFileSync, writeFileSync, renameSync, rmSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import JavaScriptObfuscator from "javascript-obfuscator";
import * as esbuild from "esbuild";
import { parseSync } from "vite";
import { GLOBAL_NAMES, SUFFIX, VENDOR_FILES, loadManifest } from "./runtime-manifest.mjs";
import { checkFlags } from "./flag-guard.mjs";

const RAW_TARGET = process.env.CHERRI_BUILD_TARGET;
const target = RAW_TARGET === "svg" ? "svg" : "normal";
const OUT_DIRS = { normal: "dist" + SUFFIX, svg: "dist-svg" + SUFFIX };
const portable = target === "svg" || process.env.VITE_BASE === "./";
const lead = portable ? "" : "/";
const distDir = resolve(process.cwd(), process.argv[2]?.trim() || OUT_DIRS[target]);

const manifest = loadManifest(target);
if (!manifest) {
  console.error(`postbuild: no manifest for target "${target}" — run vite build so the manifest is generated`);
  process.exit(1);
}

function remapFingerprints(source) {
  let out = source;
  const sorted = Object.keys(manifest.fingerprints || {}).sort((a, b) => b.length - a.length);
  for (const literal of sorted) {
    out = out.split(literal).join(manifest.fingerprints[literal]);
  }
  return out;
}

function walk(dir, test) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, test));
    else if (entry.isFile() && test(entry.name)) out.push(full);
  }
  return out;
}

const isJs = (name) => /\.(js|mjs|cjs)$/.test(name);
const isMap = (name) => name.endsWith(".map");

const assetsDir = join(distDir, "assets");
const scramjetDir = join(distDir, "scramjet");
const controllerDir = join(distDir, "controller");
const indexHtml = join(distDir, "index.html");
const swJs = join(distDir, "sw.js");
const riptideSw = join(distDir, "riptide-sw-router.js");
const sapphireSw = join(distDir, "sapphire-sw-router.js");

function escapeRegex(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renameGlobals(source) {
  let out = source;
  const sorted = [...GLOBAL_NAMES].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const re = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegex(name)}(?![A-Za-z0-9_$])`, "g");
    out = out.replace(re, manifest.globals[name]);
  }
  return out;
}

function remapIds(source) {
  let out = source;
  const sorted = Object.keys(manifest.ids).sort((a, b) => b.length - a.length);
  for (const id of sorted) {
    const re = new RegExp(`(["'\`])${escapeRegex(id)}`, "g");
    out = out.replace(re, `$1${manifest.ids[id]}`);
  }
  return out;
}

/**
 * The id-selector counterpart of remapIds.
 *
 * remapIds only matches ids that appear as JS/HTML string literals (quote-
 * prefixed), so it covers index.html's id="root" and every getElementById in
 * the bundle — but not the `#root` selector in the stylesheet. Leaving CSS out
 * silently desynchronised the two: index.html shipped id="_abc1234" while the
 * stylesheet still said `#root`, so `#root { height: 100vh }` matched nothing
 * and the shell (h-full against an auto-height parent) collapsed to its
 * content height in every build.
 */
function remapIdsCss(source) {
  let out = source;
  const sorted = Object.keys(manifest.ids).sort((a, b) => b.length - a.length);
  for (const id of sorted) {
    const re = new RegExp(`#${escapeRegex(id)}(?![A-Za-z0-9_-])`, "g");
    out = out.replace(re, `#${manifest.ids[id]}`);
  }
  return out;
}

function remapClassesJs(source) {
  let out = source;
  const sorted = Object.keys(manifest.classes).sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(name)}(?![A-Za-z0-9_-])`, "g");
    out = out.replace(re, manifest.classes[name]);
  }
  return out;
}

function remapClassesCss(source) {
  let out = source;
  const sorted = Object.keys(manifest.classes).sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegex(name)}(?![A-Za-z0-9_-])`, "g");
    out = out.replace(re, manifest.classes[name]);
  }
  return out;
}

function rewriteFile(path, transform) {
  if (!existsSync(path)) return;
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  if (after !== before) writeFileSync(path, after, "utf8");
}

const shippedJs = [
  ...walk(assetsDir, isJs),
  ...walk(scramjetDir, isJs),
  ...walk(controllerDir, isJs),
  swJs,
  riptideSw,
  sapphireSw,
].filter(existsSync);

// STABLE_VENDOR_CHUNKS=1 (opt-in, see BUILD.md): a third-party chunk no pass
// below changes keeps the name vite gave it, so a returning visitor's cached
// copy survives the deploy. Whether a pass changed a chunk is measured against
// these bytes, never inferred from its name, and they have to be read before
// the first pass runs. Not for the SVG build: it rebundles every chunk into
// one file, so there is no chunk name left to keep.
const stableVendor = target !== "svg" && process.env.STABLE_VENDOR_CHUNKS === "1";
const viteBytes = new Map();
if (stableVendor) for (const path of walk(assetsDir, isJs)) viteBytes.set(path, readFileSync(path, "utf8"));

for (const path of shippedJs) rewriteFile(path, renameGlobals);
rewriteFile(indexHtml, renameGlobals);

const SKIP_CHUNKS = [
  // src/lib/proxy/urlCodec.ts, and the reason is not size — it is realms. The
  // controller ships the codec into every proxied page by stringifying it
  // (`codecEncode: ${fn.toString()}`) into a data: URL that page evaluates.
  // Obfuscated function bodies reference module-scope helpers — the
  // string-array accessor and its constant tables — which do not exist over
  // there, so the serialised copy dies on `_0x… is not defined`. That throws
  // inside unrewriteUrl, injectScramjet never finishes, and every rewritten
  // script on the page then fails on the missing $…pushsourcemap global: the
  // proxy is simply dead, with nothing pointing back here. vite.config.ts
  // pins the codec to this chunk so it cannot merge into an obfuscated one.
  // Anything else whose source text crosses a realm belongs on this list too.
  "urlcodec",
  "react",
  "motion",
  "markdown",
  "emoji",
  "ogl",
  "livekit",
  "fingerprint",
  "scramjet",
  "controller",
  // Third-party chunks split out in vite.config.ts manualChunks.
  "vendor-",
];
const shouldObfuscate = (path) => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  // Nearly every vendor chunk imports the runtime chunk, the obfuscator's
  // output is different on every run, and a chunk that names a file whose name
  // changes cannot keep its own (the loop next to stampMap). Obfuscating these
  // few rolldown helpers would cost every first-load vendor chunk its name.
  if (stableVendor && base.startsWith("rolldown-runtime")) return false;
  return !SKIP_CHUNKS.some((prefix) => base.startsWith(prefix));
};

// Our own code under a SKIP_CHUNKS prefix: the codec on purpose, and
// src/lib/fingerprint.ts by accident, because its chunk is named after the
// file. That name is indistinguishable from the library's manual chunk (both
// are fingerprint-<hash>.js), so the library chunk is given up with it; only
// the login and ban screens load it. App code never gets a stable URL.
const OWN_UNOBFUSCATED = ["urlcodec", "fingerprint"];
const keepable = (path) => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return stableVendor && !shouldObfuscate(path) && !OWN_UNOBFUSCATED.some((prefix) => base.startsWith(prefix));
};

const appJs = walk(assetsDir, isJs);
// The id rename matches any string that starts with one of our ids, so it
// wrote this build's nonce over a `root` literal inside motion, which react,
// react-router and lucide import. Third-party code cannot know our ids, so
// with the switch on it is left out of the rename.
for (const path of appJs) if (!keepable(path)) rewriteFile(path, remapIds);
rewriteFile(indexHtml, remapIds);

const appCss = walk(assetsDir, (name) => name.endsWith(".css"));
const ownJs = appJs.filter((path) => shouldObfuscate(path));
for (const path of ownJs) rewriteFile(path, remapClassesJs);
for (const path of appCss) rewriteFile(path, remapClassesCss);
for (const path of appCss) rewriteFile(path, remapIdsCss);

const OBFUSCATOR_OPTIONS = {
  compact: true,
  identifierNamesGenerator: "hexadecimal",
  renameGlobals: false,
  simplify: true,
  numbersToExpressions: false,
  controlFlowFlattening: false,
  selfDefending: false,
  deadCodeInjection: false,
  transformObjectKeys: false,
  // Every string literal AND every property name (`msg.id` becomes
  // `msg[_0x…(0x1a)]`) goes through the string-array decoder at runtime, on
  // every render. Splitting strings into 8-char chunks multiplied the decoder
  // calls per className, and the chained wrappers/calls transform added two
  // more function hops per lookup: a string-heavy loop ran 66x slower than
  // plain code, 3x slower than it does with these off. Chromebooks felt that
  // as chat lag. Strings stay base64-encoded in the shuffled array, so none of
  // them appear in the shipped file as plain text.
  splitStrings: false,
  stringArray: true,
  stringArrayThreshold: 1,
  stringArrayEncoding: ["base64"],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayIndexShift: true,
  stringArrayCallsTransform: false,
  stringArrayWrappersCount: 0,
  unicodeEscapeSequence: false,
  target: "browser",
};

const stampSalt = manifest.salt.slice(0, 8);
const stampMap = new Map();
for (const entry of readdirSync(assetsDir)) {
  if (!/\.(js|css)$/.test(entry)) continue;
  const dot = entry.lastIndexOf(".");
  stampMap.set(entry, `${entry.slice(0, dot)}-${stampSalt}${entry.slice(dot)}`);
}

// A name that outlives the build is cached for a year (`immutable`), so the
// bytes behind it must never differ between two builds or a returning visitor
// runs a stale file against new chunks. Two things make a chunk differ:
//  - a pass that writes this build's nonces into it. The passes above have
//    run, so their effect is compared directly. The fingerprint scrub has not
//    (it follows the obfuscator, and the names must be settled before either),
//    so it is tried on the bytes here, and the outcome of every pass is
//    checked for real just before the rename at the bottom.
//  - naming a stamped file, whose name is new every build. That one cascades
//    (a chunk importing a chunk importing a stamped one), hence the loop
//    until nothing more drops out.
// Only chunks postbuild leaves unobfuscated can pass, which rules out app
// chunks, the entry and (never read into viteBytes) the stylesheet.
const kept = new Map();
if (stableVendor) {
  for (const name of stampMap.keys()) {
    const path = join(assetsDir, name);
    const emitted = viteBytes.get(path);
    if (emitted === undefined || !keepable(path)) continue;
    if (readFileSync(path, "utf8") === emitted && remapFingerprints(emitted) === emitted) kept.set(name, emitted);
  }
  for (let settled = false; !settled; ) {
    settled = true;
    const stamped = [...stampMap.keys()].filter((name) => !kept.has(name));
    for (const [name, emitted] of kept) {
      // The second test is for restamp below, which replaces by substring: a
      // kept name containing a stamped one would be rewritten in its importers
      // to a name that is not on disk.
      if (!stamped.some((other) => emitted.includes(other) || name.includes(other))) continue;
      kept.delete(name);
      settled = false;
    }
  }
  for (const name of kept.keys()) stampMap.delete(name);
}

function restamp(source) {
  let out = source;
  for (const [from, to] of stampMap) out = out.split(from).join(to);
  return out;
}

for (const path of walk(assetsDir, isJs)) rewriteFile(path, restamp);
rewriteFile(indexHtml, restamp);

// Skipped for the SVG build: scripts/build-svg.ts re-bundles every chunk into
// one IIFE afterward, and obfuscating first turns the chunks' dynamic-import
// specifiers into computed expressions esbuild can't statically resolve — the
// imports survive as runtime fetches to chunks the rebundle then discards,
// white-screening the app. The single merged bundle also can't be selectively
// obfuscated the way SKIP_CHUNKS does here (react/scramjet/fingerprint end up
// inlined into it), so the SVG build leans on the rename/scrub/rotation layers
// instead. The fingerprint scrub and global rename above already reached these
// chunks and carry through the rebundle.
let obfuscated = 0;
if (target !== "svg") {
  for (const path of appJs) {
    if (!shouldObfuscate(path)) continue;
    const source = readFileSync(path, "utf8");
    const result = JavaScriptObfuscator.obfuscate(source, OBFUSCATOR_OPTIONS);
    writeFileSync(path, result.getObfuscatedCode(), "utf8");
    obfuscated++;
  }
}

const scramjetPrefix = `${lead}${manifest.scramjetDir}`;
const controllerPrefix = `${lead}${manifest.controllerDir}`;

// The normal build loads both runtime scripts on first use (src/lib/proxy/
// scripts.ts) instead of blocking the parser on every first paint. The tags
// stay in the source index.html because the portable builds still need them
// (build-svg hands them to the S3 loader and dies if they are missing).
const RUNTIME_TAGS = /[ \t]*<script src="\/(?:scramjet\/scramjet|controller\/controller\.api)\.js"><\/script>\r?\n/g;

// The splash only helps if it is in the very first frame: the app hides it the
// moment it attaches its shadow root. As a fetched image it lost that race on
// slow links (queued behind the stylesheet and the module preloads) and on fast
// ones (the app mounted before the image decoded), so it ships inline.
const SPLASH_SRC = /(<img src=")\/favicon\.svg"/;
const inlineSplash = (html) => {
  const svg = readFileSync(join(distDir, "favicon.svg"));
  return html.replace(SPLASH_SRC, `$1data:image/svg+xml;base64,${svg.toString("base64")}"`);
};

rewriteFile(indexHtml, (html) =>
  (portable ? html : inlineSplash(html.replace(RUNTIME_TAGS, "")))
    .replace(/\/scramjet\/scramjet\.js/g, `${scramjetPrefix}/${manifest.files["scramjet.js"]}`)
    .replace(/\/controller\/controller\.api\.js/g, `${controllerPrefix}/${manifest.files["controller.api.js"]}`)
    // The inline bootstrap registers the worker via window.__SW_FILE__; sw.js
    // was just renamed to a per-build nonce, so without this the registration
    // 404s and the proxy never comes up. `lead` keeps it root-absolute for the
    // normal build and bare-relative for the portable/SVG build. The bootstrap
    // also uses the same value to unregister workers left over from previous
    // deploys — on a CDN those can never self-update (their script URL is now
    // a 404) and would otherwise keep controlling pages forever.
    .replace(/__SW_FILE__\s*=\s*"[^"]*"/, `__SW_FILE__ = "${lead}${manifest.swFile}"`),
);

rewriteFile(swJs, (js) =>
  js
    .replace(/\/controller\/controller\.sw\.js/g, `${controllerPrefix}/${manifest.files["controller.sw.js"]}`)
    .replace(/\/riptide-sw-router\.js/g, `${lead}${manifest.riptideSwFile}`)
    .replace(/\/sapphire-sw-router\.js/g, `${lead}${manifest.sapphireSwFile}`),
);

// The scrub rewrites these literals inside every file, import paths included,
// but renames no file. A chunk named after one is then imported by a name that
// is not on disk: the SVG rebundle cannot resolve it, and the normal build
// ships a dynamic import that 404s the first time something needs it.
const scrubbedNames = appJs
  .map((path) => path.slice(path.lastIndexOf("/") + 1))
  .filter((name) => remapFingerprints(name) !== name);
if (scrubbedNames.length) {
  console.error(
    `postbuild: a chunk file name contains a scrubbed literal (${scrubbedNames.join(", ")}), so every import of it would break. ` +
      "Rename the chunk in vite.config.ts manualChunks (see FINGERPRINT_LITERALS in build/runtime-manifest.mjs).",
  );
  process.exit(1);
}

// A URL that names the site is a signature a filter can block on, and vite
// names a chunk after the module it came from, so one module called after
// either site undoes the per-build renaming for that file. The content hash
// is cut off before looking: it is eight random letters and spells one of the
// two words about once in a thousand builds, the same way every time until
// the file changes. Only direct children of assets/ carry one; public/assets
// is copied into subdirectories as it is.
const brandedNames = walk(assetsDir, () => true)
  .map((path) => path.slice(assetsDir.length + 1))
  .filter((rel) => /cherri|fern/i.test(rel.includes("/") ? rel : rel.replace(/-[\w-]{8}(\.[^.]+)$/, "$1")));
if (brandedNames.length) {
  console.error(
    `postbuild: an asset is named after a site (${brandedNames.map((rel) => `assets/${rel}`).join(", ")}). ` +
      'No file, chunk or asset name may contain "cherri" or "fern": Fern-only modules belong in src/v2/ under neutral names (Shell.tsx, TopBar.tsx), ' +
      "and the same goes for a manualChunks name in vite.config.ts and for files in src/assets and public/assets.",
  );
  process.exit(1);
}
for (const path of shippedJs) rewriteFile(path, remapFingerprints);
rewriteFile(indexHtml, remapFingerprints);

// With the head tags gone, the shims in the vendor-net-core chunk (the
// @mercuryworkshop runtime, named in vite.config.ts manualChunks) throw at
// evaluation because the globals they destructure do not exist yet. Only the
// lazy routes may reach that chunk (they load the scripts first), so the entry
// pulling it in again — say a static import of the riptide or sapphire barrel —
// would white-screen every visit. Fail the build rather than ship that. A
// rename in manualChunks has to land here too: a stale pattern matches nothing
// and passes.
if (!portable && existsSync(indexHtml)) {
  const html = readFileSync(indexHtml, "utf8");
  const eager = [...html.matchAll(/(?:href|src)="[^"]*\/vendor-net-core-[^"]*"/g)].map((m) => m[0]);
  if (eager.length) {
    console.error(
      `postbuild: index.html loads the proxy runtime chunk at startup (${eager.join(", ")}). ` +
        "Its shims need globals that are now loaded on demand (src/lib/proxy/scripts.ts), so the app would crash at boot. " +
        "Find the static import that reaches @mercuryworkshop/* from the entry and make it lazy or import a narrower module.",
    );
    process.exit(1);
  }
}

// Nothing that ships may carry commentary; anyone can read it. The vendored
// proxy runtimes and service workers come with their bundler's source-path
// comments (and sw.js with ours), the stylesheet with tailwind's banner, and
// index.html's inline scripts through vite verbatim. esbuild's output has no
// comments unless told to keep legal ones; minifyWhitespace stops it
// pretty-printing already-minified files back out.
//
// The reprint is not free, though. esbuild's printer does more than drop
// whitespace: it renames shadowed locals (e becomes e2) and prints !0 as true,
// which made every vendor chunk about 5% bigger over the wire for nothing,
// because rolldown had already removed their comments. So a chunk the parser
// finds no comment in is left byte for byte. `<!--` opens a comment in a
// classic script and the parse here is as a module, so a file containing it is
// reprinted, as is one that does not parse.
const hasNoComment = (source) => {
  if (source.includes("<!--")) return false;
  const parsed = parseSync("chunk.js", source, { sourceType: "module" });
  return parsed.errors.length === 0 && parsed.comments.length === 0;
};
const stripComments = async (source, loader, keepIfClean = false) =>
  keepIfClean && hasNoComment(source)
    ? source
    : (await esbuild.transform(source, { loader, legalComments: "none", minifyWhitespace: true })).code;
for (const path of [...shippedJs, ...walk(assetsDir, (name) => name.endsWith(".css"))]) {
  const loader = path.endsWith(".css") ? "css" : "js";
  // Obfuscated chunks keep the reprint they always had, and the SVG build
  // rebundles everything afterwards, so neither is worth a second code path.
  const keepIfClean = target !== "svg" && loader === "js" && !shouldObfuscate(path);
  writeFileSync(path, await stripComments(readFileSync(path, "utf8"), loader, keepIfClean), "utf8");
}
rewriteFile(indexHtml, (html) =>
  html
    .replace(/<!--[\s\S]*?-->\s*/g, "")
    .replace(/<script>([\s\S]*?)<\/script>/g, (_, body) =>
      `<script>${esbuild.transformSync(body, { minify: true, legalComments: "none" }).code.trim()}</script>`),
);

for (const path of [
  ...walk(scramjetDir, isMap),
  ...walk(controllerDir, isMap),
  ...walk(assetsDir, isMap),
  // public/sw.test.ts sits next to public/sw.js, so Vite copies it into every
  // build; the S3 deploy has no content type for .ts and refuses the tree.
  ...walk(distDir, (name) => /\.test\.[cm]?[jt]sx?$/.test(name)),
]) {
  rmSync(path);
}

function renameVendorFiles(dir, originals) {
  for (const original of originals) {
    const from = join(dir, original);
    if (existsSync(from)) renameSync(from, join(dir, manifest.files[original]));
  }
}

function pruneDir(dir, originals) {
  const keep = new Set(originals.map((original) => manifest.files[original]));
  for (const entry of readdirSync(dir)) {
    if (!keep.has(entry)) rmSync(join(dir, entry), { recursive: true, force: true });
  }
}

function scrubWasm(path) {
  if (!existsSync(path)) return 0;
  const buf = readFileSync(path);
  const sorted = Object.keys(manifest.fingerprints || {}).sort((a, b) => b.length - a.length);
  let hits = 0;
  for (const literal of sorted) {
    const needle = Buffer.from(literal);
    let replacement = manifest.fingerprints[literal];
    if (replacement.length < literal.length) replacement = replacement + "_".repeat(literal.length - replacement.length);
    else if (replacement.length > literal.length) replacement = replacement.slice(0, literal.length);
    const rep = Buffer.from(replacement);
    if (needle.length !== rep.length) continue;
    let idx = 0;
    while ((idx = buf.indexOf(needle, idx)) !== -1) {
      rep.copy(buf, idx);
      idx += rep.length;
      hits++;
    }
  }
  if (hits) writeFileSync(path, buf);
  return hits;
}

renameVendorFiles(scramjetDir, VENDOR_FILES.scramjet);
renameVendorFiles(controllerDir, VENDOR_FILES.controller);
pruneDir(scramjetDir, VENDOR_FILES.scramjet);
pruneDir(controllerDir, VENDOR_FILES.controller);
scrubWasm(join(scramjetDir, manifest.files["scramjet.wasm"]));

if (existsSync(scramjetDir)) renameSync(scramjetDir, join(distDir, manifest.scramjetDir));
if (existsSync(controllerDir)) renameSync(controllerDir, join(distDir, manifest.controllerDir));
if (existsSync(swJs)) renameSync(swJs, join(distDir, manifest.swFile));
if (existsSync(riptideSw)) renameSync(riptideSw, join(distDir, manifest.riptideSwFile));
if (existsSync(sapphireSw)) renameSync(sapphireSw, join(distDir, manifest.sapphireSwFile));

// A kept chunk has to be vite's bytes through the comment strip and nothing
// else, because the strip takes no per-build input (and leaves a chunk with no
// comment untouched, so this is usually vite's bytes exactly). A pass added
// later that writes a nonce into a kept chunk fails here instead of shipping
// two different files under one cached name.
for (const [name, emitted] of kept) {
  if (readFileSync(join(assetsDir, name), "utf8") === (await stripComments(emitted, "js", true))) continue;
  console.error(
    `postbuild: STABLE_VENDOR_CHUNKS kept the name of ${name}, but a pass changed its bytes after that was decided. ` +
      "Make the check next to stampMap account for that pass, or build without STABLE_VENDOR_CHUNKS.",
  );
  process.exit(1);
}

for (const [from, to] of stampMap) renameSync(join(assetsDir, from), join(assetsDir, to));

if (stableVendor) {
  console.log(`postbuild[${target}]: STABLE_VENDOR_CHUNKS kept ${kept.size} vendor chunk name(s) unstamped: ${[...kept.keys()].sort().join(", ") || "none"}`);
}

const total = shippedJs.length;
console.log(
  `postbuild[${target}]: renamed globals across ${total} file(s), scrubbed ${Object.keys(manifest.fingerprints || {}).length} fingerprint literal(s), obfuscated ${obfuscated} app chunk(s), runtime → /${manifest.scramjetDir}, /${manifest.controllerDir}, /${manifest.swFile}, prefix ${manifest.proxyPrefix}, stamped ${stampMap.size} assets with ${stampSalt}`,
);

if (checkFlags(distDir, `postbuild ${target}`)) process.exit(1);
