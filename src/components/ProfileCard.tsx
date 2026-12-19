import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { useUsernameStyle } from "./NameTag";
import { useEquipped } from "../lib/equipped";
import { CardGradientContext, parseCardGradient } from "../lib/cardSurface";
import { cardInk } from "../lib/cardContrast";
import { effectSources, type ShopImagePayload } from "../lib/shopAsset";

// Out of Chat.tsx, where the card was first drawn, so the Profile page can
// show the very same card as its preview instead of a second copy of it.

export function ProfileCardShell({
  profile,
  children,
  className = "w-96 shrink-0 shadow-2xl",
}: {
  profile: { username: string; cardGradient?: string | null };
  children: React.ReactNode;
  /** Size and lift. The default is the chat popover's fixed width and drop
   * shadow; a card that sits in a page passes its own instead. */
  className?: string;
}) {
  const equipped = useEquipped(profile.username);
  const effectPayload = equipped.profile_effect?.payload as ShopImagePayload | undefined;
  const gradient = parseCardGradient(profile.cardGradient);
  // Overshoot the gradient by 1% on each end so the very first and last
  // rows never fall into the browser's interpolation gray zone — that's
  // what caused the "line of the opposite color" hairline at the edges.
  // Also lock size + no-repeat so no seam creeps in from tiling defaults.
  const shellStyle: React.CSSProperties = gradient
    ? {
        backgroundImage: `linear-gradient(to bottom, ${gradient[0]} -1%, ${gradient[1]} 101%)`,
        backgroundRepeat: "no-repeat",
        backgroundSize: "100% 100%",
      }
    : {};
  // Re-point the text tokens for everything inside the card: the theme's ink
  // is picked for the theme's surfaces, not for whatever gradient was chosen.
  const ink = gradient ? cardInk(gradient[0], gradient[1]) : null;
  if (ink) {
    Object.assign(shellStyle, {
      "--text": ink.text,
      "--bright-text": ink.bright,
      "--text-muted": ink.muted,
    });
  }
  return (
    <div
      className={`${className} overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) relative isolate`}
      style={shellStyle}
    >
      {ink && ink.scrim > 0 && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ backgroundColor: `${ink.mode === "light" ? "rgb(0 0 0" : "rgb(255 255 255"} / ${ink.scrim})` }}
        />
      )}
      <CardGradientContext.Provider value={!!gradient}>
        <div className="relative z-10">{children}</div>
      </CardGradientContext.Provider>
      {effectPayload && (
        <ProfileEffectOverlay payload={effectPayload} />
      )}
    </div>
  );
}

// Renders an equipped profile_effect over the whole card. Prefers the
// effect's image, a built-in file or an upload (shopAsset.ts);
// falls back to a static CSS gradient/pattern for known styles. Fades in
// on mount and out on unmount to mimic Discord's card-open animation.
export function ProfileEffectOverlay({ payload }: { payload: ShopImagePayload }) {
  const { asset, url, style } = payload;
  const candidates = useMemo(() => effectSources({ asset, url }), [asset, url]);
  const [candidateIdx, setCandidateIdx] = useState(0);
  const currentCandidate = candidates[candidateIdx];
  const fallback = FALLBACK_EFFECTS[style ?? ""];
  return (
    <motion.div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-20"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.6, ease: "easeOut" }}
    >
      {currentCandidate ? (
        <img
          key={currentCandidate.anim}
          src={currentCandidate.anim}
          alt=""
          draggable={false}
          onError={() => setCandidateIdx((i) => i + 1)}
          // Anchor to the top, not the center. These are 450x880 portrait
          // assets authored with the subject up top and empty space below;
          // centering crops to roughly the middle third, which cuts the
          // animated part off entirely on the ones whose content sits high
          // (duck, leaves) and makes them look frozen.
          className="h-full w-full object-cover object-top"
        />
      ) : fallback ? (
        <div
          className="h-full w-full"
          style={{ backgroundImage: fallback, opacity: 0.35 }}
        />
      ) : null}
    </motion.div>
  );
}

const FALLBACK_EFFECTS: Record<string, string> = {
  aurora: "linear-gradient(120deg, #ff79c6, #8be9fd, #50fa7b)",
  grid: "repeating-linear-gradient(90deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 14px), repeating-linear-gradient(0deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 14px)",
  confetti: "radial-gradient(circle at 20% 30%, #ff79c6 2px, transparent 3px), radial-gradient(circle at 70% 60%, #8be9fd 2px, transparent 3px), radial-gradient(circle at 40% 80%, #50fa7b 2px, transparent 3px)",
  sparkles: "radial-gradient(circle at 30% 40%, rgba(255,255,255,0.5) 1px, transparent 2px), radial-gradient(circle at 80% 20%, rgba(255,255,255,0.5) 1px, transparent 2px), radial-gradient(circle at 55% 75%, rgba(255,255,255,0.5) 1px, transparent 2px)",
};

export function PopoverDisplayName({
  username,
  display,
  style: draft,
}: {
  username: string;
  display: string;
  /** Drawn instead of the saved name style, to preview one before it is
   * saved. The saved one lives in the equipped store, which every open chat
   * row reads too, so a draft cannot be put there. */
  style?: React.CSSProperties;
}) {
  const saved = useUsernameStyle(username);
  const style = draft ?? saved;
  return (
    <span
      className="text-xl font-semibold"
      style={style ?? { color: "var(--bright-text)" }}
    >
      {display}
    </span>
  );
}
