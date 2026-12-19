import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowLeft, Check, ListPlus, Play, RefreshCw, Shuffle } from "lucide-react";
import type { Track } from "../../lib/music";
import type { TasteMix } from "../../lib/taste";
import { BTN_ICON, BTN_PRIMARY, BTN_SECONDARY, ERROR_BANNER, btnCta } from "../../lib/ui";
import { MixCover } from "./MadeForYou";
import { loadMixTracks, peekMixTracks } from "./mixTracks";

// A mix (Made for you, or one made for an artist) opened like a playlist. Its songs are the visit's kept
// list (mixTracks.ts), so what the page shows is what Play and the card play.
export default function MixPage({
  mix,
  onBack,
  onPlay,
  onPlayShuffled,
  onSave,
  renderRows,
}: {
  mix: TasteMix;
  onBack: () => void;
  onPlay: (track: Track, list: Track[]) => void;
  onPlayShuffled: (list: Track[]) => void;
  /** Saves the list as a private playlist named after the mix. */
  onSave: (name: string, tracks: Track[]) => void;
  /** The rows, drawn by the Music page with its own memo'd TrackRow so the
   * menu, likes and the now-playing mark match every other list. */
  renderRows: (tracks: Track[]) => ReactNode;
}) {
  const [tracks, setTracks] = useState(() => peekMixTracks(mix));
  const [loading, setLoading] = useState(() => !peekMixTracks(mix));
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  // 0 is the list the visit already has (fetched here if there is none);
  // each Refresh or Retry bumps it for a new draw.
  const [draw, setDraw] = useState(0);

  useEffect(() => {
    if (draw === 0 && peekMixTracks(mix)) return;
    loadMixTracks(mix, draw > 0)
      .then(
        (list) => {
          if (list.length === 0) {
            setFailed(true);
            return;
          }
          setTracks(list);
          setSaved(false);
        },
        () => setFailed(true),
      )
      .finally(() => setLoading(false));
  }, [mix, draw]);

  const redraw = () => {
    setLoading(true);
    setFailed(false);
    setDraw((d) => d + 1);
  };

  const list = tracks && tracks.length > 0 ? tracks : null;
  const totalMin = Math.floor((list ?? []).reduce((s, t) => s + (t.duration || 0), 0) / 60);
  const length = totalMin < 60 ? `${totalMin} min` : `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ duration: 0.18 }}
    >
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-2 text-sm text-(--text-muted) hover:text-(--bright-text) mb-5 transition-colors"
      >
        <ArrowLeft size={16} /> Back
      </button>

      <div className="flex flex-col sm:flex-row gap-6 mb-8 items-center sm:items-end">
        <div className="w-44 h-44 sm:w-52 sm:h-52 shrink-0">
          <MixCover covers={mix.covers} />
        </div>
        <div className="flex-1 min-w-0 w-full">
          <p className="text-xs font-medium text-(--text-muted) mb-1">
            {mix.kind === "artist" ? "Artist mix" : "Made for you"}
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold text-(--bright-text) tracking-tight wrap-break-word mb-2">
            {mix.title}
          </h1>
          <p className="text-sm text-(--text-muted)">{mix.subtitle}</p>
          <p className="text-xs text-(--text-muted) mt-1 mb-5">
            {list
              ? `${list.length} ${list.length === 1 ? "song" : "songs"}${totalMin > 0 ? ` · ${length}` : ""}`
              : loading
                ? "Picking songs…"
                : "No songs"}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => list && onPlay(list[0], list)}
              disabled={!list}
              className={`${btnCta(BTN_PRIMARY)} flex items-center gap-2`}
            >
              <Play size={16} fill="currentColor" strokeWidth={0} /> Play
            </button>
            <button
              type="button"
              onClick={() => list && onPlayShuffled(list)}
              disabled={!list}
              className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
            >
              <Shuffle size={16} /> Shuffle
            </button>
            <button
              type="button"
              onClick={() => {
                if (!list) return;
                onSave(mix.title, list);
                setSaved(true);
              }}
              disabled={!list || saved}
              className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
            >
              {saved ? <Check size={16} /> : <ListPlus size={16} />}
              {saved ? "Saved" : "Save as playlist"}
            </button>
            {/* On Repeat and Throwback are the listener's own songs; only a
                radio mix has another list to draw. */}
            {!mix.tracks && (
              <button
                type="button"
                aria-label="Refresh mix"
                title="Refresh mix"
                onClick={redraw}
                disabled={loading}
                className={`${BTN_ICON} disabled:opacity-50 disabled:pointer-events-none`}
              >
                <RefreshCw size={16} className={loading ? "animate-spin" : undefined} />
              </button>
            )}
          </div>
        </div>
      </div>

      {list ? (
        <>
          {failed && <p className={`${ERROR_BANNER} mb-3`}>Couldn't get new songs for this mix.</p>}
          <div className="flex flex-col">{renderRows(list)}</div>
        </>
      ) : loading ? (
        <div className="flex flex-col gap-1 animate-pulse">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-14 rounded-xl bg-(--bg-2)" />
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-(--border-4) p-10 text-center">
          <p className="text-sm text-(--text-muted) mb-4">Couldn't load this mix.</p>
          <button type="button" onClick={redraw} className={BTN_SECONDARY}>
            Retry
          </button>
        </div>
      )}
    </motion.div>
  );
}
