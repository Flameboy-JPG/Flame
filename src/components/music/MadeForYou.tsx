import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, CircleStop, Loader2, MicVocal, Play, Sparkles } from "lucide-react";
import { artworkUrl, type MusicDjState, type Track } from "../../lib/music";
import type { TasteMix } from "../../lib/taste";
import { BTN_PRIMARY, BTN_SECONDARY, btnDense } from "../../lib/ui";
import { loadMixTracks } from "./mixTracks";
import { useTaste } from "./useTaste";

export function MixCover({ covers }: { covers: string[] }) {
  if (covers.length >= 4) {
    return (
      <div className="w-full aspect-square rounded-xl overflow-hidden grid grid-cols-2 gap-px bg-(--border-4) border border-(--border-4)">
        {covers.slice(0, 4).map((c, i) => (
          <img key={i} src={artworkUrl(c)} alt="" loading="lazy" className="w-full h-full object-cover" />
        ))}
      </div>
    );
  }
  return (
    <div className="w-full aspect-square rounded-xl overflow-hidden bg-(--bg-2) border border-(--border-4) flex items-center justify-center text-(--text-muted)">
      {covers[0] ? (
        <img src={artworkUrl(covers[0])} alt="" loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <Sparkles size={28} strokeWidth={1.5} />
      )}
    </div>
  );
}

// Browse's first row for a signed-in listener: the DJ, then one card per mix
// the server built from what they play. Every prop is stable, so the page's
// own renders pass it by.
export default memo(function MadeForYou({
  dj,
  onStartDj,
  onStopDj,
  onPlay,
  onOpen,
  onToast,
}: {
  /** null hides the DJ card: there is no shell player to run it, or a
   * listening party is on. */
  dj: MusicDjState | null;
  onStartDj: () => void;
  onStopDj: () => void;
  onPlay: (track: Track, list: Track[]) => void;
  /** Opens the mix's page; the card's play button plays it from here. */
  onOpen: (mix: TasteMix) => void;
  onToast: (msg: string) => void;
}) {
  const mixes = useTaste()?.mixes ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const updateArrows = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateArrows();
  }, [mixes.length, dj, updateArrows]);

  const scroll = (dir: 1 | -1) =>
    scrollRef.current?.scrollBy({ left: dir * scrollRef.current.clientWidth * 0.85, behavior: "smooth" });

  if (!dj && mixes.length === 0) return null;

  const arrow =
    "w-6 h-6 rounded-xl bg-(--bg-1) border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center transition-colors";

  // A mix's songs are fetched when it is picked, not with the row: most are a
  // radio of its seeds, one request each. Through the visit's kept list, so
  // a mix already opened plays the songs its page showed.
  const play = async (mix: TasteMix) => {
    if (busy) return;
    setBusy(mix.key);
    try {
      const tracks = await loadMixTracks(mix);
      if (tracks[0]) onPlay(tracks[0], tracks);
      else onToast("Couldn't load that mix");
    } catch {
      onToast("Couldn't load that mix");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
          <span className="text-(--text-muted)">
            <Sparkles size={13} />
          </span>
          Made for you
        </h2>
        {(canLeft || canRight) && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => scroll(-1)}
              disabled={!canLeft}
              aria-label="Scroll left"
              title="Scroll left"
              className={arrow}
            >
              <ChevronLeft size={12} />
            </button>
            <button
              type="button"
              onClick={() => scroll(1)}
              disabled={!canRight}
              aria-label="Scroll right"
              title="Scroll right"
              className={arrow}
            >
              <ChevronRight size={12} />
            </button>
          </div>
        )}
      </div>
      <div
        ref={scrollRef}
        onScroll={updateArrows}
        className="flex gap-3 pt-1 overflow-x-auto pb-2 scroll-smooth scrollbar-none"
      >
        {dj && (
          <button
            type="button"
            onClick={dj.on ? onStopDj : onStartDj}
            className="group shrink-0 w-40 sm:w-44 text-left"
          >
            <div
              className={`aspect-square rounded-xl border bg-(--bg-2) flex flex-col items-center justify-center gap-3 transition-colors ${dj.on ? "border-(--accent)/50" : "border-(--border-4) group-hover:border-(--border-2)"}`}
            >
              <div className="w-14 h-14 rounded-full bg-(--accent)/15 text-(--accent) flex items-center justify-center">
                {dj.loading ? <Loader2 size={24} className="animate-spin" /> : <MicVocal size={24} />}
              </div>
              <span className={`${btnDense(dj.on ? BTN_SECONDARY : BTN_PRIMARY)} inline-flex items-center gap-1.5`}>
                {dj.on ? <CircleStop size={14} /> : <Play size={14} fill="currentColor" strokeWidth={0} />}
                {dj.on ? "Stop DJ" : "Start DJ"}
              </span>
            </div>
            <div className="mt-2.5 px-0.5">
              <p className="text-sm font-medium text-(--bright-text) truncate">DJ</p>
              <p className="text-xs text-(--text-muted) mt-0.5 line-clamp-2">
                {dj.on
                  ? (dj.line ?? (dj.loading ? "Picking your first songs…" : "On air"))
                  : "Sets picked from your taste, with a word between them"}
              </p>
            </div>
          </button>
        )}
        {mixes.map((mix) => (
          <div key={mix.key} className="group relative shrink-0 w-40 sm:w-44">
            <button type="button" onClick={() => onOpen(mix)} className="block w-full text-left">
              <div className="relative">
                <MixCover covers={mix.covers} />
                <div className="absolute inset-0 rounded-xl bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity" />
              </div>
              <div className="mt-2.5 px-0.5">
                <p className="text-sm font-medium text-(--bright-text) truncate">{mix.title}</p>
                <p className="text-xs text-(--text-muted) truncate mt-0.5">{mix.subtitle}</p>
              </div>
            </button>
            {/* Beside the card's button, not in it: a button cannot hold another. */}
            <div className="pointer-events-none absolute inset-x-0 top-0 aspect-square flex items-center justify-center">
              <button
                type="button"
                aria-label={`Play ${mix.title}`}
                title={`Play ${mix.title}`}
                aria-busy={busy === mix.key}
                onClick={() => void play(mix)}
                className={`pointer-events-auto w-11 h-11 rounded-full bg-(--accent) flex items-center justify-center shadow-lg transition-opacity ${busy === mix.key ? "opacity-100" : "opacity-0 group-hover:opacity-100 touch:opacity-100 focus-visible:opacity-100"}`}
              >
                {busy === mix.key ? (
                  <Loader2 size={16} className="animate-spin text-black" />
                ) : (
                  <Play size={16} fill="currentColor" strokeWidth={0} className="text-black ml-0.5" />
                )}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});
