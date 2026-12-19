import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";

// The one place the brand is read: vite.config.ts, postbuild and the svg/s3
// scripts all import this file, so they cannot disagree about what a run is
// building. A typo must stop the build; falling back to cherri would write a
// Cherri build wherever the caller meant Fern to go.
export const BRAND = process.env.BRAND || "cherri";
if (BRAND !== "cherri" && BRAND !== "fern") {
  throw new Error(`BRAND must be "cherri" or "fern" (got "${BRAND}")`);
}
// On every per-brand output (dist, svg, the manifest below), so one brand's
// build never overwrites or reads the other's.
export const SUFFIX = BRAND === "fern" ? "-fern" : "";

export const GLOBAL_NAMES = [
  "$scramjet",
  "$scramjetController",
  "$riptideRouter",
  "$sapphireRouter",
];

export const DOM_IDS = [
  "root",
  "cherri-google-font",
  "cherri-lyrics-tweaks",
  "splash",
];

export const ROTATE_CLASSES = [
  "home-wordmark",
  "home-wordmark-script",
  "home-splash",
  "home-search",
  "glass-pane",
];

export const VENDOR_FILES = {
  scramjet: ["scramjet.js", "scramjet.wasm"],
  controller: ["controller.api.js", "controller.inject.js", "controller.sw.js"],
};

export const FINGERPRINT_LITERALS = [
  "$scramjet$wrappostmessage",
  "$scramjet$pushsourcemap",
  "$scramjet$messagetype",
  "$scramjet$setrealmfn",
  "$scramjet$tempunused",
  "$scramjet$temploc",
  "$scramjet$rewrite",
  "$scramjet$import",
  "$scramjet$origin",
  "$scramjet$tryset",
  "$scramjet$clean",
  "$scramjet$prop",
  "$scramjet$meta",
  "$scramjet$wrap",
  "$scramjet$data",
  "$scramjet__",
  "__scramjet_controller_channel",
  "__scramjet_controller",
  "scramjet-attr-",
  "scramjet-attr",
  "scramjet-injected",
  "SCRAMJETCLIENTNAME",
  "SCRAMJETCLIENT",
  "ScramjetFetchTrackedClient",
  "ScramjetFetchHandler",
  "ScramjetClient",
  "ScramjetHeaders",
  "ScramjetFrame",
  "Scramjet",
  "libcurl_abort",
  "libcurl_load",
  "libcurl.js",
  "libcurl",
  "Libcurl",
  "@mercuryworkshop/scramjet",
  "ERROR FROM SCRAMJET INTERNALS",
  "SCRAMJET FUNCTION INTERCEPT",
  "scramjet original onevent function",
  "scramjet realm pollutant",
  "scramjet client global",
  "attempted to initialize a scramjet client, but one is already loaded - this is very bad",
  "YOU NEED TO USE `new ScramjetFrame()`! DIRECT IFRAMES WILL NOT WORK",
  "SCRAMJET",
  "scramjet",
  "$riptideRouter",
  "$sapphireRouter",
  "cherri-popups",
  "RiptideController",
  "riptide-sw-router",
  "sapphire-sw-router",
];

export const DEV_PATHS = {
  salt: "dev",
  scramjetPath: "/scramjet/scramjet.js",
  wasmPath: "/scramjet/scramjet.wasm",
  injectPath: "/controller/controller.inject.js",
  controllerApiPath: "/controller/controller.api.js",
  swPath: "/sw.js",
  proxyPrefix: "~/sj/",
};

function nonce(len) {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += ALPHA[bytes[i] % ALPHA.length];
  return out;
}

function uniqueNonces(count, len) {
  const set = new Set();
  while (set.size < count) set.add(nonce(len));
  return [...set];
}

function extensionOf(name) {
  return name.slice(name.lastIndexOf("."));
}

