import { readdir, rm, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { execSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as esbuild from "esbuild";
import { BRAND, SUFFIX, loadManifest } from "../build/runtime-manifest.mjs";
import { checkFlags } from "../build/flag-guard.mjs";
import { loaderConf as readLoaderBlock } from "./loader-conf.ts";

const root = resolve(import.meta.dir, "..");
// Vite builds straight into svg/ rather than into a dist-svg staging directory
// that then gets copied here. The tree is ~100MB, so the copy was pure cost:
// nothing happened between the two steps that a copy was protecting.
const OUT = "svg" + SUFFIX;
const outDir = resolve(root, OUT);
const outHtml = resolve(outDir, "index.html");
const outFile = resolve(outDir, "index.svg");
const bundleOut = resolve(outDir, "assets/bundle.js");

async function run(cmd: string, args: string[], env: Record<string, string>) {
	await new Promise<void>((resolveP, rejectP) => {
		const p = spawn(cmd, args, {
			cwd: root,
			stdio: "inherit",
			env: { ...process.env, ...env },
		});
		p.on("exit", (code) => (code === 0 ? resolveP() : rejectP(new Error(`${cmd} ${args.join(" ")} exited ${code}`))));
	});
}

function argFor(name: string): string | undefined {
	const argv = process.argv.slice(2);
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1];
		if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
	}
	return undefined;
}

function hasFlag(name: string): boolean {
	return process.argv.slice(2).some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
}

function die(msg: string): never {
	console.error(`[build-svg] ${msg}`);
	process.exit(1);
}

/* -------------------------------------------------------------------------- */
/* backends.json                                                              */
/* -------------------------------------------------------------------------- */

interface PoolEntry {
	api?: string;
	wisp?: string;
}

interface Backend {
	description?: string;
	/** Whose hosts, mirror and ad zone these are. Absent means cherri. */
	brand?: string;
	/** VITE_API_BASE. Empty/absent means same-origin. */
	api?: string;
	/** VITE_WISP_URL. Empty/absent means the page's own origin. */
	wisp?: string;
	/**
	 * Public mirror of this build's output (what deploy-svg.sh publishes), with a
	 * trailing slash. The S3 index.html loads its heavy files from here and
	 * falls back to the bucket (see build/s3-loader.js). Absent = bucket only.
	 */
	cdn?: string;
	/**
	 * Other free hosts serving the same tree, tried in order when `cdn` is
	 * blocked; "{ref}" stands for the ref `cdn` names. Defaults to jsDelivr's
	 * other hostnames, githack and statically when `cdn` is a jsDelivr gh URL.
	 */
	mirrors?: string[];
	/** Adcash pop zone. With adLib, inlines build/ad-boot.js into the S3 index.html. */
	adZone?: string;
	/** https URL serving Adcash's refreshed anti-adblock library with CORS *, e.g. photon's /v1/m.js. */
	adLib?: string;
	/**
	 * Failover candidates, probed at runtime via /api/ping (see
	 * src/lib/api-origin.ts). Entry [0] is also baked in as the static base so
	 * the bundle works even if probing never completes.
	 */
	pool?: PoolEntry[];
	/**
	 * Publish as a loader mirror (BUILD.md, "Loader"): the build goes under b/
	 * and what links point at is a small page and worker that fetch the current
	 * build from the mirror, or through a wisp server when the mirror is
	 * blocked. Read and checked by scripts/loader-conf.ts.
	 */
	loader?: unknown;
}

interface BackendsFile {
	default?: string;
	backends: Record<string, Backend>;
}

// The api/wisp URLs used to be flags. They are config, not invocation: they
// change per deploy target, not per run, and getting one wrong silently ships
// a bundle pointed at the wrong host. A checked-in file is reviewable; a
// command line in someone's shell history is not.
for (const gone of ["api", "wisp"]) {
	if (hasFlag(gone))
		die(`--${gone} is no longer accepted. Put it in backends.json and select it with --profile <name>.`);
}

const configPath = resolve(root, argFor("config") ?? "backends.json");
const configFile = Bun.file(configPath);
if (!(await configFile.exists()))
	die(`no config at ${relative(root, configPath)} — copy backends.example.json to backends.json and fill it in, or pass --config <path>.`);

let config: BackendsFile;
try {
	config = (await configFile.json()) as BackendsFile;
} catch (e) {
	die(`${relative(root, configPath)} is not valid JSON: ${(e as Error).message}`);
}

if (!config.backends || typeof config.backends !== "object")
	die(`${relative(root, configPath)} has no "backends" object.`);

const names = Object.keys(config.backends);
if (names.length === 0) die(`${relative(root, configPath)} defines no backends.`);

// Fern has its own profile rather than a second "default" key in the file, so
// a bare `BRAND=fern build:svg` can never pick up Cherri's hosts.
const defaultProfile = BRAND === "fern" ? "fern" : config.default;

	if (hasFlag("list")) {
		console.log(`backends in ${relative(root, configPath)}:`);
		for (const name of names) {
			const b = config.backends[name];
			const mark = name === defaultProfile ? " (default)" : "";
			console.log(`  ${name}${mark}${b.brand ? ` [${b.brand}]` : ""}`);
			if (b.description) console.log(`      ${b.description}`);
			if (Array.isArray(b.pool)) {
				for (const [i, entry] of b.pool.entries()) {
					console.log(`      pool[${i}]:`);
					console.log(`        api:  ${entry.api || "(missing!)"}`);
					console.log(`        wisp: ${entry.wisp || "(same origin)"}`);
				}
			} else {
				console.log(`      api:  ${b.api || "(same origin)"}`);
				console.log(`      wisp: ${b.wisp || "(same origin)"}`);
			}
		}
		process.exit(0);
	}

