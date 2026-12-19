// Turns a finished portable build into what a loader mirror publishes:
//
//   index.svg, index.html   the static page of a copy (build/loader/page.js); either is a whole copy by itself
//   <worker>.js             the loader worker (build/loader/sw.js), and the wisp
//                           prober (build/loader/shared.js) run from the same file as a SharedWorker
//   m.draft.json            the manifest, still unsigned, and the keys it must
//                           verify with (scripts/loader-sign.ts turns it into m.json)
//   b/                      the build itself, untouched
//
//   bun scripts/loader-pack.ts [--out svg] [--profile prod] [--config backends.json]
//   BRAND=fern bun scripts/loader-pack.ts       (defaults to svg-fern and the fern profile)
//
// Run by build-svg.ts for a profile with a `loader` block, and by hand for the
// simulator (BUILD.md, "Loader").
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
import { checkFlags } from "../build/flag-guard.mjs";
import { FORMAT, sha256 } from "../build/loader/manifest.mjs";
import { hide } from "../build/loader/sources.mjs";
import { arg, loaderConf } from "./loader-conf.ts";

const root = resolve(import.meta.dir, "..");
const FERN = process.env.BRAND === "fern";
const out = resolve(root, arg("out") || (FERN ? "svg-fern" : "svg"));
const conf = loaderConf(resolve(root, arg("config") || "backends.json"), arg("profile") || (FERN ? "fern" : "prod"));
const die = (msg: string): never => {
  console.error(`[loader-pack] ${msg}`);
  process.exit(1);
};

if (!existsSync(join(out, "index.svg"))) die(`no build in ${out}`);
if (existsSync(join(out, "b"))) die(`${out} is already packed`);

// Everything the build wrote moves under b/, so the root is free for the
// loader's own files under the same names (index.svg, index.html).
const DIR = "b/";
const built = readdirSync(out);
if (built.includes(conf.worker)) die(`the build already has a file called ${conf.worker}: pick another "worker" name`);
mkdirSync(join(out, DIR));
for (const name of built) renameSync(join(out, name), join(out, DIR, name));

// The HTML document's ad script is for buckets: build-svg.ts wraps it in these
// markers so deploy-svg.sh can cut it from the copy a mirror gets. Cut here
// instead, because once the file is hashed into the manifest it cannot
// change. (The SVG document keeps the profile's ads, as on every mirror.)
{
  const html = join(out, DIR, "index.html");
  if (existsSync(html)) writeFileSync(html, readFileSync(html, "utf8").replace(/<!--ad-boot-->[\s\S]*?<!--\/ad-boot-->\n?/, ""));
}

