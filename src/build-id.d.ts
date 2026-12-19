/** Injected by `define` in vite.config.ts at build time. */
declare const __BUILD_ID__: string;
declare const __BUILD_TIME__: string;
declare const __STORAGE_SALT__: string;
declare const __PROXY_PREFIX__: string;
declare const __SCRAMJET_PATH__: string;
declare const __SCRAMJET_WASM_PATH__: string;
declare const __CONTROLLER_INJECT_PATH__: string;
declare const __CONTROLLER_API_PATH__: string;
declare const __PORTABLE__: boolean;
/** True when the build wears Fern's look: every `BRAND=fern` build, and
 * Cherri's unless `LOOK=classic`. Absent under `bun test`. */
declare const __FERN__: boolean;
/** True only in a `BRAND=fern` build: whose site it is. Absent under `bun test`. */
declare const __FERN_BRAND__: boolean;
/** True only in a `BRAND=fern` build: the second shell and its sign-in dialog. */
declare const __FERN_SHELL__: boolean;
declare const __API_URL__: string;
declare const __API_POOL__: string[];
/** VITE_WISP_URL run through encodeWispUrl() (src/lib/wispUrl.ts). */
declare const __WISP_URL__: string;
/** App.css's data-theme keys mapped to this build's nonces (build/runtime-manifest.mjs). */
declare const __THEME_ATTRS__: Record<string, string>;