const profile = argFor("profile") ?? defaultProfile ?? (names.length === 1 ? names[0] : undefined);
if (!profile) die(`no --profile given and no "default" set. Available: ${names.join(", ")}`);

const backend = config.backends[profile];
if (!backend) die(`no backend named "${profile}". Available: ${names.join(", ")}`);

if (backend.pool && (backend.api || backend.wisp))
	die(`backend "${profile}" sets both "pool" and flat "api"/"wisp" — pick one shape so the base URL can't be ambiguous.`);

// A profile is one site's mirror, ad zone and API pool, and the deploy scripts
// publish to the mirror the build names. Built under the other BRAND it would
// put that site's bundle on this one's mirror. A profile that names no host
// and no ad zone (same-origin) has nothing to cross, so either may build it.
const neutral = !backend.pool && !backend.api && !backend.wisp && !backend.cdn && !backend.adZone;
const profileBrand = backend.brand ?? (neutral ? BRAND : "cherri");
if (profileBrand !== BRAND) {
	const own = names.filter((n) => (config.backends[n].brand ?? "cherri") === BRAND);
	die(
		`backend "${profile}" belongs to ${profileBrand}, and this run builds ${BRAND} (the BRAND environment variable; unset means cherri). ` +
			`Use one of ${BRAND}'s profiles (${own.join(", ") || "none in this file"}) or one that names no host, such as same-origin.`,
	);
}

function checkUrl(label: string, value: string, protocols: string[]) {
	if (!value) return;
	// A placeholder that reaches a build is worse than a missing one: the build
	// succeeds, deploys, and fails only in the browser on someone else's machine.
	if (/REPLACE-ME|example\.(com|org|net)$|your-/i.test(value))
		die(`backend "${profile}" still has a placeholder ${label}: ${value}`);
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		die(`backend "${profile}" has a ${label} that is not an absolute URL: ${value}`);
	}
	if (!protocols.includes(url.protocol))
		die(`backend "${profile}" has a ${label} with protocol ${url.protocol} (expected ${protocols.join(" or ")}): ${value}`);
}

// Flat shape: one api/wisp pair baked in as-is.
let apiBase = (backend.api ?? "").trim();
let wispUrl = (backend.wisp ?? "").trim();
let apiPool: string[] = [];
let wispPool: string[] = [];

// Pool shape: N failover candidates. Entry [0] doubles as the static
// VITE_API_BASE so media URLs and the first paint work before probing runs;
// the rest reach the bundle via VITE_API_POOL and get probed at runtime by
// src/lib/api-origin.ts (/api/ping), which picks the first candidate the
// client's network hasn't blocked.
if (Array.isArray(backend.pool)) {
	if (backend.pool.length === 0)
		die(`backend "${profile}" has an empty "pool" — list at least one entry or use the flat api/wisp shape.`);
	apiPool = backend.pool.map((entry, i) => {
		const api = (entry?.api ?? "").trim();
		if (!api) die(`backend "${profile}" pool[${i}] has no "api".`);
		return api;
	});
	apiBase = apiPool[0];
	// Kept in the pool's order, empty where an entry has none: the app uses the
	// wisp beside whichever api its probe settles on (src/lib/wispUrl.ts).
	wispPool = backend.pool.map((e) => (e?.wisp ?? "").trim());
	wispUrl = wispPool.find(Boolean) ?? "";
}

checkUrl("api", apiBase, ["http:", "https:"]);
checkUrl("wisp", wispUrl, ["ws:", "wss:"]);
for (const [i, api] of apiPool.entries()) checkUrl(`pool[${i}].api`, api, ["http:", "https:"]);
for (const [i, wisp] of wispPool.entries()) checkUrl(`pool[${i}].wisp`, wisp, ["ws:", "wss:"]);

const cdnBase = (backend.cdn ?? "").trim();
checkUrl("cdn", cdnBase, ["http:", "https:"]);
// The loader concatenates cdn + path, so a missing slash would silently turn
// every cdn URL into a 404 and the whole offload into dead weight.
if (cdnBase && !cdnBase.endsWith("/")) die(`backend "${profile}" cdn must end with "/": ${cdnBase}`);
// Each serves any commit of a public GitHub repo with CORS *, straight from
// the one push deploy-svg.sh already makes. Checked 2026-09-24.
const jsdelivrGh = cdnBase.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/([^/@]+\/[^/@]+)@[^/]+\/$/);
const mirrors = (
	backend.mirrors ??
	(jsdelivrGh
		? [
				`https://fastly.jsdelivr.net/gh/${jsdelivrGh[1]}@{ref}/`,
				`https://gcore.jsdelivr.net/gh/${jsdelivrGh[1]}@{ref}/`,
				`https://rawcdn.githack.com/${jsdelivrGh[1]}/{ref}/`,
				`https://cdn.statically.io/gh/${jsdelivrGh[1]}@{ref}/`,
			]
		: [])
).map((m) => m.trim());
for (const m of mirrors) {
	checkUrl("mirror", m, ["http:", "https:"]);
	if (!m.endsWith("/")) die(`backend "${profile}" mirror must end with "/": ${m}`);
}
if (mirrors.length && !cdnBase) die(`backend "${profile}" lists mirrors but no cdn`);

/* -------------------------------------------------------------------------- */
/* vite                                                                       */
/* -------------------------------------------------------------------------- */

