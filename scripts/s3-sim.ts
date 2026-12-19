/**
 * Local stand-in for an S3 bucket plus the cdn mirror, for rehearsing the S3
 * build before it touches a real bucket:
 *
 *   bun run build:svg -- --config <file with cdn: "http://localhost:4701/">
 *   bun run preview:s3
 *
 * Bucket (:4700) answers like S3's REST endpoint, under every URL shape:
 *   path-style       http://localhost:4700/<bucket>/index.html
 *                    http://s3.us-east-2.localhost:4700/<bucket>/index.html
 *   virtual-hosted   http://<bucket>.s3.localhost:4700/index.html
 *                    http://<bucket>.s3.us-east-2.localhost:4700/index.html
 *                    http://<bucket>.s3.dualstack.us-east-2.localhost:4700/index.html
 *   website endpoint http://<bucket>.s3-website-us-east-1.localhost:4700/
 *   key prefix       any of the above with /nested/app/ in front of the key
 * Any bucket name works; they all serve svg/. *.localhost resolves to loopback
 * and counts as a secure context, so service workers behave as they do on https.
 *
 * Like S3 it has no index document or listing on the REST shapes, sends no
 * CORS headers, never compresses on the fly (objects are stored gzipped, per
 * s3-meta.ts), and bills a 304 like any other GET — which is what
 * /__sim/stats counts.
 *
 * Cdn (:4701) serves the same tree with CORS open. Break it on purpose with
 *   /__sim/mode?m=ok|down|hang|stale|tamper   (add &sw=0 to refuse the worker)
 * and a second mirror on the next port (list it in the profile's "mirrors")
 * with its own &m2=…
 * because the happy path passing proves nothing about the fallback.
 */
import { readdir } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { SUFFIX, loadManifest } from "../build/runtime-manifest.mjs";
import { perBuildRoots, s3Meta } from "./s3-meta";

// BRAND=fern serves svg-fern/. Both sites' builds can be up at once on
// different ports (--port, --cdn-port).
const OUT = "svg" + SUFFIX;
const root = resolve(import.meta.dir, "..", OUT);
const arg = (name: string, fallback: number) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const bucketPort = arg("port", 4700);
const cdnPort = arg("cdn-port", 4701);
const PREFIX = "nested/app/";

const manifest = loadManifest("svg");
if (!manifest || !(await Bun.file(resolve(root, "index.html")).exists())) {
	console.error(`[s3-sim] no build in ${OUT}/ — run bun run build:svg${SUFFIX ? ":fern" : ""} first`);
	process.exit(1);
}
const perBuild = perBuildRoots(manifest);

async function walk(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const p = resolve(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walk(p)));
		else out.push(relative(root, p));
	}
	return out;
}

interface Obj {
	body: Uint8Array;
	raw: Uint8Array;
	headers: Record<string, string>;
}
const objects = new Map<string, Obj>();
for (const key of await walk(root)) {
	const meta = s3Meta(key, perBuild);
	if (!meta) continue;
	const raw = new Uint8Array(await Bun.file(resolve(root, key)).arrayBuffer());
	const body = meta.gzip ? Bun.gzipSync(raw, { level: 9 }) : raw;
	objects.set(key, {
		body,
		raw,
		headers: {
			"Content-Type": meta.contentType,
			"Cache-Control": meta.cacheControl,
			...(meta.gzip ? { "Content-Encoding": "gzip" } : {}),
			ETag: `"${Bun.hash(body).toString(16)}"`,
			"Accept-Ranges": "bytes",
			Server: "AmazonS3",
		},
	});
}

