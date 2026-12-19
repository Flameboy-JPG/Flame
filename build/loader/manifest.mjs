// The manifest a release publishes, and the checks a copy makes before it
// believes one. Runs in the loader worker, in the deploy scripts and in tests,
// so it uses WebCrypto only.
//
// A copy fetches the manifest and every file from whatever it can reach,
// including plain HTTP through someone else's wisp server. Nothing on that path
// is trusted: the signature says the manifest is ours, and the manifest says
// what every file must hash to.

/** A copy that reads a newer format keeps the build it has. */
export const FORMAT = 1;

const KEY = { name: "ECDSA", namedCurve: "P-256" };
const SIG = { name: "ECDSA", hash: "SHA-256" };

export const toBase64 = (bytes) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Base64, the form `fetch(url, { integrity: "sha256-…" })` takes. */
export async function sha256(bytes) {
  return toBase64(await crypto.subtle.digest("SHA-256", bytes));
}

/** `{ publicKey, privateKey }`: the public half as a base64 point for the profile, the private half as a JWK for a file. */
export async function generateKey() {
  const pair = await crypto.subtle.generateKey(KEY, true, ["sign", "verify"]);
  return {
    publicKey: toBase64(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

export async function sign(bytes, privateJwk) {
  const key = await crypto.subtle.importKey("jwk", privateJwk, KEY, false, ["sign"]);
  return toBase64(await crypto.subtle.sign(SIG, key, bytes));
}

/** True when any of the keys made this signature. Several keys, so one can be retired without stranding copies. */
export async function verify(bytes, signature, publicKeys) {
  let sig;
  try {
    sig = fromBase64(signature.trim());
  } catch {
    return false;
  }
  for (const text of publicKeys) {
    try {
      const key = await crypto.subtle.importKey("raw", fromBase64(text), KEY, false, ["verify"]);
      if (await crypto.subtle.verify(SIG, key, sig, bytes)) return true;
    } catch {
      // A key this browser cannot read is not a reason to refuse the others.
    }
  }
  return false;
}

/**
 * The manifest, or a thrown reason. Only shape is checked here: who wrote it
 * is `verify()`'s question and whether to take it is `accept()`'s.
 */
export function parse(text) {
  const m = JSON.parse(text);
  const str = (v) => typeof v === "string" && v.length > 0;
  if (!m || typeof m !== "object") throw new Error("not a manifest");
  if (!Number.isInteger(m.v)) throw new Error("no format");
  if (m.v !== FORMAT) return { v: m.v };
  if (!Number.isSafeInteger(m.seq) || m.seq <= 0) throw new Error("no sequence");
  if (!str(m.ref) || !str(m.sw) || typeof m.dir !== "string") throw new Error("incomplete");
  if (!Array.isArray(m.docs) || !m.docs.every(str)) throw new Error("no documents");
  if (!Array.isArray(m.boot) || !m.boot.every(str)) throw new Error("no boot set");
  if (!m.files || typeof m.files !== "object") throw new Error("no files");
  // Optional, and absent from manifests made before it existed.
  if (m.warm !== undefined && !(Array.isArray(m.warm) && m.warm.every(str))) throw new Error("bad warm set");
  for (const path of [m.sw, ...m.docs, ...m.boot, ...(m.warm ?? [])]) if (!m.files[path]) throw new Error(`unlisted file ${path}`);
  for (const entry of Object.values(m.files))
    if (!Array.isArray(entry) || !str(entry[0]) || !Number.isInteger(entry[1])) throw new Error("bad file entry");
  return m;
}

/**
 * Whether a verified manifest replaces the one a copy runs.
 * "old" also covers the same sequence: a source that is behind, or someone
 * replaying a signed manifest of a build that has since been fixed.
 */
export function accept(next, currentSeq) {
  if (next.v !== FORMAT) return "format";
  return next.seq > currentSeq ? "ok" : "old";
}