function sameLengthToken(literal, seed) {
  if (literal.length <= seed.length) return seed.slice(0, literal.length);
  let out = seed;
  while (out.length < literal.length) out += seed;
  out = out.slice(0, literal.length);
  if (literal.startsWith("$") && !out.startsWith("$")) out = "$" + out.slice(1);
  if (literal.startsWith("__")) out = "__" + out.slice(2);
  if (literal.endsWith("-")) out = out.slice(0, -1) + "-";
  if (/^[A-Z]/.test(literal) && !/^[A-Z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);
  return out;
}

// The data-theme values App.css names, as keys of the nonce map. Taken from the
// stylesheet, so a new theme block is covered without a list to keep in step.
export function themeKeysIn(css) {
  return [...new Set([...css.matchAll(/\[data-theme="([\w-]+)"\]/g)].map((m) => m[1]))];
}

// Rewrites each data-theme value in a stylesheet to its nonce. A key with no
// nonce is left as it is, which is what dev does (it has no manifest).
export function nonceThemeCss(css, themes) {
  return css.replace(/\[data-theme="([\w-]+)"\]/g, (match, key) =>
    themes[key] ? `[data-theme="${themes[key]}"]` : match,
  );
}

export function generateManifest(themeKeys = []) {
  const dirs = uniqueNonces(2, 5);
  const salt = randomBytes(8).toString("hex");
  const proxyPrefix = nonce(6) + "/";

  const files = {};
  const fileNonces = uniqueNonces(
    VENDOR_FILES.scramjet.length + VENDOR_FILES.controller.length + 3,
    6,
  );
  let cursor = 0;
  for (const group of [VENDOR_FILES.scramjet, VENDOR_FILES.controller]) {
    for (const original of group) files[original] = fileNonces[cursor++] + extensionOf(original);
  }
  const swFile = fileNonces[cursor++] + ".js";
  const riptideSwFile = fileNonces[cursor++] + ".js";
  const sapphireSwFile = fileNonces[cursor++] + ".js";

  const globalNonces = uniqueNonces(GLOBAL_NAMES.length, 7);
  const globals = {};
  GLOBAL_NAMES.forEach((name, i) => (globals[name] = "_" + globalNonces[i]));

  const idNonces = uniqueNonces(DOM_IDS.length, 7);
  const ids = {};
  DOM_IDS.forEach((id, i) => (ids[id] = "_" + idNonces[i]));

  const classNonces = uniqueNonces(ROTATE_CLASSES.length, 7);
  const classes = {};
  ROTATE_CLASSES.forEach((name, i) => (classes[name] = "_" + classNonces[i]));

  const themeNonces = uniqueNonces(themeKeys.length, 6);
  const themes = {};
  themeKeys.forEach((key, i) => (themes[key] = themeNonces[i]));

  const fpNonces = uniqueNonces(FINGERPRINT_LITERALS.length, 12);
  const fingerprints = {};
  FINGERPRINT_LITERALS.forEach((literal, i) => {
    fingerprints[literal] = sameLengthToken(literal, "_" + fpNonces[i]);
  });

  const attrBase = fingerprints["scramjet-attr"];
  if (attrBase && fingerprints["scramjet-attr-"]) {
    fingerprints["scramjet-attr-"] = attrBase + "-";
  }

  return {
    salt,
    scramjetDir: dirs[0],
    controllerDir: dirs[1],
    files,
    swFile,
    riptideSwFile,
    sapphireSwFile,
    globals,
    ids,
    classes,
    fingerprints,
    themes,
    proxyPrefix,
  };
}

export function manifestPath(target = "normal") {
  return resolve(process.cwd(), "build", `.runtime-manifest-${target}${SUFFIX}.json`);
}

export function writeManifest(target, manifest) {
  writeFileSync(manifestPath(target), JSON.stringify(manifest, null, 2));
}

export function loadManifest(target = "normal") {
  const path = manifestPath(target);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function definesFor(manifest, portable = false) {
  if (!manifest) return { ...DEV_PATHS };
  const lead = portable ? "" : "/";
  return {
    salt: manifest.salt,
    scramjetPath: `${lead}${manifest.scramjetDir}/${manifest.files["scramjet.js"]}`,
    wasmPath: `${lead}${manifest.scramjetDir}/${manifest.files["scramjet.wasm"]}`,
    injectPath: `${lead}${manifest.controllerDir}/${manifest.files["controller.inject.js"]}`,
    controllerApiPath: `${lead}${manifest.controllerDir}/${manifest.files["controller.api.js"]}`,
    swPath: `${lead}${manifest.swFile}`,
    riptideSwPath: `${lead}${manifest.riptideSwFile}`,
    sapphireSwPath: `${lead}${manifest.sapphireSwFile}`,
    proxyPrefix: manifest.proxyPrefix,
  };
}