console.log(`[build-svg] backend profile: ${profile} (${relative(root, configPath)})`);
console.log(`[build-svg] api base: ${apiBase || "(same origin)"}`);
if (apiPool.length > 1) console.log(`[build-svg] api pool: ${apiPool.join(", ")}`);
console.log(`[build-svg] wisp url: ${wispUrl || "(same origin)"}`);
console.log(`[build-svg] cdn:      ${cdnBase || "(none — index.html loads everything from the bucket)"}`);
for (const m of mirrors) console.log(`[build-svg]   mirror: ${m}`);
const adZone = String(backend.adZone ?? "").trim();
const adLib = String(backend.adLib ?? "").trim();
if (adZone && !adLib) die(`backend "${profile}" sets adZone but no adLib to fetch the library from`);
checkUrl("adLib", adLib, ["https:"]);
// Checked now, so a typo in the block does not cost a whole build first.
if (backend.loader) {
	if (cdnBase) die(`backend "${profile}" sets both "cdn" and "loader": a bucket build and a loader mirror are different artifacts.`);
	try {
		readLoaderBlock(configPath, profile);
	} catch (e) {
		die((e as Error).message);
	}
}
if (adZone) console.log(`[build-svg] ads:      pop zone ${adZone}, library from ${adLib}`);
console.log(`[build-svg] running vite build (base=./, outDir=${OUT})`);

// The id the bundle reports as its own (src/lib/version.ts) and the one
// version.json publishes, so a running copy can tell whether the official
// mirror has moved on. Same rule as buildId() in vite.config.ts: BUILD_ID wins,
// then the short hash, "-dirty" when tracked files differ from it.
function gitBuildId(): string {
	if (process.env.BUILD_ID) return process.env.BUILD_ID;
	try {
		const sha = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
		const dirty = execSync("git status --porcelain -uno", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
		return dirty ? `${sha}-dirty` : sha;
	} catch {
		return "dev";
	}
}
const buildIdValue = gitBuildId();
// Where a copy of this build asks "is there a newer one?". Only the main
// mirror build (no bucket cdn): a bucket build is a different artifact, so its
// id would never match and every visitor would be told it was out of date.
//
// Per site, because the answer is a link the app sends people to. Fern has no
// mirror repo yet, so its builds do not ask; with Cherri's address here every
// copy of Fern would be told it is out of date and offered Cherri.
const OFFICIAL_BASE = BRAND === "fern" ? "" : "https://cdn.jsdelivr.net/gh/cherriunblocked/svg@main/";
// A loader mirror's page hears about new builds from its worker instead.
const updateBase = cdnBase || backend.loader ? "" : OFFICIAL_BASE;

const started = Date.now();

await run("bunx", ["vite", "build"], {
	CHERRI_BUILD_TARGET: "svg",
	VITE_BASE: "./",
	VITE_OUT_DIR: OUT,
	VITE_HASH_ROUTER: "1",
	// Every chunk vite emits is thrown away below — esbuild re-bundles the
	// whole graph into one IIFE. Minifying and gzip-measuring ~14MB of
	// intermediates that never ship is the single biggest waste in this build.
	VITE_SVG_BUILD: "1",
	// The page of a loader mirror hears about new builds from its worker
	// instead of asking a mirror itself (src/lib/updateCheck.ts).
	...(backend.loader ? { VITE_LOADER: "1" } : {}),
	BUILD_ID: buildIdValue,
	...(updateBase ? { VITE_UPDATE_BASE: updateBase } : {}),
	...(apiBase ? { VITE_API_BASE: apiBase } : {}),
	...(wispUrl ? { VITE_WISP_URL: wispUrl } : {}),
	...(apiPool.length > 1 ? { VITE_API_POOL: apiPool.join(",") } : {}),
	...(apiPool.length > 1 && wispPool.some(Boolean) ? { VITE_WISP_POOL: wispPool.join(",") } : {}),
});

const viteDone = Date.now();

// Anti-evasion pass: rename the proxy vendor dirs/sw to per-build nonces, scrub
// the Scramjet/Riptide fingerprint literals (JS + wasm), rename globals, rotate
// DOM ids/classes, and stamp asset filenames. Runs on svg/ directly since that
// is where vite built (there is no dist-svg staging dir here), so everything
// downstream refers to files by their manifest names, not their source names.
//
// postbuild deliberately skips its JavaScript-obfuscation step for target=svg
// (see build/postbuild.mjs): esbuild below re-bundles the whole graph into one
// IIFE, and obfuscating the chunks first turns their dynamic-import specifiers
// into computed expressions esbuild can't resolve — the imports get left as
// runtime fetches to chunks the prune step then deletes, white-screening the
// app. The single merged bundle can't be selectively obfuscated the way the
// normal build's chunks are (react/scramjet/fingerprint are inlined into it),
// so the SVG build relies on the rename + scrub + rotation layers instead.
console.log(`[build-svg] running postbuild evasion on ${OUT}`);
await run("node", ["build/postbuild.mjs", OUT], {
	CHERRI_BUILD_TARGET: "svg",
	VITE_BASE: "./",
	VITE_OUT_DIR: OUT,
});

const manifest = loadManifest("svg");
if (!manifest) throw new Error("postbuild did not write svg runtime manifest");

/* -------------------------------------------------------------------------- */
/* html -> xhtml-in-svg                                                       */
/* -------------------------------------------------------------------------- */

const SHIM_JS = `(function(){
  var XHTML_NS="http://www.w3.org/1999/xhtml";
  var root=document.querySelector("foreignObject").firstElementChild;
  var origCE=document.createElement.bind(document);
  var origCENS=document.createElementNS.bind(document);
  Object.defineProperty(document,"head",{get:function(){return root.querySelector("head")},configurable:true});
  Object.defineProperty(document,"body",{get:function(){return root.querySelector("body")},configurable:true});
  Object.defineProperty(document,"documentElement",{get:function(){return root},configurable:true});
  document.createElement=function(t,o){return typeof t==="string"?origCENS(XHTML_NS,t,o):origCE(t,o)};
  document.createElementNS=function(ns,n,o){return (ns==null||ns===XHTML_NS)?origCENS(XHTML_NS,n,o):origCENS(ns,n,o)};
  Object.defineProperty(document,"getElementById",{value:function(id){return root.querySelector('[id="'+String(id).replace(/["\\\\]/g,'\\\\$&')+'"]')},configurable:true,writable:true});
  document.getElementsByTagName=function(t){return root.getElementsByTagNameNS(XHTML_NS,t)};
  document.getElementsByTagNameNS=function(ns,t){return root.getElementsByTagNameNS(ns,t)};
  document.getElementsByClassName=function(c){return root.getElementsByClassName(c)};
  var origQS=document.querySelector.bind(document);
  var origQSA=document.querySelectorAll.bind(document);
  document.querySelector=function(s){try{return root.querySelector(s)||origQS(s)}catch(e){return origQS(s)}};
  document.querySelectorAll=function(s){try{var a=root.querySelectorAll(s);return a.length?a:origQSA(s)}catch(e){return origQSA(s)}};
})();`;

const RESET_CSS = `html,body{margin:0;width:100%;height:100%;overflow:hidden}foreignObject{overflow:visible}`;

const html = await Bun.file(outHtml).text();

const headMatch = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
if (!headMatch) throw new Error(`no <head> found in ${outHtml}`);
if (!bodyMatch) throw new Error(`no <body> found in ${outHtml}`);

const entryMatch = html.match(/<script[^>]*type="module"[^>]*src="(?:\.?\/)?(assets\/[^"]+)"/i);
if (!entryMatch) throw new Error(`could not locate module entry <script> in ${outHtml}`);
const entryRelPath = entryMatch[1];