const s3Error = (code: string, status: number) =>
	new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${code}</Message></Error>`, {
		status,
		headers: { "Content-Type": "application/xml", Server: "AmazonS3" },
	});

function stats() {
	return {
		gets: 0,
		notModified: 0,
		denied: 0,
		bytes: 0,
		keys: {} as Record<string, number>,
		deniedKeys: [] as string[],
		// Every request in order, 403s and 304s included: all of them are billed.
		log: [] as string[],
	};
}
let bucketStats = stats();
// The mirror deploy-svg.sh pushes to, and a second free host serving the same
// tree (build/s3-loader.js falls back to it when the first is blocked).
let mirrorStats = [stats(), stats()];
const cdnModes = ["ok", "ok"];
// sw=0 refuses service worker scripts: a browser or filter that blocks the
// worker, and the closest a *.localhost URL gets to the plain-http website
// endpoint, which has none.
let noWorker = false;

function sim(url: URL): Response | null {
	if (!url.pathname.startsWith("/__sim/")) return null;
	const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
	if (url.pathname === "/__sim/stats") return Response.json({ mode: cdnModes[0], mode2: cdnModes[1], bucket: bucketStats, cdn: mirrorStats[0], cdn2: mirrorStats[1] }, { headers: cors });
	if (url.pathname === "/__sim/reset") {
		bucketStats = stats();
		mirrorStats = [stats(), stats()];
		return Response.json({ ok: true }, { headers: cors });
	}
	if (url.pathname === "/__sim/mode") {
		cdnModes[0] = url.searchParams.get("m") || "ok";
		cdnModes[1] = url.searchParams.get("m2") || "ok";
		noWorker = url.searchParams.get("sw") === "0";
		return Response.json({ mode: cdnModes[0], mode2: cdnModes[1], worker: !noWorker }, { headers: cors });
	}
	return s3Error("NoSuchKey", 404);
}

Bun.serve({
	port: bucketPort,
	hostname: "0.0.0.0",
	fetch(req) {
		const url = new URL(req.url);
		const control = sim(url);
		if (control) return control;
		const res = bucket(req, url);
		bucketStats.log.push(`${req.method} ${url.pathname} ${res.status} ${req.headers.get("sec-fetch-dest") ?? ""} ${req.headers.get("referer") ?? ""}`.trim());
		return res;
	},
});

function bucket(req: Request, url: URL): Response {
	// Which URL shape is this? Strip the fake TLD, then read the labels the
	// way S3 does: a host that starts at "s3" is path-style, anything in front
	// of it is the bucket.
	const host = url.hostname.replace(/\.?localhost$/, "").replace(/^\d+\.\d+\.\d+\.\d+$/, "");
	const labels = host ? host.split(".") : [];
	const s3At = labels.findIndex((l) => l === "s3" || l.startsWith("s3-"));
	const virtualHosted = s3At > 0;
	const website = virtualHosted && labels.slice(s3At).join(".").startsWith("s3-website");

	let key = decodeURIComponent(url.pathname.slice(1));
	if (!virtualHosted) {
		const slash = key.indexOf("/");
		// /bucket and /bucket/ are ListObjects, which the policy does not grant.
		if (slash < 0 || slash === key.length - 1) {
			bucketStats.denied++;
			return s3Error("AccessDenied", 403);
		}
		key = key.slice(slash + 1);
	}
	if (key.startsWith(PREFIX)) key = key.slice(PREFIX.length);
	// Only the website endpoint has an index document.
	if (website && (key === "" || key.endsWith("/"))) key += "index.html";

	const obj = noWorker && req.headers.get("service-worker") === "script" ? undefined : objects.get(key);
	if (!obj || (req.method !== "GET" && req.method !== "HEAD")) {
		// Without s3:ListBucket a missing key is a 403, not a 404.
		bucketStats.denied++;
		bucketStats.deniedKeys.push(`${req.method} ${url.pathname}`);
		return s3Error("AccessDenied", 403);
	}
	bucketStats.gets++;
	bucketStats.keys[key] = (bucketStats.keys[key] ?? 0) + 1;
	if (req.headers.get("if-none-match") === obj.headers.ETag) {
		bucketStats.notModified++;
		return new Response(null, { status: 304, headers: obj.headers });
	}
	bucketStats.bytes += obj.body.byteLength;
	return new Response(req.method === "HEAD" ? null : obj.body, { headers: obj.headers });
}

for (const [i, port] of [cdnPort, cdnPort + 1].entries())
	Bun.serve({
		port,
		hostname: "0.0.0.0",
		idleTimeout: 255,
		async fetch(req) {
			const url = new URL(req.url);
			const control = sim(url);
			if (control) return control;
			if (cdnModes[i] === "hang") return new Promise<Response>(() => {});
			if (cdnModes[i] === "down") return new Response("blocked", { status: 503 });

			const key = decodeURIComponent(url.pathname.slice(1));
			const obj = objects.get(key);
			if (!obj) return new Response("not found", { status: 404, headers: { "Access-Control-Allow-Origin": "*" } });
			mirrorStats[i].gets++;
			mirrorStats[i].keys[key] = (mirrorStats[i].keys[key] ?? 0) + 1;

			let body = obj.raw;
			if (cdnModes[i] === "stale" && key === "build.txt") body = new TextEncoder().encode("0000000000000000\n");
			// A mirror that serves working but altered code: integrity must refuse it.
			if (cdnModes[i] === "tamper" && key.endsWith(".js"))
				body = new TextEncoder().encode(`${new TextDecoder().decode(obj.raw)}\n;window.__tampered=true;`);
			mirrorStats[i].bytes += body.byteLength;
			return new Response(body, {
				headers: {
					"Content-Type": obj.headers["Content-Type"],
					// A broken mode must not be answered from the browser's cache of a
					// working one, or the failure being rehearsed never happens.
					"Cache-Control": cdnModes[i] === "ok" ? "public, max-age=604800" : "no-store",
					"Access-Control-Allow-Origin": "*",
				},
			});
		},
	});

console.log(`[s3-sim] ${objects.size} objects from ${OUT}/`);
console.log(`[s3-sim] bucket  http://localhost:${bucketPort}/my-bucket/index.html          (path-style)`);
console.log(`[s3-sim]         http://my-bucket.s3.localhost:${bucketPort}/index.html       (virtual-hosted)`);
console.log(`[s3-sim]         http://my-bucket.s3-website-us-east-1.localhost:${bucketPort}/   (website endpoint)`);
console.log(`[s3-sim]         …/${PREFIX}index.html                                  (key prefix)`);
console.log(`[s3-sim] cdn     http://localhost:${cdnPort}/   mode: /__sim/mode?m=ok|down|hang|stale|tamper`);
console.log(`[s3-sim] mirror  http://localhost:${cdnPort + 1}/   mode: &m2=…, same values`);
console.log(`[s3-sim] stats   http://localhost:${bucketPort}/__sim/stats   reset: /__sim/reset`);
