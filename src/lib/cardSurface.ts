import { createContext, useContext, type CSSProperties } from "react";
import type { BadgeEntry } from "../components/Badges";
import { mediaUrl } from "./assetUrl";
import { hasPlusPerks } from "./permissions";

// True when the surrounding profile card is painted with a user's custom
// gradient. Panels sitting on such a card have to go translucent, otherwise
// they punch opaque holes in the gradient the user paid for.
//
// Components rendered *inside* ProfileCardShell read this via
// useCardHasGradient(). JSX built in the parent's own render (i.e. the
// children passed to the shell) is created outside the provider, so that code
// computes the flag directly and calls cardSurface() with it.
export const CardGradientContext = createContext(false);

export function useCardHasGradient(): boolean {
  return useContext(CardGradientContext);
}

// Background + border for a panel on a profile card. `solid` is the full
// non-gradient class string (background *and* border) so callers that need a
// visible border in the plain case can keep it. Both branches always carry a
// border so swapping between them never shifts layout by a pixel.
export function cardSurface(
  hasGradient: boolean,
  solid = "bg-(--bg-2) border border-transparent",
) {
  return hasGradient
    ? "bg-black/25 backdrop-blur-sm border border-white/10"
    : solid;
}

// Same idea for the recessed/darker surfaces (thumbnails, inset rows).
export function cardSurfaceSunken(hasGradient: boolean, solid = "bg-(--bg-3)") {
  return hasGradient ? "bg-black/30 backdrop-blur-sm" : solid;
}

// The banner strip across a profile header or a member card: an uploaded
// image, a colour or gradient the user typed, or a gradient derived from the
// name when nothing is set.
//
// Whether an image is allowed is decided in here from the badges. The three
// copies this replaced each took a `premium` flag instead, and the member
// directory passed a different check from the profile pages, so a banner that
// showed on the profile drew as a flat colour in the directory.
export function bannerStyle(
  banner: string | null | undefined,
  username: string | null | undefined,
  badges?: BadgeEntry[] | null,
): CSSProperties {
  const value = banner?.trim();
  if (value) {
    if (/^https?:\/\//.test(value) || value.startsWith("/")) {
      return hasPlusPerks(badges)
        ? {
            backgroundImage: `url(${mediaUrl(value)})`,
            backgroundSize: "cover",
            backgroundPosition: "center",
          }
        : { backgroundColor: "#6272a4" };
    }
    if (/^(?:linear|radial|repeating-linear|repeating-radial)-gradient\(/.test(value))
      return { backgroundImage: value };
    return { backgroundColor: value };
  }
  const hue = username ? (username.charCodeAt(0) + username.length * 43) % 360 : 210;
  return {
    backgroundImage: `linear-gradient(135deg, hsl(${hue}, 76%, 54%), hsl(${(hue + 72) % 360}, 74%, 46%))`,
  };
}

// The banner strip at the top of a profile card. With no banner it is the name
// gradient, except on a card painted with the user's own gradient: there the
// strip stays clear, or it would sit on top of the colours they picked.
export function cardBannerStyle(profile: {
  banner?: string | null;
  username?: string | null;
  badges?: BadgeEntry[] | null;
  cardGradient?: string | null;
}): CSSProperties | undefined {
  if (!profile.banner?.trim() && parseCardGradient(profile.cardGradient)) return undefined;
  return bannerStyle(profile.banner, profile.username, profile.badges);
}

// users.cardGradient is a JSON string of two colours, top then bottom. Anything
// else (unset, hand-edited, an older shape) reads as "no gradient".
export function parseCardGradient(raw?: string | null): [string, string] | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string")
      return [v[0], v[1]];
  } catch {
    /* not JSON */
  }
  return null;
}
