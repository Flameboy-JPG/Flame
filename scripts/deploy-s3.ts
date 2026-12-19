/**
 * Upload the svg/ build to S3 buckets.
 *
 *   bun run build:svg -- --profile prod
 *   bun run deploy:svg                     # cdn mirror FIRST, so index.html can pin it
 *   bun run deploy:s3 [group…] [--dry-run] [--init] [--jobs 4] [--keep-days 3]
 *
 * buckets.json (gitignored; see buckets.example.json) maps an AWS CLI profile
 * to its buckets, each optionally with a key prefix:
 *   { "personal": ["my-bucket", "other-bucket/some/prefix"] }
 *
 * What it is careful about:
 *   - Never wipes. New files go up first and index.html last, so a visitor
 *     never gets a page whose files are not there yet. The previous build is
 *     always kept, and any build retired less than --keep-days ago, for tabs
 *     still open on it and for the index.html the worker caches; what builds
 *     a bucket holds is recorded in it (deploy-history.json, see planPrune).
 *   - Skips what the bucket already has. Hashed names cannot change content,
 *     so after the first deploy this uploads a dozen files, not the 90MB tree.
 *   - Sets every object's type, cache lifetime and encoding explicitly
 *     (s3-meta.ts), and no ACLs: access comes from the bucket policy --init
 *     writes, which grants s3:GetObject and nothing else. No ListBucket means
 *     the bucket cannot be enumerated.
 *
 * Credentials come from the named AWS CLI profile (`aws sso login --profile …`).
 * Scope that identity to PutObject/DeleteObject/ListBucket on these buckets.
 */
import { readFileSync, rmSync } from "node:fs";
import { mkdtemp, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { BRAND, SUFFIX, loadManifest } from "../build/runtime-manifest.mjs";
import { HISTORY_KEY, IMMUTABLE, NO_CACHE, STABLE_LONG, perBuildRoots, planPrune, s3Meta, type Retired, type S3Meta } from "./s3-meta";

const root = resolve(import.meta.dir, "..");
// Per site (BRAND=fern: svg-fern/, buckets-fern.json, .cdn-ref-fern.json), so
// neither site's deploy can read the other's build or bucket list.
const OUT = "svg" + SUFFIX;
const BUCKETS = `buckets${SUFFIX}.json`;
const src = resolve(root, OUT);
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string, fallback: number) => {
	const i = argv.indexOf(`--${name}`);
	return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const dryRun = flag("dry-run");
const jobs = option("jobs", 4);
const keepDays = option("keep-days", 3);
const groups = argv.filter((a, i) => !a.startsWith("--") && !["--jobs", "--keep-days"].includes(argv[i - 1]));

function die(msg: string): never {
	console.error(`[deploy-s3] ${msg}`);
	process.exit(1);
}

/* -------------------------------------------------------------------------- */
/* what to upload                                                             */
/* -------------------------------------------------------------------------- */

async function walk(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const p = resolve(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await walk(p)));
		else out.push(relative(src, p));
	}
	return out;
}

const manifest = loadManifest("svg");
if (!manifest || !(await Bun.file(resolve(src, "index.html")).exists())) die(`no build in ${OUT}/ — run bun run build:svg${SUFFIX ? ":fern" : ""} first`);
// backends.json marks a mirror that does not exist yet with REPLACE-ME, and
// build-svg.ts refuses to build such a profile. This is the same refusal for a
// tree that got here some other way.
if ((await Bun.file(resolve(src, "index.html")).text()).includes("REPLACE-ME"))
	die(`REFUSING TO UPLOAD: the build in ${OUT}/ names a REPLACE-ME placeholder host (see backends.json)`);

const files = await walk(src);
// Same refusals as deploy-svg.sh: a bucket is just as public as the mirror.
const forbidden = files.filter((f) => /(^|\/)uploads\//.test(f) || f.endsWith(".map") || /(^|\/)\.env/.test(f));
if (forbidden.length) die(`REFUSING TO UPLOAD user uploads, source maps or env files:\n  ${forbidden.join("\n  ")}`);

interface Item extends S3Meta {
	key: string;
	path: string;
	size: number;
}
const stage = await mkdtemp(resolve(tmpdir(), "cherri-s3-"));
process.on("exit", () => rmSync(stage, { recursive: true, force: true }));

const stamp = (await Bun.file(resolve(src, "build.txt")).text()).trim();

// deploy-svg.sh records the commit it just pushed. A commit URL on jsDelivr is
// immutable and live at once, where the branch URL baked into the build can lag
// by hours — hours in which every visitor would fall back to the bucket. Only
// applied when that push was of this exact build; index.html and the worker
// carry no integrity hash of their own, so editing them here is safe.
function pinCdn(html: string): string {
	const current = html.match(/"cdn":"(https:\/\/cdn\.jsdelivr\.net\/gh\/([^/@"]+\/[^/@"]+)@[^/"]+\/)"/);
	if (!current) return html;
	let ref: { stamp?: string; repo?: string; sha?: string };
	try {
		ref = JSON.parse(readFileSync(resolve(root, `build/.cdn-ref${SUFFIX}.json`), "utf8"));
	} catch {
		ref = {};
	}
	if (ref.stamp !== stamp || ref.repo !== current[2] || !/^[0-9a-f]{40}$/.test(ref.sha ?? "")) {
		console.warn(`[deploy-s3] cdn not pinned: no deploy:svg of this build on record, so index.html keeps ${current[1]}`);
		return html;
	}
	const pinned = `https://cdn.jsdelivr.net/gh/${ref.repo}@${ref.sha}/`;
	console.log(`[deploy-s3] cdn pinned to ${pinned}`);
	return html.replace(current[1], pinned);
}

