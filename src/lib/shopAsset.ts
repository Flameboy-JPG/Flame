// One place that turns a decoration or effect payload into image URLs, so
// the avatar, the profile card and the shop preview cannot disagree about
// where a built-in file or an uploaded one lives.
import { assetUrl, mediaUrl } from "./assetUrl";
import { profileEffectStillName } from "./profileEffectStill";

export type ShopImagePayload = { asset?: string; style?: string; url?: string; stillUrl?: string };
export type ImageSource = { anim: string; still: string | null };

// The seed names one file, but a gif/webp/apng variant dropped into the
// folder still works: each is tried in turn when the one before 404s.
function withExtensions(asset: string, order: string[]): string[] {
  const dot = asset.lastIndexOf(".");
  if (dot <= 0) return [asset];
  const base = asset.slice(0, dot);
  const ext = asset.slice(dot);
  return [ext, ...order.filter((e) => e !== ext)].map((e) => base + e);
}

const uploaded = (p: ShopImagePayload): ImageSource[] =>
  p.url ? [{ anim: mediaUrl(p.url), still: p.stillUrl ? mediaUrl(p.stillUrl) : null }] : [];

export function decorationSources(p: ShopImagePayload): ImageSource[] {
  if (p.url) return uploaded(p);
  if (!p.asset) return [];
  return withExtensions(p.asset, [".gif", ".apng", ".png", ".webp"]).map((c) => ({
    anim: assetUrl(`elements/pfpdeco/${c}`),
    still: assetUrl(`elements/pfpdeco-still/${c}`),
  }));
}

export function effectSources(p: ShopImagePayload): ImageSource[] {
  if (p.url) return uploaded(p);
  if (!p.asset) return [];
  const still = assetUrl(`elements/profiledeco-still/${profileEffectStillName(p.asset)}`);
  return withExtensions(p.asset, [".gif", ".apng", ".webp", ".png"]).map((c) => ({
    anim: assetUrl(`elements/profiledeco/${c}`),
    still,
  }));
}
