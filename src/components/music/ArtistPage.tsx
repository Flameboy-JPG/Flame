import { Fragment, useEffect, useState, useCallback, type ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowLeft, Play, Shuffle, Disc3, User, MoreHorizontal, Radio, ListMusic } from "lucide-react";
import { artworkUrl, type Track, type ClientAlbum, type ClientArtist } from "../../lib/music";
import { fmtTime } from "../../lib/duration";
import { copyText } from "../../lib/clipboard";
import type { TasteMix } from "../../lib/taste";
import { BTN_PRIMARY, BTN_SECONDARY, btnCta } from "../../lib/ui";
import TrackContextMenu from "./TrackContextMenu";
import TrackLink from "./TrackLink";
import { artistMix } from "./mixTracks";
import NowPlayingBars from "./NowPlayingBars";

/** Renders Tidal's TiVo bio text safely, turning [wimpLink artistId/albumId]
 * tags into in-app navigation links and <br/> into paragraph breaks. */
function renderBio(
  raw: string,
  onNavigateArtist?: (id: number) => void,
  onNavigateAlbum?: (id: number) => void,
): ReactNode {
  const cleaned = raw.replace(/<br\s*\/?>/gi, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const re = /\[wimpLink\s+(artistId|albumId)="(\d+)"\](.*?)\[\/wimpLink\]/gi;
  const parts: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = re.exec(cleaned)) !== null) {
    if (match.index > last) parts.push(cleaned.slice(last, match.index));
    const kind = match[1];
    const id = Number(match[2]);
    const label = match[3];
    const handler = kind === "artistId" ? onNavigateArtist : onNavigateAlbum;
    if (handler && Number.isFinite(id) && id > 0) {
      parts.push(
        <button
          key={`link-${key++}`}
          type="button"
          onClick={() => handler(id)}
          className="text-(--bright-text) hover:text-(--accent) hover:underline transition-colors"
        >
          {label}
        </button>,
      );
    } else {
      parts.push(<Fragment key={`txt-${key++}`}>{label}</Fragment>);
    }
    last = re.lastIndex;
  }
  if (last < cleaned.length) parts.push(cleaned.slice(last));
  return parts;
}

function ArtistChip({ artist, onClick }: { artist: ClientArtist; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex flex-col items-center gap-2 group w-28 shrink-0 text-center"
    >
      {artist.picture ? (
        <img
          src={artworkUrl(artist.picture)}
          alt={artist.name}
          loading="lazy"
          className="w-24 h-24 rounded-full object-cover bg-(--bg-2) border border-(--border-4) group-hover:scale-105 transition-transform"
        />
      ) : (
        <div className="w-24 h-24 rounded-full bg-(--bg-2) border border-(--border-4) flex items-center justify-center">
          <User size={24} className="text-(--text-muted)" />
        </div>
      )}
      <span className="text-xs font-medium text-(--text) group-hover:text-(--bright-text) truncate w-full transition-colors">
        {artist.name}
      </span>
    </button>
  );
}

interface ArtistData {
  artist: ClientArtist;
  albums: ClientAlbum[];
  eps: ClientAlbum[];
  tracks: Track[];
  bio?: string | null;
  appearsOn?: ClientAlbum[];
}

interface Props {
  artistId: number;
  current: Track | null;
  playing: boolean;
  onBack: () => void;
  onPlay: (track: Track, queue: Track[]) => void;
  onPlayShuffled?: (tracks: Track[]) => void;
  onAddToQueue: (track: Track) => void;
  onPlayNext: (track: Track) => void;
  onToggleFav?: (track: Track) => void;
  isFav?: (id: number) => boolean;
  onNavigateAlbum: (id: number) => void;
  onNavigateArtist?: (id: number) => void;
  /** Songs like this artist's, with autoplay after; absent without the
   * shell's player. */
  onStartRadio?: (artistId: number, name: string) => void;
  /** Opens a mix page for this artist on top of this one, so Back returns here. */
  onOpenMix?: (mix: TasteMix) => void;
}