const items: Item[] = [];
for (const key of files) {
	const meta = s3Meta(key, perBuildRoots(manifest));
	if (!meta) continue;
	let bytes = new Uint8Array(await Bun.file(resolve(src, key)).arrayBuffer());
	// The worker fetches the proxy runtime from the same mirror (build/s3-sw.js).
	if (key === "index.html" || key === manifest.swFile) bytes = new TextEncoder().encode(pinCdn(new TextDecoder().decode(bytes)));
	let path = resolve(src, key);
	if (meta.gzip || key === "index.html") {
		if (meta.gzip) bytes = Bun.gzipSync(bytes, { level: 9 });
		path = resolve(stage, key);
		await mkdir(dirname(path), { recursive: true });
		await Bun.write(path, bytes);
	}
	items.push({ key, path, size: bytes.byteLength, ...meta });
}
// Entry points last, and index.html last of all.
const order = (item: Item) => (item.key === "index.html" ? 2 : item.cacheControl === NO_CACHE ? 1 : 0);
items.sort((a, b) => order(a) - order(b) || a.key.localeCompare(b.key));

/* -------------------------------------------------------------------------- */
/* aws                                                                        */
/* -------------------------------------------------------------------------- */

async function aws(profile: string, args: string[], mutates: boolean): Promise<string> {
	const full = [...args, "--profile", profile];
	if (dryRun && mutates) {
		console.log(`  [dry-run] aws ${full.join(" ")}`);
		return "";
	}
	const proc = Bun.spawn(["aws", ...full], { stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	if (code !== 0) throw new Error(`aws ${args.slice(0, 3).join(" ")} failed (${code}): ${err.trim()}`);
	return out;
}

async function pool<T>(list: T[], size: number, work: (item: T) => Promise<void>) {
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(size, list.length) }, async () => {
			while (next < list.length) await work(list[next++]);
		}),
	);
}

async function init(profile: string, bucket: string, prefix: string) {
	// Create unconditionally: a name someone else owns still fails loudly
	// (BucketAlreadyExists) instead of us silently deploying nowhere, and our
	// own bucket is a no-op. A head-bucket probe first was flaky under --jobs.
	await aws(profile, ["s3api", "create-bucket", "--bucket", bucket], true).catch((err: Error) => {
		if (!err.message.includes("BucketAlreadyOwnedByYou")) throw err;
	});
	// ACL-based public access stays blocked; only a bucket policy may open it.
	await aws(profile, ["s3api", "put-public-access-block", "--bucket", bucket, "--public-access-block-configuration",
		"BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false"], true);
	const policy = {
		Version: "2012-10-17",
		Statement: [{ Sid: "PublicRead", Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: `arn:aws:s3:::${bucket}/${prefix}*` }],
	};
	await aws(profile, ["s3api", "put-bucket-policy", "--bucket", bucket, "--policy", JSON.stringify(policy)], true);
}

