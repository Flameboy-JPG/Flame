import { useEffect, type CSSProperties } from "react";
import {
  equippedNameTags,
  useEquipped,
  usernameStyleCss,
  type UsernameStylePayload,
} from "../lib/equipped";
import { readableTextColor } from "./Badges";

// Reads the user's equipped name tags from cache and renders each as a pill.
// Silent if nothing is equipped — safe to drop into any name row.
//
// Deliberately identical to the role badges in Badges.tsx (same radius,
// weight, casing, tracking) so a bought tag sits in a name row without
// announcing that it came from the shop.
export default function NameTag({ username }: { username: string | null | undefined }) {
  const equipped = useEquipped(username ?? null);
  const tags = equippedNameTags(equipped).filter((t) => t.payload.text);
  if (tags.length === 0) return null;
  return (
    <>
      {tags.map((t) => (
        <NameTagPill key={t.itemId} text={t.payload.text!} color={t.payload.color} />
      ))}
    </>
  );
}

/** One tag as it is worn. The shop and the tag manager draw their previews
 * with this too, so a preview can't drift from the real thing again. */
export function NameTagPill({ text, color }: { text: string; color?: string | null }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] ${
        // Colorless tags fall back to the neutral chip Badges.tsx uses,
        // rather than --accent, which flips light/dark across themes and
        // would leave the label unreadable on half of them.
        color ? "" : "bg-(--bg-3) text-(--bright-text) border border-(--border-4)"
      }`}
      style={color ? { background: color, color: readableTextColor(color) } : undefined}
    >
      {text}
    </span>
  );
}

// One-shot Google Fonts loader — appends a <link> per family the first
// time any username references it, then never again. Fonts stay in the
// browser cache for future page loads. Sanitizes the family name so the
// URL can't be tampered with via a bad payload.
const loadedFonts = new Set<string>();
export function loadFont(family: string) {
  const clean = family.replace(/[^A-Za-z0-9 ]/g, "").trim();
  if (!clean || loadedFonts.has(clean)) return;
  loadedFonts.add(clean);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(clean).replace(/%20/g, "+")}&display=swap`;
  link.onerror = () => loadedFonts.delete(clean);
  document.head.appendChild(link);
  document.fonts?.load(`400 16px "${clean}"`).catch(() => {});
}

// Compiled CSS for whatever the user has equipped in username_color.
// Handles solid colors, glow (color + text-shadow), gradients (via
// background-clip: text) and Google-font swaps. Returns undefined when
// nothing is equipped so callers can fall back to their default styling.
//
// Pass `{ color: false }` where something else owns the color slot — a chat
// name whose author has a colored role, which wins. That drops both the solid
// color and the gradient (a background-clip fill would paint over the role
// color completely) while keeping the font and glow.
export function useUsernameStyle(
  username: string | null | undefined,
  opts?: { color?: boolean },
): CSSProperties | undefined {
  const equipped = useEquipped(username ?? null);
  const p = equipped.username_color?.payload as UsernameStylePayload | undefined;

  useEffect(() => {
    if (p?.font) loadFont(p.font);
  }, [p?.font]);

  if (!p) return undefined;
  return usernameStyleCss(p, opts);
}
