// Imported by scripts/build-deco-posters.ts as well as the Shop, so the file
// the script writes and the one the Shop asks for cannot drift apart. Keep it
// free of anything that needs vite (import.meta.env, assetUrl): bun runs it
// directly.

/** The still for a profile effect, relative to elements/profiledeco-still/. */
export function profileEffectStillName(asset: string): string {
  const dot = asset.lastIndexOf(".");
  return `${dot > 0 ? asset.slice(0, dot) : asset}.webp`;
}
