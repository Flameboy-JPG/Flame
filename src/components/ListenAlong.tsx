import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Play } from "lucide-react";
import type { ActivityTrack } from "../lib/activity";
import { isCherriHostAvailable } from "../lib/music";
import { cardSurface, useCardHasGradient } from "../lib/cardSurface";

/** Handoff slot for the standalone case. Same-origin sessionStorage, read and
 * cleared by the Music page on mount. */
export const LISTEN_ALONG_KEY = "cherri_listen_along";

// Deliberately hands the track to the real player rather than owning an
// <audio> of its own. Tidal streams are DASH behind shaka plus a
// source-fallback chain, so a second playback path here would be a worse
// player that breaks in different ways.
export default function ListenAlong({
  track,
  className = "",
}: {
  track: ActivityTrack;
  className?: string;
}) {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  // Goes translucent inside a gradient profile card, opaque everywhere else.
  const grad = useCardHasGradient();

  const listen = useCallback(
    (e: React.MouseEvent) => {
      // Cards are clickable, and this sits inside one.
      e.stopPropagation();
      e.preventDefault();
      setStarting(true);
      const payload = {
        id: track.id,
        title: track.title,
        artist: track.artist,
        artwork: track.artwork ?? "",
        duration: track.duration ?? 0,
        isrc: track.isrc,
        source: track.source,
        isDash: track.isDash,
      };

      if (isCherriHostAvailable()) {
        try {
          window.parent.postMessage(
            { type: "cherri:music:play", track: payload, queue: [payload] },
            "*",
          );
          return;
        } catch {
          // fall through to the standalone path
        }
      }

      try {
        sessionStorage.setItem(LISTEN_ALONG_KEY, JSON.stringify(payload));
      } catch {
        /* private mode: the Music page just opens without autoplay */
      }
      navigate("/music");
    },
    [track, navigate],
  );

  return (
    <button
      type="button"
      onClick={listen}
      title={`Listen to ${track.title} by ${track.artist}`}
      className={`flex min-w-0 max-w-full items-center gap-2 rounded-lg py-1 pl-1 pr-2 text-left transition-colors ${cardSurface(
        grad,
        "bg-(--bg-2) border border-(--border-4)",
      )} ${grad ? "hover:bg-black/40" : "hover:bg-(--bg-3)"} ${className}`}
    >
      <span className="relative h-7 w-7 shrink-0 overflow-hidden rounded-md bg-(--bg-3)">
        {track.artwork && (
          <img
            src={track.artwork}
            alt=""
            className="h-full w-full object-cover"
            draggable={false}
          />
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-white">
          <Play size={11} fill="currentColor" />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-medium text-(--bright-text)">
          {track.title}
        </span>
        <span className="block truncate text-[10px] text-(--text-muted)">
          {starting ? "Starting…" : track.artist}
        </span>
      </span>
    </button>
  );
}
