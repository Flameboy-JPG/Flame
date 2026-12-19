import { useEffect, useRef, useState } from "react";
import type { Track } from "../../lib/music";


import "@uimaxbai/am-lyrics/am-lyrics.js";


declare module "react/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "am-lyrics": React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement>,
        HTMLElement
      > &
        Record<string, unknown>;
    }
  }
}

type AmLyricsElement = HTMLElement & { currentTime: number; duration: number };

/** Playback position kept outside React state, so a tick reaches the element
 * without re-rendering this panel or the player that hosts it. */
export interface ProgressSource {
  get: () => number;
  subscribe: (fn: () => void) => () => void;
}

// For the shell's lyrics popover, which is a fraction of the full player's
// size. A vertical mask softens scrolled lines at the top and bottom edges so
// they never hard-clip, and a track with no lyrics is one muted line in the
// middle without the library's source/credit footer.
const POPOVER_CSS = `
        .lyrics-container {
          padding-top: 1.5rem !important;
          padding-bottom: 2rem !important;
          padding-inline: 1.125rem !important;
          -webkit-mask-image: linear-gradient(to bottom, transparent, black 20px, black calc(100% - 28px), transparent);
          mask-image: linear-gradient(to bottom, transparent, black 20px, black calc(100% - 28px), transparent);
        }
        .lyrics-line {
          line-height: 1.25 !important;
        }
        .lyrics-container:has(.no-lyrics) {
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 0 !important;
          -webkit-mask-image: none;
          mask-image: none;
        }
        .lyrics-container:has(.no-lyrics) .lyrics-footer { display: none !important; }
        .no-lyrics {
          color: var(--text-muted) !important;
          font-size: 0.75rem !important;
          padding: 0 1rem !important;
        }
      `;

interface LyricsPanelProps {
  track: Track;
  progressSource: ProgressSource;
  duration: number; 
  accentColor?: string;
  className?: string;
  onSeek?: (seconds: number) => void;
  /** Drawn in the shell's lyrics popover (src/v2/MediaPill.tsx): adds
   * POPOVER_CSS and starts at a smaller default font scale suited to the
   * narrower popover width. The Music page does not pass it. */
  popover?: boolean;
  /** Controlled font scale (rem) when the host renders its own A-/A+ controls. */
  fontScale?: number;
  /** Hide the floating A-/A+ buttons (used when the host puts them in a header bar). */
  hideControls?: boolean;
}

export default function LyricsPanel({
  track,
  progressSource,
  duration,
  className = "",
  onSeek,
  popover = false,
  fontScale: controlledScale,
  hideControls = false,
}: LyricsPanelProps) {
  const elRef = useRef<AmLyricsElement>(null);
  const [internalScale, setInternalScale] = useState(popover ? 0.78 : 1);
  const fontScale = controlledScale ?? internalScale;

  // Written when the position changes (a few times a second) instead of every
  // animation frame. The element ignores a repeated value, so 59 of every 60
  // frame writes did nothing, but the loop still woke the main thread at 60 Hz
  // for as long as the panel was open, even with the Music tab hidden.
  useEffect(() => {
    const push = () => {
      if (elRef.current) elRef.current.currentTime = progressSource.get() * 1000;
    };
    push();
    return progressSource.subscribe(push);
  }, [progressSource]);

  
  useEffect(() => {
    if (elRef.current && duration > 0) {
      elRef.current.duration = duration * 1000;
    }
  }, [duration]);

  
  useEffect(() => {
    const el = elRef.current;
    if (!el || !onSeek) return;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ timestamp?: number }>).detail;
      if (typeof detail?.timestamp === "number") onSeek(detail.timestamp / 1000);
    };
    el.addEventListener("line-click", handler);
    return () => el.removeEventListener("line-click", handler);
  }, [onSeek]);

  
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;

    const injectStyles = () => {
      const root = el.shadowRoot;
      if (!root) return false;

      let style = root.getElementById("cherri-lyrics-tweaks");
      if (!style) {
        style = document.createElement("style");
        style.id = "cherri-lyrics-tweaks";
        root.appendChild(style);
      }

      style.textContent = `
        .lyrics-container {
          scrollbar-width: none !important;
          font-size: ${fontScale}rem !important;
        }
        .lyrics-container::-webkit-scrollbar { display: none !important; }
        .lyrics-line {
          transition:
            opacity 0.42s ease,
            transform 0.55s cubic-bezier(0.22, 1, 0.36, 1),
            filter 0.48s cubic-bezier(0.22, 1, 0.36, 1) !important;
        }
        .lyrics-line:not(.active):not(.pre-active) { opacity: 0.4; }
        .lyrics-line.active .lyrics-line-container {
          transform: scale(1.015);
        }
      ${popover ? POPOVER_CSS : ""}`;
      return true;
    };

    if (injectStyles()) return;

    
    let attempts = 0;
    const tryInject = () => {
      if (injectStyles() || ++attempts > 30) return;
      requestAnimationFrame(tryInject);
    };
    requestAnimationFrame(tryInject);
  }, [fontScale, popover]);

  const durationMs = duration > 0 ? Math.round(duration * 1000) : undefined;
  const query = `${track.title} ${track.artist}`.trim();

  return (
    <div className={`relative flex flex-col h-full overflow-hidden ${className}`}>
      {}
      {!hideControls && (
        <div
          className={
            popover
              ? "absolute top-2 right-10 z-10 flex items-center gap-1"
              : "absolute top-2 right-2 z-10 flex items-center gap-1"
          }
        >
          <button
            aria-label="Smaller text"
            onClick={() => setInternalScale((s) => Math.max(0.65, Number((s - 0.1).toFixed(2))))}
            className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 text-white/70 text-xs flex items-center justify-center transition-colors"
            title="Smaller text"
          >
            A−
          </button>
          <button
            aria-label="Larger text"
            onClick={() => setInternalScale((s) => Math.min(1.5, Number((s + 0.1).toFixed(2))))}
            className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 text-white/70 text-xs flex items-center justify-center transition-colors"
            title="Larger text"
          >
            A+
          </button>
        </div>
      )}

      {}
      <am-lyrics
        ref={elRef as React.Ref<HTMLElement>}
        song-title={track.title}
        song-artist={track.artist}
        {...(track.album ? { "song-album": track.album } : {})}
        {...(durationMs ? { "song-duration": String(durationMs) } : {})}
        {...(track.isrc ? { isrc: track.isrc } : {})}
        query={query}
        highlight-color="#ffffff"
        autoscroll=""
        interpolate=""
        style={{ width: "100%", height: "100%", display: "block", minHeight: 0 }}
      />
    </div>
  );
}
