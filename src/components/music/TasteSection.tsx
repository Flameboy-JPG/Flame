import { memo } from "react";
import { Sparkles } from "lucide-react";
import type { Track } from "../../lib/music";
import { clearTaste, type TasteFeedback } from "../../lib/taste";
import { confirmDialog } from "../../lib/dialog";
import { BTN_DANGER, BTN_SECONDARY, btnDense } from "../../lib/ui";
import { useTaste } from "./useTaste";

const HEAD = "text-[10px] font-semibold uppercase text-(--text-muted) mb-2";
const ROW = "flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-(--bg-1) transition-colors";
const HINT = "px-2 text-xs text-(--text-muted)";

// Library's "Your taste": what recommendations lean on, and the way to take
// back a "Not interested" or start over.
export default memo(function TasteSection({
  onFeedback,
  onToast,
  onNavigateArtist,
}: {
  onFeedback: (
    target: { track?: Track; artist?: { name: string; artistId?: number } },
    value: TasteFeedback,
  ) => void;
  onToast: (msg: string) => void;
  onNavigateArtist?: (id: number) => void;
}) {
  // sendFeedback() updates the cached copy before the server answers, so an
  // unhidden row goes at once.
  const taste = useTaste();
  const artists = taste?.artists.filter((a) => a.affinity > 0).slice(0, 10) ?? [];
  const hiddenArtists = taste?.hidden.artists ?? [];
  const hiddenTracks = taste?.hidden.tracks ?? [];

  const clear = async () => {
    const ok = await confirmDialog({
      title: "Clear listening history?",
      message:
        "Made for you, autoplay and the DJ forget what you've played and hidden. Your liked songs and playlists stay.",
      confirmText: "Clear",
      danger: true,
    });
    if (!ok) return;
    onToast((await clearTaste()) ? "Listening history cleared" : "Couldn't clear your history");
  };

  return (
    <section className="mb-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="text-lg font-bold text-(--bright-text) flex items-center gap-2">
          <Sparkles size={16} className="text-(--accent)" />
          Your taste
        </h2>
        <button type="button" onClick={() => void clear()} className={btnDense(BTN_DANGER)}>
          Clear listening history
        </button>
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        <div className="min-w-0">
          <p className={HEAD}>Top artists</p>
          {artists.length === 0 ? (
            <p className={HINT}>Play a few songs and the artists you come back to show up here.</p>
          ) : (
            artists.map((a) => (
              <div key={a.key} className={ROW}>
                {onNavigateArtist && a.artistId ? (
                  <button
                    type="button"
                    onClick={() => onNavigateArtist(a.artistId!)}
                    className="flex-1 min-w-0 truncate text-left text-xs font-medium text-(--bright-text) hover:text-(--accent) hover:underline transition-colors"
                  >
                    {a.name}
                  </button>
                ) : (
                  <span className="flex-1 min-w-0 truncate text-xs font-medium text-(--bright-text)">{a.name}</span>
                )}
                <span className="shrink-0 text-[11px] tabular-nums text-(--text-muted)">
                  {a.plays === 1 ? "1 play" : `${a.plays} plays`}
                </span>
              </div>
            ))
          )}
        </div>
        <div className="min-w-0">
          <p className={HEAD}>Hidden artists</p>
          {hiddenArtists.length === 0 ? (
            <p className={HINT}>None. "Don't play" on a song's menu hides its artist.</p>
          ) : (
            hiddenArtists.map((a) => (
              <div key={a.key} className={ROW}>
                <span className="flex-1 min-w-0 truncate text-xs font-medium text-(--bright-text)">{a.name}</span>
                <button
                  type="button"
                  onClick={() => onFeedback({ artist: { name: a.name } }, 0)}
                  className={`${btnDense(BTN_SECONDARY)} shrink-0`}
                >
                  Unhide
                </button>
              </div>
            ))
          )}
        </div>
        <div className="min-w-0">
          <p className={HEAD}>Hidden songs</p>
          {hiddenTracks.length === 0 ? (
            <p className={HINT}>None. "Not interested" on a song's menu hides it.</p>
          ) : (
            hiddenTracks.map(({ key, track }) => (
              <div key={key} className={ROW}>
                <div className="flex-1 min-w-0">
                  <p className="truncate text-xs font-medium text-(--bright-text)">{track.title}</p>
                  <p className="truncate text-[11px] text-(--text-muted)">{track.artist}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onFeedback({ track }, 0)}
                  className={`${btnDense(BTN_SECONDARY)} shrink-0`}
                >
                  Unhide
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
});
