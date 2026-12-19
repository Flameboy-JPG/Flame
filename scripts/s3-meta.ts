/**
 * What each file in svg/ becomes as an S3 object: its content type, how long
 * browsers may keep it, and whether it is stored gzipped.
 *
 * Shared by deploy-s3.ts (what gets uploaded) and s3-sim.ts (what the local
 * bucket simulator serves), so a preview cannot disagree with a deploy.
 *
 * Self-check: `bun scripts/s3-meta.ts`
 */
import assert from "node:assert/strict";

export const NO_CACHE = "no-cache";
// index.html only. A few minutes turns reloads and quick returns into no
// request at all where there is no service worker to serve it (the website
// endpoint is plain http). Safe because every deploy keeps the previous
// build's files, and build/s3-loader.js refetches it once the mirror names a
// newer build.
export const ENTRY_HTML = "public, max-age=300";
// Safe only for names that change whenever their bytes do. A return visit then
// costs the bucket nothing: even a 304 revalidation is a billed GET.
export const IMMUTABLE = "public, max-age=31536000, immutable";
// Stable names (public/ files). Long for art that never changes in place,
// short for everything else — including anything this table has not met yet,
// so a new file can at worst cost some GETs, never pin visitors to a stale copy.
export const STABLE_LONG = "public, max-age=2592000";
export const STABLE_SHORT = "public, max-age=86400";

// Explicit on purpose. `aws s3 cp` guesses types from Python's mimetypes table,
// which has shipped without .wasm and .mjs; a module or wasm file served as
// octet-stream fails in the browser with no useful error.
const TYPES: Record<string, string> = {
	html: "text/html; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	json: "application/json",
	txt: "text/plain; charset=utf-8",
	svg: "image/svg+xml",
	wasm: "application/wasm",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	ico: "image/x-icon",
	woff: "font/woff",
	woff2: "font/woff2",
	ttf: "font/ttf",
};

// S3 never compresses, so text is stored pre-gzipped and replayed with
// Content-Encoding. gzip rather than brotli: the website endpoint is plain
// http, where browsers do not accept br. Already-compressed formats (png, jpg,
// webp, woff, woff2) are left; ttf is not one of them and halves.
const GZIP = new Set(["html", "js", "mjs", "css", "json", "txt", "svg", "wasm", "ttf", "ico"]);

// Host-specific leftovers in the build tree that mean nothing on a bucket.
const SKIP = /(?:^|\/)(?:_redirects|\.nojekyll|\.DS_Store|[^/]*\.md)$/;

const ENTRY = new Set(["index.html", "index.svg", "build.txt"]);

export interface S3Meta {
	contentType: string;
	cacheControl: string;
	gzip: boolean;
}

/** Root-level names postbuild re-rolls every build (see build/runtime-manifest.mjs). */
export function perBuildRoots(manifest: {
	scramjetDir: string;
	controllerDir: string;
	swFile: string;
	riptideSwFile: string;
	sapphireSwFile: string;
}): string[] {
	return [
		`${manifest.scramjetDir}/`,
		`${manifest.controllerDir}/`,
		manifest.swFile,
		manifest.riptideSwFile,
		manifest.sapphireSwFile,
	];
}

/** null = do not upload. Throws on a file type it has never been told about. */
export function s3Meta(path: string, perBuild: string[]): S3Meta | null {
	if (SKIP.test(path)) return null;
	const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
	const contentType = TYPES[ext];
	if (!contentType) throw new Error(`s3-meta: no content type for "${path}" — add .${ext} to TYPES`);

	let cacheControl = STABLE_SHORT;
	if (path === "index.html") cacheControl = ENTRY_HTML;
	else if (ENTRY.has(path)) cacheControl = NO_CACHE;
	// Direct children of assets/ are vite's content-hashed output; the
	// subdirectories (img/, json/) are public/ files with stable names.
	else if (/^assets\/[^/]+$/.test(path) || perBuild.some((root) => path === root || (root.endsWith("/") && path.startsWith(root))))
		cacheControl = IMMUTABLE;
	else if (path.startsWith("elements/") || path.startsWith("assets/img/")) cacheControl = STABLE_LONG;

	// Bots are the only readers of robots.txt, and not all of them decode gzip.
	if (path === "robots.txt") return { contentType, cacheControl: STABLE_LONG, gzip: false };
	return { contentType, cacheControl, gzip: GZIP.has(ext) };
}

/**
 * Which builds a bucket still needs, recorded in the bucket itself (as
 * HISTORY_KEY) because S3 cannot say which build a file belonged to: an
 * object's LastModified is when it was uploaded, not when it stopped being
 * used, so pruning by age alone deleted the previous build the moment a
 * deploy replaced it, if that build was older than --keep-days.
 *
 * The previous build is kept however old it is, and any build retired less
 * than keepDays ago: the worker serves a cached index.html for up to a day
 * before asking the bucket (build/s3-sw.js), and open tabs keep loading
 * chunks from whatever build they started on.
 */
