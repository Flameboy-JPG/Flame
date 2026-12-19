import { useEffect, useState, useCallback } from "react";
import { motion } from "motion/react";
import { ArrowLeft, Play, Shuffle, Clock, Disc3, ListEnd, MoreHorizontal } from "lucide-react";
import { artworkUrl, type Track, type ClientAlbum } from "../../lib/music";
import { fmtTime } from "../../lib/duration";
import { copyText } from "../../lib/clipboard";
import { BTN_PRIMARY, BTN_SECONDARY, btnCta } from "../../lib/ui";
import TrackContextMenu from "./TrackContextMenu";
import TrackLink from "./TrackLink";
import NowPlayingBars from "./NowPlayingBars";

interface AlbumData {
  album: ClientAlbum;
  tracks: Track[];
}

interface Props {
  albumId: number;
  current: Track | null;
  playing: boolean;
  onBack: () => void;
  onPlay: (track: Track, queue: Track[]) => void;
  onPlayShuffled?: (tracks: Track[]) => void;
  onAddToQueue: (track: Track) => void;
  onAddAllToQueue?: (tracks: Track[]) => void;
  onPlayNext: (track: Track) => void;
  onToggleFav?: (track: Track) => void;
  isFav?: (id: number) => boolean;
  onNavigateArtist: (id: number) => void;
  onNavigateAlbum?: (id: number) => void;
}

