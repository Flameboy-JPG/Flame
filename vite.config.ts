import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { execSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { stompPath } from "@sysce/stomp/path";
import * as esbuild from "esbuild";
import {
  BRAND,
  SUFFIX,
  generateManifest,
  writeManifest,
  definesFor,
  nonceThemeCss,
  themeKeysIn,
} from "./build/runtime-manifest.mjs";
import { encodeWispUrl } from "./src/lib/wispUrl";
import { renderEngineErrorPage } from "./src/lib/proxy/faultShell";
import { STOMP_DIR, STOMP_EPOXY_DIR, STOMP_ERROR_PAGE, servedName, shipped, sourceName } from "./src/lib/stompPaths";

// App.css names each theme's data-theme value. A build writes every one as a
// per-build nonce (build/runtime-manifest.mjs) before Vite minifies the sheet,
// so no theme keeps a fixed name in the shipped CSS. Dev has no manifest and
// keeps the names.
const themeNonceCss = (themes: Record<string, string>) => ({
  name: "theme-nonce-css",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!/\.css(\?|$)/.test(id)) return null;
    const out = nonceThemeCss(code, themes);
    return out === code ? null : out;
  },
});

// public/uploads holds real user images (pfps, banners, chat attachments), so
// it must never survive into a build artifact. This used to hardcode "dist",
// which silently did nothing for the SVG build (outDir=dist-svg) and shipped
// those uploads inside the published bundle. Read the resolved outDir instead.
const stripUploads = () => {
  let outDir = "dist";
  return {
    name: "strip-uploads-from-dist",
    apply: "build" as const,
    configResolved: (config: { build: { outDir: string } }) => {
      outDir = config.build.outDir;
    },
    closeBundle: async () => {
      await rm(resolve(__dirname, outDir, "uploads"), {
        recursive: true,
        force: true,
      });
    },
  };
};

// Fern is this same index.html and public/ with two things swapped. The icon
// keeps the name favicon.svg because the splash, the fallback avatar and the
// tab cloak all ask for it by that name. No data-theme on <html>: the theme
// is put there by applyTheme() once the script runs, as it is on Cherri.
const FERN_ICON = resolve(__dirname, "build/fern/favicon.svg");
const FERN_HTML = [
  ["<title>Dashboard | Coursera</title>", "<title>fern</title>"],
  ['<meta name="description" content="Learn online and earn credentials from top universities and companies on Coursera." />', '<meta name="description" content="fern" />'],
];
const fernBrand = () => {
  let outDir = "dist";
  let building = false;
  return {
    name: "fern-brand",
    configResolved: (config: { command: string; build: { outDir: string } }) => {
      outDir = config.build.outDir;
      building = config.command === "build";
    },
    transformIndexHtml: (html: string) =>
      FERN_HTML.reduce((out, [from, to]) => {
        // A plain replace is a silent no-op once index.html drifts, and the
        // Fern site would go out under the other name.
        if (!out.includes(from)) throw new Error(`fern-brand: index.html has no ${from}`);
        return out.replace(from, to);
      }, html),
    closeBundle: async () => {
      const dir = resolve(__dirname, outDir);
      // Also runs when the dev server closes and after a failed build, where
      // there may be no out dir; throwing then would hide the real error.
      if (building && existsSync(dir)) await copyFile(FERN_ICON, resolve(dir, "favicon.svg"));
    },
    configureServer: (server: import("vite").ViteDevServer) => {
      server.middlewares.use("/favicon.svg", (_req, res) => {
        res.setHeader("Content-Type", "image/svg+xml");
        createReadStream(FERN_ICON).pipe(res);
      });
    },
  };
};