const BOOLEAN_ATTRS = [
	"crossorigin","async","defer","hidden","readonly","checked","disabled",
	"autoplay","controls","loop","muted","open","required","selected",
	"multiple","reversed","itemscope","autofocus","novalidate",
	"formnovalidate","nomodule","playsinline","default","ismap","allowfullscreen",
];

function encodeAmps(s: string): string {
	return s.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]+|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
}

function xhtmlifyTag(tag: string, attrs: string): string {
	let out = attrs;
	const boolRe = new RegExp(`\\s(${BOOLEAN_ATTRS.join("|")})(?=[\\s/>]|$)(?!=)`, "gi");
	out = out.replace(boolRe, (_m, name) => ` ${name.toLowerCase()}="${name.toLowerCase()}"`);
	out = out.replace(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g, (_m, name, val) => `${name}="${encodeAmps(val)}"`);
	return `<${tag}${out.trimEnd()}`;
}

function processHtml(chunk: string): string {
	chunk = chunk.replace(/<!--[\s\S]*?-->/g, "");

	chunk = chunk.replace(/<link\b[^>]*rel="modulepreload"[^>]*\/?>\s*/gi, "");

	chunk = chunk.replace(
		/<script\b[^>]*type="module"[^>]*src="[^"]+"[^>]*>\s*<\/script>\s*/gi,
		"",
	);

	// index.html registers the worker as `navigator.serviceWorker\n.register(...)`,
	// so anchoring on `serviceWorker.register` matched nothing and shipped an
	// absolute "/sw.js" — which on a CDN resolves to the origin root, 404s, and
	// takes the whole proxy down with it. Anchor on `.register(` alone.
	chunk = chunk.replace(
		/(\.register\(\s*["'])\/(?!\/)/g,
		"$1./",
	);

	const stash: string[] = [];
	const placeholder = (i: number) => ` STASH${i} `;
	chunk = chunk.replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi, (_m, open, tag, body, close) => {
		const openAttrs = open.slice(1 + tag.length, -1).replace(/(\s(?:href|src|srcset|content|data|poster)=")\/(?!\/)/gi, "$1./");
		const openFixed = xhtmlifyTag(tag, openAttrs) + ">";
		const wrapped = body.trim() ? `\n/*<![CDATA[*/\n${body}\n/*]]>*/\n` : "";
		const i = stash.push(openFixed + wrapped + close) - 1;
		return placeholder(i);
	});

	chunk = chunk.replace(/(\s(?:href|src|srcset|content|data|poster)=")\/(?!\/)/gi, "$1./");

	chunk = chunk.replace(/<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*?)(\/?)>/g, (_m, tag, attrs, selfClose) => {
		const tagLower = tag.toLowerCase();
		const voidTag = /^(meta|link|br|hr|img|input|source|area|base|col|embed|param|track|wbr)$/i.test(tagLower);
		const fixedOpen = xhtmlifyTag(tag, attrs);
		if (voidTag) return `${fixedOpen} />`;
		return `${fixedOpen}${selfClose ? " /" : ""}>`;
	});

	chunk = chunk.replace(/ STASH(\d+) /g, (_m, i) => stash[Number(i)]);
	return chunk;
}

const headInner = processHtml(headMatch[1]);
const bodyInner = processHtml(bodyMatch[1]);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <foreignObject width="100%" height="100%">
    <html xmlns="http://www.w3.org/1999/xhtml" lang="en">
      <head>
        <script>/*<![CDATA[*/${SHIM_JS}/*]]>*/</script>
        <style><![CDATA[${RESET_CSS}]]></style>
${headInner}
      </head>
      <body>
${bodyInner}
        <script src="./assets/__BUNDLE__"></script>
__AD_SVG__      </body>
    </html>
  </foreignObject>
</svg>
`;

/* -------------------------------------------------------------------------- */
/* rewrites in emitted files                                                  */
/* -------------------------------------------------------------------------- */

const swPath = resolve(outDir, manifest.swFile);
if (!(await Bun.file(swPath).exists())) die(`no service worker at ${manifest.swFile}`);
// The worker's own imports are inlined rather than rewritten to relative URLs:
// each importScripts() is one more request every visitor makes when a new
// build's worker installs, and on a bucket each of those is a billed GET. In
// place, not prepended: an imported file that opens with "use strict" would
// otherwise turn the whole worker strict.
{
	const swSrc = await Bun.file(swPath).text();
	let swOut = swSrc;
	for (const [call, , rel] of swSrc.matchAll(/importScripts\(\s*(["'])\.?\/?((?!\/)[^"']+)\1\s*\);?/g)) {
		const file = Bun.file(resolve(outDir, rel));
		if (!(await file.exists())) die(`${manifest.swFile} imports ${rel}, which is not in the build`);
		const body = await file.text();
		swOut = swOut.replace(call, () => `\n${body}\n;\n`);
	}
	await Bun.write(swPath, swOut);
}

// The controller ships injectPath:"/controller/controller.inject.js" as a
// fallback default. postbuild renamed the dir to a per-build nonce but left
// that internal literal (and the source-name one) alone, and App.tsx passes an
// explicit scope-relative injectPath so nothing hit it in practice — but an
// absolute default on a CDN 404s, so the audit below refuses it. Rewrite any
// leading-slash reference to the proxy dirs (source names OR the nonce names
// postbuild assigned) to be relative. Narrow on purpose: a blanket
// `/(["'])\/(?!\/)/` would also rewrite a bare "/" string, which these vendor
// files use for real path work.
const proxyDirAlt = [
	"scramjet",
	"controller",
	manifest.scramjetDir,
	manifest.controllerDir,
]
	.map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
	.join("|");
const proxyPathRe = new RegExp(`(["'])\\/((?:${proxyDirAlt})\\/[^"']+)\\1`, "g");
const controllerApiRel = `${manifest.controllerDir}/${manifest.files["controller.api.js"]}`;
const controllerSwRel = `${manifest.controllerDir}/${manifest.files["controller.sw.js"]}`;
for (const rel of [controllerApiRel, controllerSwRel]) {
	const p = resolve(outDir, rel);
	if (!(await Bun.file(p).exists())) continue;
	const src = await Bun.file(p).text();
	const patched = src.replace(proxyPathRe, "$1./$2$1");
	if (patched !== src) await Bun.write(p, patched);
}

/* -------------------------------------------------------------------------- */
/* single-file bundle                                                         */
/* -------------------------------------------------------------------------- */

const entryAbs = resolve(outDir, entryRelPath);
await esbuild.build({
	entryPoints: [entryAbs],
	bundle: true,
	format: "iife",
	target: "es2022",
	outfile: bundleOut,
	allowOverwrite: true,
	logLevel: "info",
	minify: true,
	legalComments: "none",
	banner: {
		// currentScript.src is the real URL of whatever this file was named, so
		// the fallback must not hardcode a filename that hashing can change.
		js: "var __IMPORT_META_URL__=(document.currentScript&&document.currentScript.src)||document.baseURI;",
	},
	define: {
		"import.meta.url": "__IMPORT_META_URL__",
	},
});

const esbuildDone = Date.now();

// Content-hashed, like every other emitted file. It was the one exception, and
// a stable name on a CDN means a redeploy can serve a *newer* index.svg
// alongside a *cached* older bundle — a mismatch that is harder to diagnose
// than either being stale. index.svg is generated right here, so the reference
// and the file can never drift apart.
const bundleHash = Bun.hash(await Bun.file(bundleOut).arrayBuffer()).toString(36).slice(0, 8);
const bundleName = `bundle-${bundleHash}.js`;
const hashedBundleOut = resolve(outDir, "assets", bundleName);
await Bun.write(hashedBundleOut, Bun.file(bundleOut));
await rm(bundleOut, { force: true });

// The library URL is XOR-baked with a per-build key (photon's boot.js wire
// format) so the host never sits in plaintext HTML for a filter's strings
// scan, and the ciphertext is never a stable signature. Obfuscation, not secrecy.
function xorBake(value: string): string {
	const key = randomBytes(8);
	const data = Buffer.from(value, "utf8").map((b, i) => b ^ key[i % key.length]);
	return `${key.toString("base64")}.${Buffer.from(data).toString("base64")}`;
}
const adBaked = xorBake(JSON.stringify([adLib]));
const adBootJs = adZone
	? (
			await esbuild.transform(
				// replaceAll: the file's header comment names both slots, so a
				// single replace filled the comment and shipped the real slots empty.
				(await Bun.file(resolve(root, "build/ad-boot.js")).text())
					.replaceAll("__ZONE__", () => adZone)
					.replaceAll("__AD__", () => adBaked),
				{ minify: true },
			)
		).code.trim()
	: "";
if (/__ZONE__|__AD__/.test(adBootJs)) die("ad-boot.js: a slot was not filled.");

const adSvgBlock = adBootJs
	? `        <script>/*<![CDATA[*/\n${adBootJs}\n/*]]>*/</script>\n`
	: "";
const svgOut = svg.replace("__BUNDLE__", bundleName).replace("__AD_SVG__", adSvgBlock);
await Bun.write(outFile, svgOut);

/* -------------------------------------------------------------------------- */
/* index.html (S3)                                                            */
/* -------------------------------------------------------------------------- */

// Same tree, second entry point. jsDelivr serves .html as text/plain, which is
// the only reason index.svg exists; S3 serves it properly, so a bucket gets a
// real HTML document and none of the XHTML shim's fragility.
//
// Its local stylesheet and script tags are pulled out and handed to
// build/s3-loader.js, which loads them from the cdn mirror with integrity
// hashes and falls back to the bucket; the favicon is inlined. Computed here, after every rewrite
// above, because a hash taken any earlier would not match the shipped bytes.
const attrOf = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"))?.[1];
const localPath = (url: string | undefined) =>
	url && !/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url) ? url.replace(/^\.\//, "") : undefined;

const cssPaths: string[] = [];
const jsPaths: string[] = [];
let iconPath = "";
const ICON_SLOT = "__ICON_HREF__";
// Every third-party tag leaves the bucket's index.html so the document names
// no external host; src/lib/externals.ts loads the same things from the bundle.
const DROP_EXTERNAL = /^https?:\/\//i;
const s3Body = html
	.replace(/<!--[\s\S]*?-->/g, "")
	.replace(/<script>\s*window\.dataLayer[\s\S]*?<\/script>\s*/i, "")
	// The first-paint favicon splash would be a bucket GET on every visit; the
	// icon link below is inlined for exactly that reason.
	.replace(/<img\b[^>]*favicon\.svg[^>]*>/i, "")
	.replace(/<link\b[^>]*>\s*/gi, (tag) => {
		const rel = attrOf(tag, "rel");
		if (rel === "modulepreload") return "";
		if (DROP_EXTERNAL.test(attrOf(tag, "href") ?? "")) return "";
		const href = localPath(attrOf(tag, "href"));
		if (!href) return tag;
		if (rel === "stylesheet") cssPaths.push(href);
		else if (rel === "icon") {
			// Stays a static tag, unlike the rest: with no icon link in the parsed
			// document the browser goes looking for /favicon.ico, which on a bucket
			// is a wasted (and on path-style, someone else's) request every visit.
			iconPath = href;
			return tag.replace(/(\shref=")[^"]*"/i, `$1${ICON_SLOT}"`);
		} else return tag;
		return "";
	})
	.replace(/<script\b([^>]*)>\s*<\/script>\s*/gi, (tag, attrs: string) => {
		if (DROP_EXTERNAL.test(attrOf(tag, "src") ?? "")) return "";
		const src = localPath(attrOf(tag, "src"));
		if (!src) return tag;
		// The module entry is what esbuild just folded into the IIFE bundle.
		if (!/type="module"/i.test(attrs)) jsPaths.push(src);
		return "";
	});
jsPaths.push(`assets/${bundleName}`);

// This is regex surgery on vite's output. If vite changes how it writes these
// tags the matches quietly stop, and the page ships with no stylesheet or no
// proxy runtime — so check that everything expected was actually found.
if (!cssPaths.length) die("index.html: found no local stylesheet to hand to the S3 loader.");
if (!iconPath.endsWith(".svg")) die(`index.html: expected a local .svg favicon to inline, found "${iconPath}".`);
for (const dir of [manifest.scramjetDir, manifest.controllerDir])
	if (!jsPaths.some((p) => p.startsWith(`${dir}/`))) die(`index.html: found no <script> under ${dir}/ to hand to the S3 loader.`);

async function sri(rel: string): Promise<[string, string]> {
	const bytes = new Uint8Array(await Bun.file(resolve(outDir, rel)).arrayBuffer());
	return [rel, `sha384-${createHash("sha384").update(bytes).digest("base64")}`];
}
const cssSri = await Promise.all(cssPaths.map(sri));
const jsSri = await Promise.all(jsPaths.map(sri));

// Names this exact build. The loader only trusts the cdn once it serves the
// same value back, so a mirror still on the previous deploy is never used.
const PROBE_FILE = "build.txt";
const buildStamp = createHash("sha256")
	.update(manifest.salt + [...cssSri, ...jsSri].map(([, hash]) => hash).join(""))
	.digest("hex")
	.slice(0, 16);
await Bun.write(resolve(outDir, PROBE_FILE), `${buildStamp}\n`);
// What src/lib/updateCheck.ts reads from the official mirror. Separate from
// build.txt because that stamp hashes the asset files and is invisible to the
// app, while this is the id the app itself was built with.
await Bun.write(resolve(outDir, "version.json"), `${JSON.stringify({ id: buildIdValue })}\n`);
// Crawlers ask every host for /robots.txt, and on a bucket a missing key is a
// billed 403 they keep retrying. Only a bucket-root deploy serves this at the
// host root, which is the case that matters; s3-meta.ts caches it for a month.
await Bun.write(resolve(outDir, "robots.txt"), "User-agent: *\nDisallow: /\n");

// The worker's half of the same job (build/s3-sw.js): it keeps index.html in
// Cache Storage, and fetches what proxied frames and the controller ask the
// page's own origin for (the proxy runtime, the game catalogs) from the cdn,
// with the same integrity guarantee as the loader.
const swOffload = cdnBase
	? (await walk(outDir))
			.map((p) => relative(outDir, p))
			.filter((rel) => [`${manifest.scramjetDir}/`, `${manifest.controllerDir}/`, "assets/json/"].some((dir) => rel.startsWith(dir)))
	: [];
// Key order matters: deploy-s3.ts pins the first "cdn" URL it finds to a
// commit, and "latest" has to stay on the branch to notice the next deploy.
const swConf = {
	cdn: cdnBase,
	mirrors,
	latest: cdnBase && `${cdnBase}${PROBE_FILE}`,
	files: Object.fromEntries(await Promise.all(swOffload.map(sri))),
	prefix: manifest.proxyPrefix,
	controller: manifest.globals.$scramjetController,
	// The site's name on the page the worker answers an orphaned proxy URL with.
	name: BRAND,
};
if (!swConf.prefix || !swConf.controller) die("runtime manifest has no proxy prefix or controller global for the worker");
const swAddon = (await esbuild.transform(await Bun.file(resolve(root, "build/s3-sw.js")).text(), { minify: true })).code
	.trim()
	.replace("__CONF__", () => JSON.stringify(swConf));
// Minified whole: the worker is renamed every build, so each returning
// visitor downloads it again after every deploy, from the bucket.
await Bun.write(
	swPath,
	(await esbuild.transform(`${await Bun.file(swPath).text()}\n${swAddon}\n`, { minify: true, legalComments: "none" })).code,
);

const loaderConf = {
	cdn: cdnBase,
	mirrors,
	probe: PROBE_FILE,
	// On the branch, where deploy-s3.ts does not pin it, so it names the newest build.
	latest: cdnBase && `${cdnBase}${PROBE_FILE}`,
	stamp: buildStamp,
	wait: 2500,
	ttl: 6 * 60 * 60 * 1000,
	css: cssSri,
	js: jsSri,
};
// Inlined so the tab icon costs the bucket nothing. index.html is revalidated,
// not re-downloaded, on most visits, so the extra bytes are paid once.
// Percent-encoded rather than base64: base64 hides the SVG's repetition from
// gzip, and this is a quarter of what every returning visitor downloads again
// after each deploy.
const iconHref = `data:image/svg+xml,${encodeURIComponent((await Bun.file(resolve(outDir, iconPath)).text()).trim())
	.replace(/%(20|3D|3A|2F|2C|3B)/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))}`;
const loaderJs = (
	await esbuild.transform(await Bun.file(resolve(root, "build/s3-loader.js")).text(), { minify: true })
).code
	.trim()
	// "<" escaped so no path or URL can ever close the inline <script> early.
	.replace("__CONF__", () => JSON.stringify(loaderConf).replace(/</g, "\\u003c"));
if (!s3Body.includes("</head>")) die("index.html: no </head> to put the S3 loader in.");
// The source index.html's own inline scripts (worker registration and the
// like) come through vite with their comments. Minify each body the way the
// loader and ad boot already are, so view-source shows no commentary.
let s3Html = s3Body;
for (const [tag, body] of [...s3Html.matchAll(/<script>([\s\S]*?)<\/script>/g)]) {
	const { code } = await esbuild.transform(body, { minify: true, legalComments: "none" });
	s3Html = s3Html.replace(tag, () => `<script>${code.trim()}</script>`);
}
await Bun.write(
	outHtml,
	s3Html
		.replace(ICON_SLOT, () => iconHref)
		// The ad-boot script is wrapped in comment markers so deploy-svg.sh can
		// strip it from the copy pushed to the public jsDelivr mirror -- ads are
		// bucket-only, the mirror must never carry them even when built from a
		// profile that sets adZone.
		.replace(
			"</head>",
			() =>
				`<script>${loaderJs}</script>\n${adBootJs ? `<!--ad-boot--><script>${adBootJs}</script><!--/ad-boot-->\n` : ""}  </head>`,
		),
);

/* -------------------------------------------------------------------------- */
/* prune chunks the IIFE already inlined                                      */
/* -------------------------------------------------------------------------- */

/**
 * esbuild inlines every static and dynamic import into bundle.js, so the vite
 * code-split chunks alongside it are dead weight — ~7MB per deploy that no
 * visitor ever executes.
 *
 * Deleting by "is it named anywhere inside bundle.js" rather than by "is it a
 * chunk" on purpose: a `?worker` import or an asset URL survives as a filename
 * string in the bundle and must stay on disk. This way the rule proves itself
 * against the actual output instead of assuming what vite emitted.
 */
const bundleSrc = await Bun.file(hashedBundleOut).text();
const assetsDir = resolve(outDir, "assets");
let prunedBytes = 0;
let prunedCount = 0;
const kept: string[] = [];

for (const entry of await readdir(assetsDir, { withFileTypes: true })) {
	if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
	if (entry.name === bundleName) continue;
	const p = resolve(assetsDir, entry.name);
	if (bundleSrc.includes(entry.name)) {
		kept.push(entry.name);
		continue;
	}
	prunedBytes += (await stat(p)).size;
	prunedCount++;
	await rm(p);
}

/* -------------------------------------------------------------------------- */
/* absolute-path audit                                                        */
/* -------------------------------------------------------------------------- */

/**
 * jsDelivr serves this from /gh/<user>/<repo>@<ref>/, so a root-absolute
 * reference resolves to the CDN root and 404s. A dead /sw.js takes the whole
 * proxy down with it, so this is a build failure, not a warning.
 */
// Only roots this build actually ships. Backend-served roots (/api, /uploads,
// /stores, /covers) are deliberately absent: those legitimately exist as
// literals that mediaUrl() or the fetch wrapper in main.tsx prefixes at
// runtime, and the bundle is minified by the time this runs, so there is no
// way to tell the wrapped ones from the raw ones.
//
// The proxy runtime roots come from the manifest, not hardcoded: postbuild
// renames scramjet/, controller/, sw.js and the two SW routers to per-build
// nonces, so hardcoding the source names would leave the audit scanning for
// paths that no longer exist and silently passing.
const ABSOLUTE_PREFIXES = [
	"elements/", "assets/", "favicon",
	`${manifest.scramjetDir}/`, `${manifest.controllerDir}/`,
	manifest.swFile, manifest.riptideSwFile, manifest.sapphireSwFile,
	// The source names too, in case any survived the rename untouched — a
	// leftover "/scramjet/..." is exactly the kind of 404 this is here to catch.
	"scramjet/", "controller/", "sw.js", "riptide-sw", "sapphire-sw",
];

// String predicates over paths — assetUrl() asking `url.startsWith("/elements/")`
// is a comparison, not a URL. Method names survive minification, so anchoring
// on them is safe here in a way that anchoring on our own function names is not.
const PREDICATE_CONTEXT = /(?:startsWith|endsWith|includes|indexOf|lastIndexOf|test|match|search|split|replace|replaceAll)\(\s*$|[=!]==?\s*$/;

// Root-absolute paths that are not ours to rewrite: @x8r/sapphire resolves
// "/favicon.ico" against the *proxied page's* URL, and writes `src="/${file}"`
// into a generated extension background page that is served from the
// extension's own virtual origin. Neither ever reaches the CDN root, and both
// are anchored on the surrounding code so a real leak still fails the build.
const EXEMPT_CONTEXT = [
	/new URL\(\s*["']\/favicon\.ico["']\s*,\s*\w+\.url\s*\)/,
	/<script\$\{\w+\} src="\/\$\{String\(\w+\)\.replace\(\/\^\\\/\+\/,""\)/,
];

interface Violation { file: string; snippet: string }
const violations: Violation[] = [];

const literalRe = new RegExp(
	`["'\`]\\/(?:${ABSOLUTE_PREFIXES.map((p) => p.replace(/[.]/g, "\\$&")).join("|")})`,
	"g",
);
const attrRe = /(?:\ssrc|\shref|\sdata|\sposter|\saction)\s*=\s*["']\/(?!\/)/g;
const cssRe = /url\(\s*["']?\/(?!\/)/g;
const importScriptsRe = /importScripts\(\s*["']\/(?!\/)/g;
const registerRe = /\.register\(\s*["']\/(?!\/)/g;

async function walk(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const p = resolve(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walk(p)));
		else out.push(p);
	}
	return out;
}

const AUDITED = /\.(svg|js|mjs|css|html)$/i;
for (const path of await walk(outDir)) {
	// Only files the browser executes or parses for URLs. The game catalogs
	// under assets/json are upstream data whose paths are rewritten at runtime.
	if (!AUDITED.test(path)) continue;
	// index.svg is the only .svg that is a document; elements/ are images.
	if (path.endsWith(".svg") && path !== outFile) continue;

	const src = await Bun.file(path).text();
	const rel = relative(outDir, path);

	for (const re of [attrRe, cssRe, importScriptsRe, registerRe, literalRe]) {
		re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(src))) {
			if (re === literalRe && PREDICATE_CONTEXT.test(src.slice(Math.max(0, m.index - 24), m.index)))
				continue;
			const snippet = src.slice(Math.max(0, m.index - 40), m.index + m[0].length + 60).replace(/\s+/g, " ");
			if (EXEMPT_CONTEXT.some((re) => re.test(snippet))) continue;
			violations.push({ file: rel, snippet: snippet.slice(0, snippet.length - 30) });
		}
	}
}

const totalBytes = (await walk(outDir)).reduce<Promise<number>>(async (acc, p) => (await acc) + (await stat(p)).size, Promise.resolve(0));

const bundleBytes = (await stat(hashedBundleOut)).size;
console.log(`wrote ${outFile} (${svgOut.length} bytes)`);
console.log(`wrote ${outHtml} (S3 entry, stamp ${buildStamp}, ${cssSri.length + jsSri.length} files with integrity)`);
console.log(`wrote ${hashedBundleOut} (${bundleBytes} bytes, IIFE)`);
console.log(
	`pruned ${prunedCount} inlined chunk${prunedCount === 1 ? "" : "s"} (${(prunedBytes / 1048576).toFixed(1)} MB)` +
		(kept.length ? `; kept ${kept.length} still referenced (${kept.slice(0, 6).join(", ")}${kept.length > 6 ? ", …" : ""})` : ""),
);
// A handful of kept files is normal — a ?worker import or an asset URL keeps
// its filename in the bundle. Dozens means vite's modulePreload helper made it
// into the IIFE with its full chunk list, and nothing can be pruned.
if (kept.length > 10)
	console.warn(
		`[build-svg] ${kept.length} chunks were kept — check that build.modulePreload is false for this build (vite.config.ts).`,
	);
console.log(`total output: ${((await totalBytes) / 1048576).toFixed(1)} MB`);
console.log(
	`timings: vite ${((viteDone - started) / 1000).toFixed(1)}s, ` +
		`esbuild ${((esbuildDone - viteDone) / 1000).toFixed(1)}s, ` +
		`total ${((Date.now() - started) / 1000).toFixed(1)}s`,
);

if (violations.length) {
	console.error(`\n[build-svg] REFUSING TO SHIP: ${violations.length} root-absolute reference(s) in ${relative(root, outDir)}/`);
	console.error(`These resolve to the CDN root (e.g. https://cdn.jsdelivr.net/elements/…) and 404.\n`);
	const byFile = new Map<string, string[]>();
	for (const v of violations) {
		if (!byFile.has(v.file)) byFile.set(v.file, []);
		byFile.get(v.file)!.push(v.snippet);
	}
	for (const [file, snippets] of byFile) {
		console.error(`  ${file}`);
		for (const s of new Set(snippets)) console.error(`      …${s}…`);
	}
	console.error(`\nFix at the source: assetUrl() for files in public/, mediaUrl() for anything`);
	console.error(`the backend serves, appUrl() for this app's own routes (src/lib/assetUrl.ts).`);
	process.exit(1);
}

console.log("[build-svg] absolute-path audit: clean");

// postbuild ran the gate on the chunks; this is the tree that ships, with the
// rebundle, index.svg and the S3 index.html written after it.
if (checkFlags(outDir, "build-svg")) process.exit(1);

// Last, on a build that has passed everything above: it moves the tree.
if (backend.loader) {
	const pack = Bun.spawnSync(["bun", resolve(root, "scripts/loader-pack.ts"), "--out", outDir, "--profile", profile, "--config", configPath], {
		cwd: root,
		stdio: ["inherit", "inherit", "inherit"],
	});
	if (pack.exitCode !== 0) process.exit(pack.exitCode ?? 1);
}