export default function AlbumPage({
  albumId,
  current,
  playing,
  onBack,
  onPlay,
  onPlayShuffled,
  onAddToQueue,
  onAddAllToQueue,
  onPlayNext,
  onToggleFav,
  isFav,
  onNavigateArtist,
  onNavigateAlbum,
}: Props) {
  const [data, setData] = useState<AlbumData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [similar, setSimilar] = useState<import("../../lib/music").ClientAlbum[]>([]);
  const [menu, setMenu] = useState<{ track: Track; x: number; y: number } | null>(null);
  const openMenu = useCallback((track: Track, x: number, y: number) => setMenu({ track, x, y }), []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setData(null);
    fetch(`/api/music/album/${albumId}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d: AlbumData) => {
        setData(d);
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message);
        setLoading(false);
      });

    fetch(`/api/music/album/${albumId}/similar`)
      .then((r) => r.json())
      .then((d) => setSimilar(d.albums || []))
      .catch(() => {});
  }, [albumId]);

  if (loading) {
    return (
      <div className="flex flex-col gap-4 animate-pulse">
        <div className="flex items-center gap-3 mb-2">
          <button aria-label="Back" title="Back" onClick={onBack} className="p-2 rounded-lg hover:bg-(--bg-2) text-(--text-muted) transition-colors">
            <ArrowLeft size={16} />
          </button>
        </div>
        <div className="flex gap-6 mb-6">
          <div className="w-44 h-44 max-w-full rounded-xl bg-(--bg-2) shrink-0" />
          <div className="flex flex-col gap-3 justify-end min-w-0">
            <div className="h-7 w-48 max-w-full bg-(--bg-2) rounded-lg" />
            <div className="h-4 w-32 bg-(--bg-2) rounded" />
            <div className="h-3 w-24 bg-(--bg-2) rounded" />
          </div>
        </div>
        {[...Array(8)].map((_, i) => (
          <div key={i} className="h-11 bg-(--bg-2) rounded-xl" />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-(--text-muted)">
        <Disc3 size={40} className="opacity-30" />
        <p className="text-sm">Failed to load album</p>
        <button onClick={onBack} className="text-xs underline opacity-60">
          Go back
        </button>
      </div>
    );
  }

  const { album, tracks } = data;
  const totalDuration = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const year = album.releaseDate ? new Date(album.releaseDate).getFullYear() : null;

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ duration: 0.18 }}
    >
      {}
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-(--text-muted) hover:text-(--bright-text) text-sm mb-5 transition-colors group"
      >
        <ArrowLeft size={15} className="group-hover:-translate-x-0.5 transition-transform" />
        Back
      </button>

      {}
      <div className="flex flex-col sm:flex-row gap-6 mb-7 sm:items-end">
        {album.cover ? (
          <img
            src={artworkUrl(album.cover)}
            alt={album.title}
            className="w-44 h-44 rounded-xl object-cover shrink-0 shadow-xl"
          />
        ) : (
          <div className="w-44 h-44 rounded-xl bg-(--bg-2) flex items-center justify-center shrink-0 shadow-xl">
            <Disc3 size={48} className="text-(--text-muted) opacity-40" />
          </div>
        )}
        <div className="min-w-0 pb-1">
          {album.type && (
            <p className="text-xs font-medium text-(--text-muted) mb-1">
              {album.type === "SINGLE" ? "Single" : album.type === "EP" ? "EP" : "Album"}
            </p>
          )}
          <h1 className="text-3xl sm:text-4xl font-bold text-(--bright-text) tracking-tight leading-tight mb-2 break-words">
            {album.title}
          </h1>
          <button
            onClick={() => album.artist.id && onNavigateArtist(album.artist.id)}
            className="text-sm font-medium text-(--text-muted) hover:text-(--bright-text) hover:underline transition-colors mb-1"
          >
            {album.artist.name}
          </button>
          <p className="text-xs text-(--text-muted) mt-1">
            {[
              year,
              album.numberOfTracks != null
                ? `${album.numberOfTracks} track${album.numberOfTracks !== 1 ? "s" : ""}`
                : tracks.length > 0
                  ? `${tracks.length} tracks`
                  : null,
              totalDuration > 0 ? fmtTime(totalDuration) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>

          <div className="flex flex-wrap items-center gap-2 mt-4">
            <button
              onClick={() => tracks.length > 0 && onPlay(tracks[0], tracks)}
              className={`${btnCta(BTN_PRIMARY)} flex items-center gap-2`}
            >
              <Play size={14} fill="currentColor" strokeWidth={0} /> Play
            </button>
            {onPlayShuffled && (
              <button
                onClick={() => tracks.length > 0 && onPlayShuffled(tracks)}
                className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
              >
                <Shuffle size={14} /> Shuffle
              </button>
            )}
            {onAddAllToQueue && (
              <button
                onClick={() => tracks.length > 0 && onAddAllToQueue(tracks)}
                className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
              >
                <ListEnd size={14} /> Add to queue
              </button>
            )}
          </div>
        </div>
      </div>

      {}
      <div className="flex flex-col">
        {}
        <div className="grid grid-cols-[2rem_1fr_auto] gap-3 px-3 pb-2 border-b border-(--border-4) text-xs text-(--text-muted) mb-1">
          <span className="text-center">#</span>
          <span>Title</span>
          <Clock size={12} className="mr-7" />
        </div>

        {tracks.map((t, i) => {
          const isActive = current?.id === t.id;
          return (
            <div key={`${t.id}-${i}`} className="relative group">
              <div
                role="button"
                tabIndex={0}
                onClick={() => onPlay(t, tracks)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPlay(t, tracks);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenu(t, e.clientX, e.clientY);
                }}
                className={`grid grid-cols-[2rem_1fr_auto] gap-3 items-center px-3 py-2 rounded-xl text-left cursor-pointer hover:bg-(--bg-2) group-hover:bg-(--bg-2) transition-colors w-full ${
                  isActive ? "bg-(--bg-2)" : ""
                }`}
              >
                <span className="text-center text-xs text-(--text-muted) tabular-nums group-hover:hidden">
                  {isActive ? <NowPlayingBars playing={playing} /> : i + 1}
                </span>
                <span className={`hidden group-hover:flex items-center justify-center ${isActive ? "hidden" : ""}`}>
                  <Play size={11} fill="currentColor" className="text-(--accent)" />
                </span>

                <div className="min-w-0">
                  <p
                    className={`text-sm truncate font-medium ${
                      isActive ? "text-(--accent)" : "text-(--bright-text)"
                    }`}
                  >
                    {t.title}
                    {t.explicit && (
                      <span className="ml-1.5 text-[10px] bg-(--bg-3) text-(--text-muted) px-1 py-px rounded">E</span>
                    )}
                  </p>
                  <div className="text-xs text-(--text-muted) truncate mt-0.5">
                    <TrackLink track={t} kind="artist" onNavigate={onNavigateArtist} />
                  </div>
                </div>

                <span className="text-xs text-(--text-muted) tabular-nums mr-7">
                  {fmtTime(t.duration)}
                </span>
              </div>
              <button
                aria-label="More"
                title="More"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  openMenu(t, r.left, r.bottom);
                }}
                className="absolute right-1 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors opacity-0 group-hover:opacity-100 touch:opacity-100 focus-visible:opacity-100"
              >
                <MoreHorizontal size={16} />
              </button>
            </div>
          );
        })}
      </div>

      {}
      {similar.length > 0 && onNavigateAlbum && (
        <div className="mt-8">
          <h2 className="text-base font-bold text-(--bright-text) mb-3">You might also like</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
            {similar.slice(0, 6).map((a) => (
              <button
                key={a.id}
                onClick={() => onNavigateAlbum!(a.id)}
                className="flex flex-col gap-2 text-left group w-full"
              >
                <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-(--bg-2)">
                  {a.cover ? (
                    <img src={artworkUrl(a.cover)} decoding="async" loading="lazy" alt={a.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <Disc3 size={28} className="text-(--text-muted) opacity-30" />
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-(--bright-text) truncate leading-tight">{a.title}</p>
                  <p className="text-xs text-(--text-muted) truncate mt-0.5">{a.artist.name}</p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {menu && (
        <TrackContextMenu
          track={menu.track}
          x={menu.x}
          y={menu.y}
          isFav={isFav ? isFav(menu.track.id) : false}
          onClose={() => setMenu(null)}
          onPlay={() => onPlay(menu.track, tracks)}
          onPlayNext={() => onPlayNext(menu.track)}
          onAddToQueue={() => onAddToQueue(menu.track)}
          onToggleFav={onToggleFav ? () => onToggleFav(menu.track) : undefined}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
          onShare={() => {
            void copyText(`https://listen.tidal.com/track/${menu.track.id}`);
          }}
        />
      )}
    </motion.div>
  );
}