const SAPPHIRE_SW_ENTRY = resolve(__dirname, "node_modules/@x8r/sapphire/src/router/swEntry.ts");
const SAPPHIRE_SW_OUT = resolve(__dirname, "public/sapphire-sw-router.js");
async function buildSapphireSw() {
  const result = await esbuild.build({
    entryPoints: [SAPPHIRE_SW_ENTRY],
    bundle: true,
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  await writeFile(SAPPHIRE_SW_OUT, result.outputFiles[0].text);
}

const sapphireSwBundle = () => ({
  name: "sapphire-sw-bundle",
  buildStart: async () => {
    await buildSapphireSw();
  },
  configureServer: (server: import("vite").ViteDevServer) => {
    server.watcher.add(resolve(__dirname, "node_modules/@x8r/sapphire/src"));
    server.watcher.on("change", async (file: string) => {
      if (file.includes("/node_modules/@x8r/sapphire/src/")) await buildSapphireSw();
    });
  },
});

/**
 * Build id, baked in at build time.
 *
 * Read straight from the local checkout — whether the repo is private is
 * irrelevant, because the machine running the build already has it. Nothing
 * here talks to GitHub, so there's no token to manage.
 *
 * Falls back to BUILD_ID (set it in CI, or when deploying an unpacked tarball
 * with no .git) and then to "dev", so a build never fails over versioning.
 */
function buildId(): string {
  if (process.env.BUILD_ID) return process.env.BUILD_ID;
  try {
    const sha = execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    // A dirty tree would otherwise report the last commit while shipping
    // something else entirely, which is exactly when you need the id to be
    // honest. Untracked files (build logs, generated caches on the prod host)
    // don't change what the bundle ships, so `-uno` keeps the id clean when
    // only untracked scratch files are present.
    const dirty = execSync("git status --porcelain -uno", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "dev";
  }
}


// The second engine (src/lib/stompEngine.ts) is served from two folders of its
// own, named in src/lib/stompPaths.ts: the package's dist/ (its service worker
// takes the folder as its scope) and the epoxy build it pins. The dev server
// answers them from node_modules and third_party; the normal builds copy them
// into the output. The SVG and loader builds do not carry the engine, so the
// plugin is not in them. One file is served under another name than the
// package's (flag-guard refuses the package's), and the error page is written
// here from src/lib/proxy/faultShell.ts.
const STOMP_EPOXY_SRC = resolve(__dirname, "third_party/stomp-epoxy");
const STOMP_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".html": "text/html; charset=utf-8",
  ".gz": "application/gzip",
};
const stompFiles = (build: boolean) => ({
  name: "stomp-files",
  configureServer: (server: import("vite").ViteDevServer) => {
    server.middlewares.use((req, res, next) => {
      const url = (req.url ?? "").split("?")[0];
      const dir = [STOMP_DIR, STOMP_EPOXY_DIR].find((d) => url.startsWith(d));
      if (!dir) return next();
      const name = decodeURIComponent(url.slice(dir.length));
      res.setHeader("cache-control", "no-cache");
      if (dir === STOMP_DIR && name === STOMP_ERROR_PAGE) {
        res.setHeader("content-type", STOMP_TYPES[".html"]);
        res.end(renderEngineErrorPage());
        return;
      }
      const root = dir === STOMP_DIR ? stompPath : STOMP_EPOXY_SRC;
      const file = normalize(join(root, dir === STOMP_DIR ? sourceName(name) : name));
      if (!file.startsWith(root + sep) || !shipped(relative(root, file)) || !existsSync(file) || !statSync(file).isFile()) return next();
      res.setHeader("content-type", STOMP_TYPES[extname(file)] ?? "application/octet-stream");
      createReadStream(file).pipe(res);
    });
  },
  writeBundle: async (options: { dir?: string }) => {
    if (!build || !options.dir) return;
    const copy = async (from: string, to: string, rename: (name: string) => string) => {
      for (const entry of readdirSync(from, { withFileTypes: true })) {
        const source = join(from, entry.name);
        if (entry.isDirectory()) {
          if (shipped(`${entry.name}/x`)) await copy(source, join(to, entry.name), (n) => n);
        } else if (shipped(entry.name)) {
          await mkdir(to, { recursive: true });
          await copyFile(source, join(to, rename(entry.name)));
        }
      }
    };
    await copy(stompPath, join(options.dir, STOMP_DIR), servedName);
    await copy(STOMP_EPOXY_SRC, join(options.dir, STOMP_EPOXY_DIR), (n) => n);
    await writeFile(join(options.dir, STOMP_DIR, STOMP_ERROR_PAGE), renderEngineErrorPage());
  },
});

export default defineConfig(({ command, mode }) => {
  // Vite does not put .env into process.env for its own config, so the ports
  // declared there were silently ignored: the dev proxy pointed at a port the
  // API was never on. Empty prefix so unprefixed keys come through too.
  const env = loadEnv(mode, process.cwd(), "");
  const frontendPort = Number(env.FRONTEND_PORT) || 2000;
  const backendPort = Number(env.BACKEND_PORT) || 2001;
  const portable = process.env.VITE_BASE === "./";
  const buildTarget =
    process.env.CHERRI_BUILD_TARGET === "svg" ||
    process.env.VITE_OUT_DIR === "dist-svg" + SUFFIX
      ? "svg"
      : "normal";
  // One source of truth for "is this the single-file SVG build". See the build
  // block below for what it changes.
  const svgBuild = buildTarget === "svg";
  const apiUrl = (process.env.VITE_API_BASE || "").replace(/\/+$/, "");
  const apiPool = (process.env.VITE_API_POOL || "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (apiPool.length === 0 && apiUrl) apiPool.push(apiUrl);
  // One per pool entry, in the pool's order. Empty entries are kept: the app
  // pairs them with the api pool by position.
  const wispPool = process.env.VITE_WISP_POOL
    ? process.env.VITE_WISP_POOL.split(",").map((entry) => entry.trim())
    : [];

  // "custom" has no block in App.css (its colours are set at run time), but it
  // is still a data-theme value the page carries, so it gets a nonce too.
  const themeKeys = [...themeKeysIn(readFileSync(resolve(__dirname, "src/App.css"), "utf8")), "custom"];
  let runtimePaths = definesFor(null);
  let themeMap: Record<string, string> = {};
  if (command === "build") {
    const manifest = generateManifest(themeKeys);
    writeManifest(buildTarget, manifest);
    runtimePaths = definesFor(manifest, portable);
    themeMap = manifest.themes;
  }

  // Stable per deployment so settings survive rebuilds on the same host/commit.
  const storageSalt = command === "build" ? buildId() : "dev";

  return {
  base: process.env.VITE_BASE ?? "/",
  // Vite keys its pre-bundled deps on the plugin list, which differs by brand,
  // so two dev servers in one checkout (the `fullstack` and `fern` launch
  // configs) would each throw away the other's cache while it is serving.
  cacheDir: SUFFIX ? "node_modules/.vite" + SUFFIX : undefined,
  define: {
    __BUILD_ID__: JSON.stringify(buildId()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __STORAGE_SALT__: JSON.stringify(storageSalt),
    __PROXY_PREFIX__: JSON.stringify(runtimePaths.proxyPrefix),
    __SCRAMJET_PATH__: JSON.stringify(runtimePaths.scramjetPath),
    __SCRAMJET_WASM_PATH__: JSON.stringify(runtimePaths.wasmPath),
    __CONTROLLER_INJECT_PATH__: JSON.stringify(runtimePaths.injectPath),
    __CONTROLLER_API_PATH__: JSON.stringify(runtimePaths.controllerApiPath),
    __PORTABLE__: JSON.stringify(portable),
    // Two questions that used to be one. __FERN__ is the look (the second
    // shell, its layouts, face and shapes) and is on for both sites on this
    // branch; LOOK=classic builds Cherri the old way. __FERN_BRAND__ is whose
    // site it is: name, scheme, logo, accent, changelog and legal text.
    __FERN__: JSON.stringify(BRAND === "fern" || process.env.LOOK !== "classic"),
    __FERN_BRAND__: JSON.stringify(BRAND === "fern"),
    // The vertical-tab shell and the sign-in dialog it draws. Fern's alone:
    // Cherri wears the look around its own tab strip and toolbar.
    __FERN_SHELL__: JSON.stringify(BRAND === "fern"),
    __API_URL__: JSON.stringify(apiUrl),
    __API_POOL__: JSON.stringify(portable ? apiPool : []),
    __WISP_URL__: JSON.stringify(encodeWispUrl((process.env.VITE_WISP_URL || "").trim())),
    __WISP_POOL__: JSON.stringify(portable ? wispPool.map(encodeWispUrl) : []),
    __THEME_ATTRS__: JSON.stringify(themeMap),
  },
  build: {
    outDir: process.env.VITE_OUT_DIR ?? "dist" + SUFFIX,
    sourcemap: false,
    // scripts/build-svg.ts re-bundles the whole graph into one IIFE and then
    // deletes the chunks, so per-chunk work here is work on files that never
    // ship. The manualChunks split below still matters even for SVG: postbuild
    // keys its SKIP_CHUNKS obfuscation exclusions off these names.
    //
    // modulePreload is the load-bearing one, and it is about size, not speed:
    // vite's preload helper carries a baked-in list of every chunk filename,
    // and esbuild inlines that list into the IIFE. Leave it on and every chunk
    // name is still "referenced" from the bundle, so the prune step can't touch
    // them — 7MB of dead JS ships, and the page injects
    // <link rel="modulepreload"> for each one. Turning it off drops the list,
    // and the whole 7MB becomes prunable.
    ...(svgBuild
      ? {
          modulePreload: false as const,
          reportCompressedSize: false,
        }
      : {}),
    rolldownOptions: {
      output: {
        minify:
          command === "build"
            ? {
                compress: {
                  dropConsole: true,
                  dropDebugger: true,
                },
                mangle: true,
              }
            : false,
        manualChunks(id) {
          // App code, pinned deliberately: the codec's source is stringified
          // into every proxied page, so it must never land in a chunk
          // postbuild obfuscates. Its own chunk is what makes that
          // guaranteeable — see src/lib/proxy/urlCodec.ts and SKIP_CHUNKS.
          // No "proxy-" in the name: a filter that reads file names blocks on it.
          if (/lib[\\/]proxy[\\/]urlCodec/.test(id)) return "urlcodec";
          // Small helpers the entry already loads. Left alone each one became
          // its own preloaded chunk, and postbuild gives every chunk its own
          // string decoder: fifteen requests and fifteen decoders for a few KB
          // of code. Only add a module whose imports are all on this list (a
          // manual chunk pulls its dependencies in with it) and that the entry
          // reaches statically, or first load grows instead of shrinking.
          if (
            /[\\/]src[\\/]lib[\\/](api-origin|app-root|assetUrl|billing|brand|check|checkPlan|clamp|clipboard|color|deviceId|domTags|externals|fingerprint|me|popupEvents|session|shellNavigate|storage|version|viewAs|wispUrl)\.ts$/.test(
              id,
            )
          )
            return "app-shared";
          // Our own, in the library's plain chunk: it only ever runs beside the
          // library, and every property read in it would pay the string decoder.
          if (/[\\/]src[\\/]lib[\\/]signals\.ts$/.test(id)) return "fingerprint";
          if (!id.includes("node_modules")) return;
          // Only the proxy boot (a dynamic import) needs the transports, but
          // sharing a chunk with the small scramjet shims the entry imports
          // made every visitor preload libcurl's 2 MB of base64 wasm.
          //
          // One chunk each: a browser only ever runs the transport its setting
          // names, and each carries its own 1.7-2 MB of base64 wasm, so a
          // shared chunk made every proxy start download both.
          //
          // Neutral names on purpose. A filter that reads file names blocks on
          // "proxy-", "transport-" and "setup-". And not "-libcurl": postbuild
          // scrubs that word out of every file, import paths included, but
          // renames no file, so the chunk was imported by a name that was not
          // on disk. The "vendor-" prefix is what keeps postbuild from
          // obfuscating them, and postbuild's eager-load guard matches
          // "vendor-net-core-".
          if (/libcurl-transport/.test(id)) return "vendor-net-1";
          if (/epoxy-transport|epoxy-tls/.test(id)) return "vendor-net-2";
          if (id.includes("@mercuryworkshop")) return "vendor-net-core";
          if (id.includes("livekit-client")) return "livekit";
          if (id.includes("@fingerprintjs")) return "fingerprint";
          if (id.includes("motion") || id.includes("framer")) return "motion";
          if (/[\\/]react(-dom)?[\\/]/.test(id) || id.includes("scheduler")) return "react";
          // Third-party code that otherwise lands inside obfuscated app chunks,
          // where every property access in it pays the string-array decoder.
          // "react-router" is skipped by postbuild's "react" prefix, the rest by
          // "vendor-". Nothing here says anything about what the site is.
          if (/[\\/]react-router(-dom)?[\\/]/.test(id)) return "react-router";
          if (id.includes("/jszip/")) return "vendor-jszip";
          // Not just speed: the obfuscator renamed the self-reference inside
          // BrowserData's class expression but not the class name, so
          // `new Sapphire()` threw "_0x…[_0x…(…)] is not a function" and the
          // proxy never started.
          if (id.includes("/@x8r/sapphire/")) return "vendor-sapphire";
          if (id.includes("/fuse.js/")) return "vendor-fuse";
          if (/@uimaxbai[\\/]am-lyrics|[\\/](lit|lit-html|lit-element|@lit)[\\/]/.test(id)) return "vendor-lyrics";
          // Left to the default split, every icon shared by two pages became its
          // own chunk with its own copy of the string-array decoder, and ~37 of
          // them were modulepreloaded on first load.
          if (id.includes("/lucide-react/")) return "vendor-lucide";
        },
      },
    },
  },
  plugins: [
    react(),
    themeNonceCss(themeMap),
    stripUploads(),
    sapphireSwBundle(),
    ...(portable || svgBuild ? [] : [stompFiles(command === "build")]),
    ...(BRAND === "fern" ? [fernBrand()] : []),
    viteStaticCopy({
      targets: [
        {
          // Source maps are excluded: they added ~3MB to dist/ and expose the
          // proxy internals with no production benefit.
          src: [
            "node_modules/@mercuryworkshop/scramjet/dist/*.*",
            "!node_modules/@mercuryworkshop/scramjet/dist/*.map",
          ],
          dest: "scramjet",
          rename: { stripBase: 4 },
        },
        {
          src: [
            "node_modules/@mercuryworkshop/scramjet-controller/dist/*.*",
            "!node_modules/@mercuryworkshop/scramjet-controller/dist/*.map",
          ],
          dest: "controller",
          rename: { stripBase: 4 },
        },
      ],
    }),
  ],
  server: {
    port: frontendPort,
    // Tunnelled dev (playit) arrives with a Host header vite doesn't know, and
    // the default host check rejects it. Subdomain wildcards, not a blanket
    // `true`, so this stays scoped to the tunnel providers.
    allowedHosts: [".ply.gg", ".playit.gg", ".trycloudflare.com"],
    headers: {
      // COOP without COEP: popup isolation, but deliberately NOT
      // cross-origin-isolated. See the onSend hook in server/index.ts for why.
      "Cross-Origin-Opener-Policy": "same-origin",
    },
    proxy: {
      "/api": {
        target: `http://localhost:${backendPort}`,
        changeOrigin: true,
        ws: true,
      },
      // The games library, served by the backend (server/routes/fruit.ts).
      "/fruit": {
        target: `http://localhost:${backendPort}`,
        changeOrigin: true,
      },
    },
    // The games library's clone is 2.4 GB of files no page imports.
    watch: { ignored: ["**/vendor/**"] },
  },
  };
});
