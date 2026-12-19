declare const __PROXY_PREFIX__: string;
declare const __SCRAMJET_PATH__: string;
declare const __SCRAMJET_WASM_PATH__: string;
declare const __CONTROLLER_INJECT_PATH__: string;
declare const __CONTROLLER_API_PATH__: string;

const DEV_PROXY_PREFIX = "~/sj/";
const DEV_SCRAMJET_PATH = "/scramjet/scramjet.js";
const DEV_WASM_PATH = "/scramjet/scramjet.wasm";
const DEV_INJECT_PATH = "/controller/controller.inject.js";
const DEV_CONTROLLER_API_PATH = "/controller/controller.api.js";

export const PROXY_PREFIX =
  typeof __PROXY_PREFIX__ === "string" ? __PROXY_PREFIX__ : DEV_PROXY_PREFIX;

export function scramjetAssetPath(): string {
  return typeof __SCRAMJET_PATH__ === "string" ? __SCRAMJET_PATH__ : DEV_SCRAMJET_PATH;
}

export function wasmAssetPath(): string {
  return typeof __SCRAMJET_WASM_PATH__ === "string" ? __SCRAMJET_WASM_PATH__ : DEV_WASM_PATH;
}

export function injectAssetPath(): string {
  return typeof __CONTROLLER_INJECT_PATH__ === "string"
    ? __CONTROLLER_INJECT_PATH__
    : DEV_INJECT_PATH;
}

export function controllerApiAssetPath(): string {
  return typeof __CONTROLLER_API_PATH__ === "string"
    ? __CONTROLLER_API_PATH__
    : DEV_CONTROLLER_API_PATH;
}

/** Scope-relative proxy prefix, e.g. `/~/sj/` or `/k7m2p9/`. */
export function proxyPrefixForScope(scopePath: string): string {
  const prefix = PROXY_PREFIX.startsWith("/") ? PROXY_PREFIX.slice(1) : PROXY_PREFIX;
  return `${scopePath}${prefix}`;
}

export function assetUrl(scopePath: string, path: string): string {
  const normalized = path.startsWith("/") ? path.slice(1) : path;
  return `${scopePath}${normalized}`;
}
