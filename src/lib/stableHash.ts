/**
 * 64-bit hash over a canonical JSON encoding (object keys sorted at every
 * level), as a hex string. Used to tell whether a cloud-save payload changed
 * since the last upload without shipping it: localStorage dumps in insertion
 * order, so the same data can serialize differently between two dumps.
 *
 * Not cryptographic — nothing here is verified against an adversary, it only
 * has to be stable and cheap for payloads up to a few megabytes.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Two 32-bit FNV-1a-style lanes (different offset bases and multipliers)
 * joined into 64 bits. The first version did textbook 64-bit FNV with BigInt, four BigInt ops
 * per char at ~20 ns each: a few-MB dump took most of a second on a fast
 * laptop and several on a Chromebook, every two minutes. Math.imul keeps it in
 * small ints.
 */
export function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export function stableHash(value: unknown): string {
  return hash64(canonicalJson(value));
}