function AlbumCard({
  album,
  onClick,
}: {
  album: ClientAlbum;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex flex-col gap-2 text-left group w-full"
    >
      <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-(--bg-2)">
        {album.cover ? (
          <img
            src={artworkUrl(album.cover)}
            loading="lazy"
            decoding="async"
            alt={album.title}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Disc3 size={32} className="text-(--text-muted) opacity-30" />
          </div>
        )}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors rounded-xl" />
        <div className="absolute bottom-2 right-2 w-8 h-8 rounded-full bg-(--accent) flex items-center justify-center opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-all shadow-lg">
          <Play size={12} fill="currentColor" className="text-black" />
        </div>
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium text-(--bright-text) truncate leading-tight">{album.title}</p>
        <p className="text-xs text-(--text-muted) mt-0.5">
          {[
            album.releaseDate ? new Date(album.releaseDate).getFullYear() : null,
            album.type === "SINGLE" ? "Single" : album.type === "EP" ? "EP" : album.type === "ALBUM" ? "Album" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </button>
  );
}

export default function ArtistPage({
  artistId,
  current,
  playing,
  onBack,
  onPlay,
  onPlayShuffled,
  onAddToQueue,
  onPlayNext,
  onToggleFav,
  isFav,
  onNavigateAlbum,
  onNavigateArtist,
  onStartRadio,
  onOpenMix,
}: Props) {
  const [data, setData] = useState<ArtistData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [similar, setSimilar] = useState<ClientArtist[]>([]);
  const [showAllPopular, setShowAllPopular] = useState(false);
  const [bioExpanded, setBioExpanded] = useState(false);
  const [menu, setMenu] = useState<{ track: Track; x: number; y: number } | null>(null);
  const openMenu = useCallback((track: Track, x: number, y: number) => setMenu({ track, x, y }), []);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setData(null);
    setShowAllPopular(false);
    setBioExpanded(false);
    fetch(`/api/music/artist/${artistId}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d: ArtistData) => {
        setData(d);
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message);
        setLoading(false);
      });

    fetch(`/api/music/artist/${artistId}/similar`)
      .then((r) => r.json())
      .then((d) => setSimilar(d.artists || []))
      .catch(() => {});
  }, [artistId]);

  if (loading) {
    return (
      <div className="flex flex-col gap-4 animate-pulse">
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 rounded-lg w-9 h-9 bg-(--bg-2)" />
        </div>
        <div className="flex gap-6 mb-6 items-end">
          <div className="w-40 h-40 max-w-full rounded-full bg-(--bg-2) shrink-0" />
          <div className="flex flex-col gap-3 min-w-0">
            <div className="h-8 w-48 max-w-full bg-(--bg-2) rounded-lg" />
            <div className="h-4 w-24 bg-(--bg-2) rounded" />
          </div>
        </div>
        {[...Array(5)].map((_, i) => (
          <div key={i} className="h-11 bg-(--bg-2) rounded-xl" />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-(--text-muted)">
        <User size={40} className="opacity-30" />
        <p className="text-sm">Failed to load artist</p>
        <button onClick={onBack} className="text-xs underline opacity-60">
          Go back
        </button>
      </div>
    );
  }

  const { artist, albums, eps, tracks, bio, appearsOn = [] } = data;
  const allTracks = tracks.length > 0 ? tracks : [];
  const visibleTracks = showAllPopular ? allTracks.slice(0, 10) : allTracks.slice(0, 5);
  const latestRelease = [...albums, ...eps].sort((a, b) =>
    (b.releaseDate || "").localeCompare(a.releaseDate || ""),
  )[0];
  const stats = [
    albums.length > 0 ? `${albums.length} ${albums.length === 1 ? "album" : "albums"}` : null,
    eps.length > 0 ? `${eps.length} ${eps.length === 1 ? "single / EP" : "singles & EPs"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const hasSideRail = Boolean(latestRelease || bio || onStartRadio || onOpenMix);

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ duration: 0.18 }}
    >
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-(--text-muted) hover:text-(--bright-text) text-sm mb-5 transition-colors group"
      >
        <ArrowLeft size={15} className="group-hover:-translate-x-0.5 transition-transform" />
        Back
      </button>

      <div className="flex flex-col sm:flex-row gap-6 mb-8 sm:items-end">
        {artist.picture ? (
          <img
            src={artworkUrl(artist.picture)}
            alt={artist.name}
            className="w-36 h-36 sm:w-44 sm:h-44 rounded-full object-cover shrink-0 shadow-xl border border-(--border-4)"
          />
        ) : (
          <div className="w-36 h-36 sm:w-44 sm:h-44 rounded-full bg-(--bg-2) border border-(--border-4) flex items-center justify-center shrink-0 shadow-xl">
            <User size={48} className="text-(--text-muted) opacity-30" />
          </div>
        )}
        <div className="min-w-0 flex-1 pb-1">
          <p className="text-xs font-medium text-(--text-muted) mb-1">Artist</p>
          <h1 className="text-3xl sm:text-4xl font-bold text-(--bright-text) tracking-tight leading-tight">
            {artist.name}
          </h1>
          {stats && <p className="text-xs text-(--text-muted) mt-1.5">{stats}</p>}
          <div className="flex flex-wrap items-center gap-2 mt-4">
            {allTracks.length > 0 && (
              <button
                onClick={() => onPlay(allTracks[0], allTracks)}
                className={`${btnCta(BTN_PRIMARY)} flex items-center gap-2`}
              >
                <Play size={14} fill="currentColor" strokeWidth={0} /> Play
              </button>
            )}
            {onPlayShuffled && allTracks.length > 1 && (
              <button
                onClick={() => onPlayShuffled(allTracks)}
                className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
              >
                <Shuffle size={14} /> Shuffle
              </button>
            )}
            {onStartRadio && (
              <button
                onClick={() => onStartRadio(artistId, artist.name)}
                className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
              >
                <Radio size={14} /> Radio
              </button>
            )}
            {onOpenMix && (
              <button
                onClick={() =>
                  onOpenMix(artistMix({ name: artist.name, artistId, seeds: allTracks, cover: artist.picture }))
                }
                className={`${btnCta(BTN_SECONDARY)} flex items-center gap-2`}
              >
                <ListMusic size={14} /> Mix
              </button>
            )}
          </div>
        </div>
      </div>

      {(allTracks.length > 0 || hasSideRail) && (
        <div
          className={`grid grid-cols-1 gap-8 items-start mb-10 ${
            hasSideRail ? "lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]" : ""
          }`}
        >
          {allTracks.length > 0 && (
            <section className="min-w-0">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-base font-bold text-(--bright-text)">Popular</h2>
                {allTracks.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllPopular((v) => !v)}
                    className="text-xs font-medium text-(--text-muted) hover:text-(--bright-text) transition-colors"
                  >
                    {showAllPopular ? "Show less" : `Show all (${Math.min(10, allTracks.length)})`}
                  </button>
                )}
              </div>
              <div className="flex flex-col">
                {visibleTracks.map((t, i) => {
                  const isActive = current?.id === t.id;
                  return (
                    <div key={`${t.id}-${i}`} className="relative group">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => onPlay(t, allTracks)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onPlay(t, allTracks);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openMenu(t, e.clientX, e.clientY);
                        }}
                        className={`grid grid-cols-[1.75rem_auto_1fr_auto] gap-3 items-center px-3 py-2 rounded-xl text-left cursor-pointer hover:bg-(--bg-2) group-hover:bg-(--bg-2) transition-colors w-full ${
                          isActive ? "bg-(--bg-2)" : ""
                        }`}
                      >
                        <span className="text-center text-xs text-(--text-muted) tabular-nums">
                          {isActive ? <NowPlayingBars playing={playing} /> : i + 1}
                        </span>
                        {t.artwork && (
                          <img
                            src={artworkUrl(t.artwork)}
                            alt=""
                            loading="lazy"
                            className="w-10 h-10 rounded-lg object-cover shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p
                            className={`text-sm truncate font-medium ${
                              isActive ? "text-(--accent)" : "text-(--bright-text)"
                            }`}
                          >
                            {t.title}
                          </p>
                          <div className="text-xs text-(--text-muted) truncate mt-0.5">
                            <TrackLink track={t} kind="album" onNavigate={onNavigateAlbum} />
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
            </section>
          )}

          {hasSideRail && (
            <aside className="flex flex-col gap-4 min-w-0">
              {latestRelease && (
                <div className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-(--text-muted) mb-2.5">
                    Latest release
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigateAlbum(latestRelease.id)}
                    className="flex items-center gap-3.5 w-full text-left group"
                  >
                    <div className="w-16 h-16 rounded-lg overflow-hidden bg-(--bg-3) shrink-0">
                      {latestRelease.cover ? (
                        <img
                          src={artworkUrl(latestRelease.cover)}
                          alt={latestRelease.title}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Disc3 size={22} className="text-(--text-muted) opacity-40" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-(--bright-text) group-hover:text-(--accent) truncate transition-colors">
                        {latestRelease.title}
                      </p>
                      <p className="text-xs text-(--text-muted) mt-1">
                        {[
                          latestRelease.releaseDate ? new Date(latestRelease.releaseDate).getFullYear() : null,
                          latestRelease.type === "SINGLE"
                            ? "Single"
                            : latestRelease.type === "EP"
                              ? "EP"
                              : latestRelease.type === "ALBUM"
                                ? "Album"
                                : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                  </button>
                </div>
              )}

              {bio ? (
                <div className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-(--text-muted) mb-2">
                    About
                  </p>
                  <p
                    className={`text-xs text-(--text) leading-relaxed whitespace-pre-line ${
                      bioExpanded ? "" : "line-clamp-5"
                    }`}
                  >
                    {renderBio(bio, onNavigateArtist, onNavigateAlbum)}
                  </p>
                  {bio.length > 260 && (
                    <button
                      type="button"
                      onClick={() => setBioExpanded((v) => !v)}
                      className="mt-2 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) transition-colors"
                    >
                      {bioExpanded ? "Show less" : "Read more"}
                    </button>
                  )}
                </div>
              ) : (
                (onStartRadio || onOpenMix) && (
                  <div className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-(--text-muted) mb-1.5">
                      More like {artist.name}
                    </p>
                    <p className="text-xs text-(--text-muted) leading-relaxed mb-3">
                      Jump into an endless station or a 25-track mix blending {artist.name} with similar artists.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {onStartRadio && (
                        <button
                          type="button"
                          onClick={() => onStartRadio(artistId, artist.name)}
                          className={`${BTN_SECONDARY} flex items-center gap-1.5`}
                        >
                          <Radio size={13} /> Start radio
                        </button>
                      )}
                      {onOpenMix && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenMix(
                              artistMix({ name: artist.name, artistId, seeds: allTracks, cover: artist.picture }),
                            )
                          }
                          className={`${BTN_SECONDARY} flex items-center gap-1.5`}
                        >
                          <ListMusic size={13} /> Open mix
                        </button>
                      )}
                    </div>
                  </div>
                )
              )}
            </aside>
          )}
        </div>
      )}

      {albums.length > 0 && (
        <section className="mb-9">
          <h2 className="text-base font-bold text-(--bright-text) mb-3">Albums</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
            {albums.map((a) => (
              <AlbumCard key={a.id} album={a} onClick={() => onNavigateAlbum(a.id)} />
            ))}
          </div>
        </section>
      )}

      {eps.length > 0 && (
        <section className="mb-9">
          <h2 className="text-base font-bold text-(--bright-text) mb-3">EPs & Singles</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
            {eps.map((a) => (
              <AlbumCard key={a.id} album={a} onClick={() => onNavigateAlbum(a.id)} />
            ))}
          </div>
        </section>
      )}

      {appearsOn.length > 0 && (
        <section className="mb-9">
          <h2 className="text-base font-bold text-(--bright-text) mb-3">Appears On</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-4">
            {appearsOn.map((a) => (
              <AlbumCard key={a.id} album={a} onClick={() => onNavigateAlbum(a.id)} />
            ))}
          </div>
        </section>
      )}

      {similar.length > 0 && onNavigateArtist && (
        <section className="mb-8">
          <h2 className="text-base font-bold text-(--bright-text) mb-3">Similar Artists</h2>
          <div className="flex gap-4 overflow-x-auto pb-2 scrollbar-none">
            {similar.slice(0, 16).map((a) => (
              <ArtistChip key={a.id} artist={a} onClick={() => onNavigateArtist(a.id)} />
            ))}
          </div>
        </section>
      )}

      {menu && (
        <TrackContextMenu
          track={menu.track}
          x={menu.x}
          y={menu.y}
          isFav={isFav ? isFav(menu.track.id) : false}
          onClose={() => setMenu(null)}
          onPlay={() => onPlay(menu.track, allTracks)}
          onPlayNext={() => onPlayNext(menu.track)}
          onAddToQueue={() => onAddToQueue(menu.track)}
          onToggleFav={onToggleFav ? () => onToggleFav(menu.track) : undefined}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={(id) => onNavigateAlbum(id)}
          onShare={() => {
            void copyText(`https://listen.tidal.com/track/${menu.track.id}`);
          }}
        />
      )}
    </motion.div>
  );
}