export const HISTORY_KEY = "deploy-history.json";
export interface Retired {
	stamp: string;
	retired: string | null;
	keys: string[];
}

export function planPrune(
	history: Retired[],
	stamp: string,
	keys: string[],
	existing: string[],
	now: number,
	keepDays: number,
): { history: Retired[]; stale: string[] } {
	const at = new Date(now).toISOString();
	const past = history.filter((b) => b.stamp !== stamp).map((b) => ({ ...b, retired: b.retired ?? at }));
	past.sort((a, b) => Date.parse(b.retired) - Date.parse(a.retired));
	const kept = past.filter((b, i) => i === 0 || now - Date.parse(b.retired) < keepDays * 86400_000);
	const next = [{ stamp, retired: null, keys }, ...kept];
	// A bucket with no history yet: nothing says which old files are still in
	// use, so nothing goes. The next deploy has the list.
	if (!history.length) return { history: next, stale: [] };
	const needed = new Set([HISTORY_KEY, ...next.flatMap((b) => b.keys)]);
	return { history: next, stale: existing.filter((key) => !needed.has(key)) };
}

if (import.meta.main) {
	const roots = perBuildRoots({
		scramjetDir: "4fy6c",
		controllerDir: "chsv1",
		swFile: "90lz87.js",
		riptideSwFile: "aaa111.js",
		sapphireSwFile: "4m2z7e.js",
	});
	const cache = (p: string) => s3Meta(p, roots)?.cacheControl;

	// A cached entry point would keep pointing at names the next deploy replaced.
	for (const p of ["index.svg", "build.txt"]) assert.equal(cache(p), NO_CACHE);
	assert.equal(cache("index.html"), ENTRY_HTML);
	for (const p of ["assets/bundle-3gym0ruc.js", "assets/inter-latin-400-normal-x.woff2", "4fy6c/qxpqtj.wasm", "chsv1/gcvlar.js", "90lz87.js", "4m2z7e.js"])
		assert.equal(cache(p), IMMUTABLE, p);
	// Stable names must never be immutable, or an edit never reaches anyone.
	assert.equal(cache("elements/pfpdeco/x.png"), STABLE_LONG);
	assert.equal(cache("assets/img/fav.png"), STABLE_LONG);
	assert.equal(cache("assets/json/ugs.json"), STABLE_SHORT);
	assert.equal(cache("favicon.svg"), STABLE_SHORT);
	// A root file that merely looks like a nonce is not one.
	assert.equal(cache("zzzzzz.js"), STABLE_SHORT);

	assert.equal(s3Meta("4fy6c/qxpqtj.wasm", roots)?.contentType, "application/wasm");
	assert.equal(s3Meta("assets/bundle-x.js", roots)?.gzip, true);
	assert.equal(s3Meta("elements/a.png", roots)?.gzip, false);
	for (const p of ["index.html", "a.css", "4fy6c/qxpqtj.wasm", "assets/json/ugs.json", "favicon.svg", "assets/gg-x.ttf"])
		assert.equal(s3Meta(p, roots)?.gzip, true, p);
	assert.equal(s3Meta("assets/x.woff2", roots)?.gzip, false);
	assert.deepEqual(s3Meta("robots.txt", roots), { contentType: TYPES.txt, cacheControl: STABLE_LONG, gzip: false });
	assert.equal(s3Meta("_redirects", roots), null);
	assert.equal(s3Meta("elements/pfpdeco/README.md", roots), null);
	assert.throws(() => s3Meta("assets/thing.xyz", roots), /no content type/);

	const day = 86400_000;
	const t0 = Date.parse("2026-01-01T00:00:00Z");
	// First deploy with history: prune nothing, start the record.
	let plan = planPrune([], "a", ["x", "a.js"], ["x", "old.js"], t0, 3);
	assert.deepEqual(plan.stale, []);
	// Previous build kept even though it went up 30 days ago.
	plan = planPrune(plan.history, "b", ["x", "b.js"], ["x", "a.js", "b.js", "old.js"], t0 + 30 * day, 3);
	assert.deepEqual(plan.stale, ["old.js"]);
	// Two quick deploys: both retired builds are within keepDays.
	plan = planPrune(plan.history, "c", ["x", "c.js"], ["x", "a.js", "b.js", "c.js"], t0 + 30 * day + 3600_000, 3);
	assert.deepEqual(plan.stale, []);
	// Days later only the one before the current build survives.
	plan = planPrune(plan.history, "d", ["x", "d.js"], ["x", "a.js", "b.js", "c.js", "d.js", HISTORY_KEY], t0 + 40 * day, 3);
	assert.deepEqual(plan.stale, ["a.js", "b.js"]);
	assert.deepEqual(plan.history.map((b) => b.stamp), ["d", "c"]);
	// Redeploying the same build does not retire it.
	plan = planPrune(plan.history, "d", ["x", "d.js"], ["x", "c.js", "d.js"], t0 + 41 * day, 3);
	assert.deepEqual(plan.stale, []);
	console.log("s3-meta: ok");
}