async function deploy(profile: string, target: string) {
	const [bucket, ...rest] = target.split("/");
	const prefix = rest.length ? `${rest.join("/").replace(/\/+$/, "")}/` : "";
	if (flag("init")) await init(profile, bucket, prefix);

	const listed = await aws(profile, ["s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix, "--output", "json",
		"--query", "Contents[].{Key:Key,Size:Size,LastModified:LastModified}"], false);
	const existing = new Map<string, { Size: number; LastModified: string }>();
	for (const obj of (JSON.parse(listed || "null") ?? []) as { Key: string; Size: number; LastModified: string }[])
		existing.set(obj.Key.slice(prefix.length), obj);

	// A name that cannot change content, or art that changes size when it does,
	// is already there if its size matches. Everything else is small; resend it.
	const sizeIsEnough = (item: Item) => item.cacheControl === IMMUTABLE || item.cacheControl === STABLE_LONG;
	const todo = items.filter((item) => !(sizeIsEnough(item) && existing.get(item.key)?.Size === item.size));
	const put = (item: Item) =>
		aws(profile, ["s3", "cp", item.path, `s3://${bucket}/${prefix}${item.key}`, "--content-type", item.contentType,
			"--cache-control", item.cacheControl, ...(item.gzip ? ["--content-encoding", "gzip"] : []), "--only-show-errors"], true).then(() => {});
	await pool(todo.filter((i) => order(i) === 0), 8, put);
	for (const item of todo.filter((i) => order(i) > 0)) await put(item);

	// Read in dry runs too, so the plan printed is the real one. A missing
	// object is a bucket that predates the history, not an error.
	let history: Retired[] = [];
	if (existing.has(HISTORY_KEY))
		history = JSON.parse(await aws(profile, ["s3", "cp", `s3://${bucket}/${prefix}${HISTORY_KEY}`, "-"], false) || "[]");
	const plan = planPrune(history, stamp, items.map((i) => i.key), [...existing.keys()], Date.now(), keepDays);
	if (!history.length) console.log(`[deploy-s3] ${target}: no ${HISTORY_KEY} yet, so nothing is pruned this time`);
	await pool(plan.stale, 8, (key) => aws(profile, ["s3", "rm", `s3://${bucket}/${prefix}${key}`, "--only-show-errors"], true).then(() => {}));
	const historyPath = resolve(stage, `${bucket}-${HISTORY_KEY}`);
	await Bun.write(historyPath, JSON.stringify(plan.history));
	await aws(profile, ["s3", "cp", historyPath, `s3://${bucket}/${prefix}${HISTORY_KEY}`, "--content-type", "application/json",
		"--cache-control", "no-store", "--only-show-errors"], true);

	console.log(`[deploy-s3] ${target}: uploaded ${todo.length}, already there ${items.length - todo.length}, pruned ${plan.stale.length}`);
	console.log(`            https://${bucket}.s3.amazonaws.com/${prefix}index.html`);
}

/* -------------------------------------------------------------------------- */
/* run                                                                        */
/* -------------------------------------------------------------------------- */

const bucketsFile = Bun.file(resolve(root, BUCKETS));
if (!(await bucketsFile.exists())) die(`no ${BUCKETS} — copy buckets.example.json and list your buckets`);
const config = (await bucketsFile.json()) as Record<string, string[]>;
const chosen = groups.length ? groups : Object.keys(config);
for (const group of chosen) if (!Array.isArray(config[group])) die(`${BUCKETS} has no group "${group}". Available: ${Object.keys(config).join(", ")}`);

const targets = chosen.flatMap((profile) => config[profile].map((target) => ({ profile, target })));
// A bucket (or a prefix in one) is one site's. Listed for both, each deploy
// would put its own index.html over the other's and prune the other's files
// as a retired build. A prefix under the other site's target counts too: the
// listing a deploy prunes from covers everything below its own prefix.
const otherName = SUFFIX ? "buckets.json" : "buckets-fern.json";
const otherFile = Bun.file(resolve(root, otherName));
if (await otherFile.exists()) {
	const place = (target: string) => `${target.replace(/\/+$/, "")}/`;
	const theirs = Object.values((await otherFile.json()) as Record<string, string[]>).flat().map(place);
	const shared = targets.filter(({ target }) => theirs.some((t) => t.startsWith(place(target)) || place(target).startsWith(t)));
	if (shared.length)
		die(`REFUSING TO UPLOAD the ${BRAND} build: ${shared.map((t) => t.target).join(", ")} overlaps ${otherName}, which lists the other site's buckets`);
}
// A dot breaks the wildcard TLS certificate on https://<bucket>.s3.amazonaws.com.
for (const { target } of targets)
	if (target.split("/")[0].includes(".")) die(`bucket "${target}" has a dot in its name, which cannot be served over https virtual-hosted URLs`);
console.log(`[deploy-s3] build ${stamp}: ${items.length} objects → ${targets.length} bucket(s)${dryRun ? " (dry run)" : ""}`);
// One call per profile before fanning out: parallel aws processes that all
// find an expired token each refresh it, and the login service rate-limits
// that (429 CreateOAuth2Token), failing a bucket at random.
// Only profiles with a bucket to deploy: buckets.json may list an empty
// group (the links panel writes "personal": []) whose session is not logged in.
if (!dryRun) for (const profile of new Set(targets.map((t) => t.profile))) await aws(profile, ["sts", "get-caller-identity", "--no-cli-pager"], false);
const failed: string[] = [];
await pool(targets, jobs, async ({ profile, target }) => {
	try {
		await deploy(profile, target);
	} catch (e) {
		failed.push(target);
		console.error(`[deploy-s3] ${target}: ${(e as Error).message}`);
	}
});
if (failed.length) die(`FAILED: ${failed.join(", ")}`);
console.log("[deploy-s3] done. The API must allow these origins: set CORS_ORIGINS=@s3 (see server/lib/corsOrigins.ts).");
