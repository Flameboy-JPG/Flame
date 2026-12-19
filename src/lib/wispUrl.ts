// The baked wisp URL is a filter's easiest block target: one grep of the bundle
// for "wss://" hands over the host. Reversed + base64 also hides the "d3NzOi8v"
// prefix plain base64 would give. Obfuscation only; devtools still shows it.

export function encodeWispUrl(url: string): string {
  return url ? btoa([...url].reverse().join("")) : "";
}

/**
 * The wisp URL the proxy should use in a pooled build. The pool lists a wisp
 * beside each api, on that entry's own domain, so when the filter blocks one
 * domain it takes both down together. The API probe already moves to an entry
 * that answers; this hands back the wisp listed with that entry. Only the
 * first entry's wisp used to be baked, so for anyone whose filter blocked it
 * the proxy never connected, whatever the API had failed over to.
 *
 * A setting that is one of the pool's own wisp URLs is a default, whichever
 * entry it came from. Anything else is an address the user typed in Settings
 * and is left alone.
 */
export function wispForBackend(
  setting: string,
  apiBase: string,
  apiPool: string[],
  wispPool: string[],
): string {
  const paired = wispPool[apiPool.indexOf(apiBase)] ?? "";
  return paired && wispPool.includes(setting) ? paired : setting;
}

export function decodeWispUrl(encoded: string): string {
  try {
    return encoded ? [...atob(encoded)].reverse().join("") : "";
  } catch {
    return "";
  }
}
