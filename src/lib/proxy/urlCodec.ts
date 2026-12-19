/**
 * The URL codec handed to Scramjet's Controller.
 *
 * These two functions leave this realm. The controller ships them into every
 * proxied page by stringifying them — `codecEncode: ${fn.toString()}` inside a
 * data: URL that the page evaluates — so the source text has to stand entirely
 * on its own. Anything the body references that lives in *this* bundle's scope
 * is undefined over there.
 *
 * That is why this module exists separately from boot.ts, why vite.config.ts
 * pins it to its own "urlcodec" chunk, and why build/postbuild.mjs lists
 * that chunk in SKIP_CHUNKS. Obfuscation rewrites function bodies to call
 * module-scope helpers (the string-array accessor and its constant tables), so
 * an obfuscated copy dies on `_0x… is not defined` the moment the page runs
 * it — which kills injectScramjet and takes the whole proxy down with no error
 * pointing anywhere near the build.
 *
 * Keep these self-contained: no imports, no module-scope constants, no helper
 * functions. Only globals that exist in any browser realm.
 */
export const urlCodec = {
  encode: (str: string): string => {
    if (!str) return str;
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode: (str: string): string => {
    if (!str) return str;
    let b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  },
};