function walk(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`],
  );
}
const files: Record<string, [string, number]> = {};
for (const path of walk(join(out, DIR)).sort()) {
  const bytes = readFileSync(join(out, DIR, path));
  files[path] = [await sha256(bytes), bytes.length];
}

const docs = ["index.svg", "index.html"].filter((d) => files[d]);
const texts = docs.map((d) => readFileSync(join(out, DIR, d), "utf8"));
const sw = /__SW_FILE__\s*=\s*"([^"]+)"/.exec(texts[0])?.[1] ?? die("the build's document names no worker");
if (!files[sw]) die(`the build's worker ${sw} is not in the build`);
// The boot set is what a first visit must have before the page can be shown:
// the documents, the worker script, and every file a document names. The rest
// (images, fonts, catalogs, the proxy's wasm) is fetched when it is asked for.
const named = Object.keys(files).filter((path) => texts.some((t) => t.includes(`"${path}"`) || t.includes(`"./${path}"`)));
const boot = [...new Set([...docs, sw, ...named])];
// What is fetched in the background after that, so a copy can go on working
// with every source gone: everything but the picture folders, which are most
// of the build and are fetched as they are looked at.
const warm = Object.keys(files).filter((path) => !boot.includes(path) && !/^(elements|assets\/img)\//.test(path));

const id = (JSON.parse(readFileSync(join(out, DIR, "version.json"), "utf8")) as { id: string }).id;
// Copies from before the mirror was a loader ask the mirror's root for
// version.json (src/lib/updateCheck.ts). Kept there, they are told to move to
// the official link, which is now this loader.
copyFileSync(join(out, DIR, "version.json"), join(out, "version.json"));
const { worker, keys, ...open } = conf;
const src = { ...open, wisp: open.wisp.map(hide) };
// ref and seq are the sign step's: the commit is not known until the files
// are committed, and the sequence is the moment of publishing.
writeFileSync(join(out, "m.draft.json"), JSON.stringify({ keys, manifest: { v: FORMAT, id, dir: DIR, sw, docs, boot, warm, src, files } }));

const gateHours = Math.max(0, Number(process.env.LOADER_GATE_HOURS) || 0);
const workerConf = { keys, ...src, ...(gateHours ? { gateMs: Math.round(gateHours * 3600_000) } : {}) };
const workerPart = async (file: string) =>
  (
    await esbuild.build({
      entryPoints: [resolve(root, file)],
      bundle: true,
      format: "iife",
      target: "es2022",
      minify: true,
      write: false,
      define: { __CONF__: JSON.stringify(workerConf) },
    })
  ).outputFiles[0].text.trim();
// One file, two workers: registered, it is the loader; started with
// new SharedWorker(), it is the wisp prober. A third file would be one more
// thing a copy has to upload, and the only one it could lose.
writeFileSync(
  join(out, worker),
  `if(typeof ServiceWorkerGlobalScope<"u"&&self instanceof ServiceWorkerGlobalScope){${await workerPart("build/loader/sw.js")}}else{${await workerPart("build/loader/shared.js")}}\n`,
);

const entry = "index.svg";
// The page's script sits in its markup, where no host is spelled out: its
// addresses are hidden the way the wisp ones are everywhere.
const pageConf = {
  sw: worker,
  entry,
  keys,
  homes: src.homes.map(hide),
  heads: { http: src.heads.http.map(hide), fresh: src.heads.fresh.map(hide) },
  wisp: src.wisp,
};
const page = (
  await esbuild.build({
    entryPoints: [resolve(root, "build/loader/page.js")],
    bundle: true,
    format: "iife",
    target: "es2020",
    minify: true,
    write: false,
    define: { __CONF__: JSON.stringify(pageConf) },
  })
).outputFiles[0].text.trim();
// It goes into a CDATA section of the SVG document as it is.
if (page.includes("]]>")) die("the page script contains ]]>, which would end its CDATA section");
// Two things come from the build's own document: its title, and the meta tag
// that carries __cherriHs. Together they are how the chat's link rule knows one
// of our pages (server/lib/linkAllow.ts), and the server only ever sees this page.
// texts[0] is the SVG document, so the tag is already self-closed for XHTML.
const title = /<title>[^<]*<\/title>/.exec(texts[0])?.[0] ?? die("the build's document has no title");
const marker = /<meta\b[^>]*__cherriHs[^>]*>/.exec(texts[0])?.[0] ?? die("the build's document has no history marker");
const icon = `data:image/svg+xml,${encodeURIComponent(readFileSync(join(out, DIR, "favicon.svg"), "utf8"))}`;
// Each site's own page color, so the wait before the app is not a flash of the other site.
const css = `html,body{margin:0;width:100%;height:100%;overflow:hidden;background:${FERN ? "#0b0f0d" : "#0c0405"}}foreignObject{overflow:visible}img{position:fixed;inset:0;margin:auto;transform:translateY(-30px)}p{position:fixed;left:0;right:0;top:calc(50% + 26px);margin:0;text-align:center;font:500 12px system-ui,sans-serif;color:#888}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}`;
// The icon is in the page so the browser does not ask the host for
// /favicon.ico: on a bucket that is a billed request per visitor, for a 403.
const head = `<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><link rel="icon" type="image/svg+xml" href="${icon.replace(/&/g, "&amp;")}" />${title}${marker}`;
const body = `<img src="${icon.replace(/&/g, "&amp;")}" alt="" width="64" height="64" /><p></p>`;
writeFileSync(
  join(out, "index.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><foreignObject width="100%" height="100%"><html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head>${head}<style><![CDATA[${css}]]></style></head><body>${body}<script>/*<![CDATA[*/${page}/*]]>*/</script></body></html></foreignObject></svg>\n`,
);
writeFileSync(
  join(out, "index.html"),
  `<!doctype html><html lang="en"><head>${head}<style>${css}</style></head><body>${body}<script>${page}</script></body></html>\n`,
);

// The page and worker written here never went through build-svg's gate. Only
// for a tree in the repo: a hand run with --out elsewhere is not what ships.
if (out.startsWith(`${root}/`) && checkFlags(out, "loader-pack")) process.exit(1);

const size = (name: string) => statSync(join(out, name)).size;
console.log(
  `[loader-pack] ${out.replace(`${root}/`, "")}: build ${id}, ${Object.keys(files).length} files, boot set ${boot.length} (${(boot.reduce((n, p) => n + files[p][1], 0) / 1e6).toFixed(1)} MB), then ${warm.length} more in the background (${(warm.reduce((n, p) => n + files[p][1], 0) / 1e6).toFixed(1)} MB); worker ${worker} ${size(worker)} B, index.svg ${size("index.svg")} B`,
);
