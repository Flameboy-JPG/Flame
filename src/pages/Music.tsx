import { mediaUrl } from "../lib/assetUrl";
import { apiOrigin } from "../lib/api-origin";
import { deepActiveElement } from "../lib/app-root";
import { isTypingElement } from "../lib/domTags";
import { getMe } from "../lib/me";
import { authHeaders, getSessionToken } from "../lib/session";
import { gatedFetch } from "../lib/check";
import {
  useEffect,
  useState,
  useContext,
  useCallback,
  useRef,
  useMemo,
  useSyncExternalStore,
  lazy,
  Suspense,
  memo,
  type ComponentProps,
  type ComponentType,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion, AnimatePresence, Reorder, useDragControls } from "motion/react";
import { saveAs } from "file-saver";
import {
  Search,
  Play,
  Pause,
  Loader2,
  SkipBack,
  SkipForward,
  X,
  ChevronLeft,
  ChevronRight,
  Heart,
  Music as MusicIcon,
  Flame,
  Sparkles,
  Disc3,
  Volume2,
  VolumeX,
  ListMusic,
  Shuffle,
  Repeat,
  Repeat1,
  Plus,
  Check,
  Trash2,
  Pencil,
  ListPlus,
  ArrowLeft,
  MoreHorizontal,
  GripVertical,
  Clock,
  Timer,
  Keyboard,
  ChevronDown,
  RefreshCw,
  Download,
  Share2,
  Mic2,
  SlidersHorizontal,
  Users,
  UserPlus,
  LogOut,
  Menu,
  Globe2,
  CircleStop,
} from "lucide-react";
import {
  type MusicHostState,
  type MusicDjState,
  type MusicCommand,
  type PartyRoster,
  type PartyCommand,
  PARTY_INVITE_KEY,
  FlameHostContext,
  isFlameHostAvailable,
  getPreferredStreamSource,
  setPreferredStreamSource,
  onPreferredStreamSourceChange,
  MUSIC_SOURCES,
  MUSIC_SIGN_IN_MESSAGE,
  playUrlFor,
  artworkUrl,
  type Track,
  type ClientAlbum,
  type ClientArtist,
  type ProgressStore,
  createProgressStore,
  MUSIC_FAVS_KEY,
  MUSIC_RECENT_KEY,
  MUSIC_VOLUME_KEY,
  MUSIC_PLAYLISTS_KEY,
  MUSIC_PLAYLISTS_MIGRATED_KEY,
  MUSIC_QUEUE_KEY,
} from "../lib/music";
import { fmtTime } from "../lib/duration";
import { readJson, writeJson } from "../lib/storage";
import { copyText } from "../lib/clipboard";
import { confirmDialog, promptDialog } from "../lib/dialog";
import { primaryArtist, sendFeedback, type TasteFeedback, type TasteMix } from "../lib/taste";
import { SCHEME } from "../lib/internalPages";
import { ACCENT_TAG, BTN_SECONDARY } from "../lib/ui";
import { setPositionState, useMediaSession } from "../lib/mediaSession";
import { LISTEN_ALONG_KEY } from "../components/ListenAlong";
import { useVibrantColor } from "../hooks/useVibrantColor";
import { useEqualizer } from "../hooks/useEqualizer";
// am-lyrics is ~265 KB and only matters once the full player's lyrics tab is opened.
// A failed chunk resolves to nothing: there is no error boundary inside the
// Music tab, so a throw here would blank the whole page.
type LyricsPanelProps = ComponentProps<typeof import("../components/music/LyricsPanel").default>;
const LyricsPanel = lazy<ComponentType<LyricsPanelProps>>(() =>
  import("../components/music/LyricsPanel").catch(() => ({ default: () => null })),
);
// The palette and fuse.js are ~12 KB gzip that most sessions never open, so
// the chunk is fetched on the first Ctrl+K. Same failure rule as LyricsPanel.
type CommandPaletteProps = ComponentProps<typeof import("../components/music/CommandPalette").default>;
const CommandPalette = lazy<ComponentType<CommandPaletteProps>>(() =>
  import("../components/music/CommandPalette").catch(() => ({ default: () => null })),
);
import AlbumPage from "../components/music/AlbumPage";
import ArtistPage from "../components/music/ArtistPage";
import AlbumRow from "../components/music/AlbumRow";
import EqualizerPanel from "../components/music/EqualizerPanel";
import TrackContextMenu from "../components/music/TrackContextMenu";
import { copyLinkAction } from "../components/music/trackShareUrl";
import TrackLink from "../components/music/TrackLink";
import NowPlayingBars from "../components/music/NowPlayingBars";
import MadeForYou from "../components/music/MadeForYou";
import MixPage from "../components/music/MixPage";
import { artistMix } from "../components/music/mixTracks";
import TasteSection from "../components/music/TasteSection";
import { TrackTasteContext, type TrackTasteActions } from "../components/music/trackTaste";

const RECENT_LIMIT = 30;
// What is kept of the queue across a reload: a window around the song that is
// playing, so the saved index always lands inside it.
const QUEUE_PERSIST_BEFORE = 50;
const QUEUE_PERSIST_AFTER = 150;
const DJ_OFF: MusicDjState = { on: false, loading: false, line: null };
// The server's limit on an AI playlist's description (server/routes/aiMusic.ts).
const AI_PLAYLIST_PROMPT_MAX = 300;

interface PlaylistCollaborator {
  id: string;
  username: string;
  display: string;
  pfp: string;
}

interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
  createdAt: number;
  updatedAt: number;
  ownerId?: string;
  collaborators?: PlaylistCollaborator[];
  isPublic?: boolean;
}




const loadLegacyPlaylists = (): Playlist[] => {
  const v = readJson<unknown>(MUSIC_PLAYLISTS_KEY, []);
  return Array.isArray(v) ? v : [];
};

function authedFetch(url: string, token: string | null, init: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(url, { ...init, headers });
}

interface ServerPlaylist {
  id: string;
  ownerId: string;
  name: string;
  tracks: Track[];
  isPublic?: boolean;
  collaborators: { userId: string; username: string; display: string; pfp: string }[];
  createdAt: string;
  updatedAt: string;
}

function fromServerPlaylist(p: ServerPlaylist): Playlist {
  return {
    id: p.id,
    name: p.name,
    tracks: p.tracks,
    createdAt: Date.parse(p.createdAt) || Date.now(),
    updatedAt: Date.parse(p.updatedAt) || Date.now(),
    ownerId: p.ownerId,
    isPublic: p.isPublic ?? false,
    collaborators: p.collaborators.map((c) => ({
      id: c.userId,
      username: c.username,
      display: c.display,
      pfp: c.pfp,
    })),
  };
}

async function apiFetchPlaylists(token: string | null): Promise<Playlist[]> {
  const res = await authedFetch("/api/playlists", token);
  if (!res.ok) return [];
  const data = (await res.json()) as { playlists?: ServerPlaylist[] };
  return (data.playlists ?? []).map(fromServerPlaylist);
}

async function apiCreatePlaylist(
  token: string | null,
  name: string,
  tracks?: Track[],
): Promise<Playlist | null> {
  const res = await authedFetch("/api/playlists", token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, tracks: tracks ?? [] }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { playlist: ServerPlaylist };
  return fromServerPlaylist(data.playlist);
}

async function apiPatchPlaylist(
  token: string | null,
  id: string,
  patch: { name?: string; tracks?: Track[]; isPublic?: boolean },
): Promise<Playlist | null> {
  const res = await authedFetch(`/api/playlists/${id}`, token, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { playlist: ServerPlaylist };
  return fromServerPlaylist(data.playlist);
}

async function apiDeletePlaylist(token: string | null, id: string): Promise<boolean> {
  const res = await authedFetch(`/api/playlists/${id}`, token, { method: "DELETE" });
  return res.ok;
}

async function apiAddCollaborator(
  token: string | null,
  id: string,
  username: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await authedFetch(`/api/playlists/${id}/collaborators`, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username }),
  });
  if (res.ok) return { ok: true };
  const data = await res.json().catch(() => ({}));
  return { ok: false, error: data?.error ?? "Failed to add collaborator" };
}

async function apiRemoveCollaborator(
  token: string | null,
  id: string,
  userId: string,
): Promise<boolean> {
  const res = await authedFetch(`/api/playlists/${id}/collaborators/${userId}`, token, {
    method: "DELETE",
  });
  return res.ok;
}

async function apiMigratePlaylists(
  token: string | null,
  legacy: Playlist[],
): Promise<boolean> {
  const res = await authedFetch("/api/playlists/migrate", token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playlists: legacy.map((p) => ({ name: p.name, tracks: p.tracks })),
    }),
  });
  return res.ok;
}

interface PersistedQueue {
  queue: Track[];
  index: number;
}
const loadPersistedQueue = (): PersistedQueue => {
  const v = readJson<PersistedQueue | null>(MUSIC_QUEUE_KEY, null);
  if (v && Array.isArray(v.queue)) return v;
  return { queue: [], index: 0 };
};
/** A song as the listener keeps it. Autoplay's mark belongs to the queue that
 * put it there: on a like, a playlist or a list played later it would draw
 * the Autoplay header mid-list and send added songs in front of it. */
const ownTrack = (t: Track): Track => (t.auto ? { ...t, auto: undefined } : t);
const saveQueue = (q: Track[], i: number) => {
  // Not the first 200: past them a long queue saved an index beyond what it kept.
  const start = Math.max(0, i - QUEUE_PERSIST_BEFORE);
  writeJson(MUSIC_QUEUE_KEY, {
    queue: q.slice(start, i + QUEUE_PERSIST_AFTER + 1),
    index: i - start,
  });
};
const downloadPlaylist = async (
  playlist: Playlist,
  onProgress?: (current: number, total: number) => void,
) => {
  // Only downloads pay for the ~100 KB zip library.
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (let i = 0; i < playlist.tracks.length; i++) {
    const track = playlist.tracks[i];
    onProgress?.(i + 1, playlist.tracks.length);
    const params = new URLSearchParams();
    params.set("id", track.id.toString());
    if (track.isrc) {
      params.set("isrc", track.isrc);
    }
    if (track.source) params.set("source", track.source);
    if (track.title) params.set("title", track.title);
    if (track.artist) params.set("artist", track.artist);
    if (track.duration) params.set("duration", String(track.duration));
    params.set("quality", "HIGH");
    const response = await fetch(`/api/music/stream?${params}`, { headers: authHeaders() });
    if (!response.ok) {
      continue;
    }
    const blob = await response.blob();
    zip.file(`${track.title} - ${track.artist}.mp3`, blob);
  }
  const zipBlob = await zip.generateAsync({ type: "blob" });
  saveAs(zipBlob, `${playlist.name}.zip`);
};

function newPlaylistId() {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

interface SearchResults {
  tracks: Track[];
  albums: ClientAlbum[];
  artists: ClientArtist[];
}

async function searchMusic(
  term: string,
  limit = 30,
  source?: string,
): Promise<SearchResults> {
  if (!term.trim()) return { tracks: [], albums: [], artists: [] };
  const url = new URL("/api/music/search", apiOrigin() || window.location.origin);
  url.searchParams.set("q", term);
  url.searchParams.set("limit", String(limit));
  // Sent on every search: the pick is per listener. The server used to keep
  // one global pick, so whoever chose YouTube Music switched everyone to it.
  const src = source ?? getPreferredStreamSource();
  if (src) url.searchParams.set("source", src);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`search ${r.status}`);
  const data = (await r.json()) as {
    items?: Track[];
    albums?: ClientAlbum[];
    artists?: ClientArtist[];
  };
  const seen = new Set<number | string>();
  const tracks = (data.items || []).filter((t) => {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
  return {
    tracks,
    albums: data.albums || [],
    artists: data.artists || [],
  };
}


async function searchTracks(term: string, limit = 20): Promise<Track[]> {
  const r = await searchMusic(term, limit);
  return r.tracks;
}

interface BrowseRow {
  key: string;
  label: string;
  icon: React.ReactNode;
  query: string;
  limit?: number;
}

const BROWSE_ROWS: BrowseRow[] = [
  {
    key: "hits",
    label: "Top Hits",
    icon: <Flame size={13} />,
    query: "top hits 2025",
  },
  { key: "pop", label: "Pop", icon: <Sparkles size={13} />, query: "pop hits" },
  {
    key: "hiphop",
    label: "Hip-Hop",
    icon: <MusicIcon size={13} />,
    query: "hip hop top",
  },
  {
    key: "indie",
    label: "Indie",
    icon: <Disc3 size={13} />,
    query: "indie pop hits",
  },
  {
    key: "rock",
    label: "Rock",
    icon: <MusicIcon size={13} />,
    query: "classic rock hits",
  },
  {
    key: "rnb",
    label: "R&B",
    icon: <MusicIcon size={13} />,
    query: "r&b hits",
  },
  {
    key: "latin",
    label: "Latin",
    icon: <Flame size={13} />,
    query: "latin pop hits",
  },
  {
    key: "electronic",
    label: "Electronic",
    icon: <MusicIcon size={13} />,
    query: "edm hits",
  },
  {
    key: "kpop",
    label: "K-Pop",
    icon: <Sparkles size={13} />,
    query: "kpop hits",
  },
  {
    key: "chill",
    label: "Chill",
    icon: <MusicIcon size={13} />,
    query: "lofi chill",
  },
];

function useProgress(store: ProgressStore) {
  return useSyncExternalStore(store.subscribe, store.get);
}

function ProgressTime({ store }: { store: ProgressStore }) {
  return <>{fmtTime(useProgress(store))}</>;
}

/** Hands its children the seek bar fill fraction, so the bar's wrapper
 * (mouse handlers, drag state) does not re-render on every tick. */
function SeekFill({
  store,
  duration,
  dragPct,
  children,
}: {
  store: ProgressStore;
  duration: number;
  dragPct: number | null;
  children: (pct: number) => React.ReactNode;
}) {
  const progress = useProgress(store);
  return <>{children(duration ? (dragPct ?? progress / duration) : 0)}</>;
}

/** The host re-posts its whole state, queue included, on every progress tick and
 * structured clone gives every track a new identity. Comparing by id lets an
 * unchanged queue keep its reference, so `current` stays stable and the
 * memoized rows and the queue persistence effect are not re-triggered. */
function sameQueue(a: Track[], b: Track[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].source !== b[i].source) return false;
  }
  return true;
}

const loadFavs = (): Record<string, Track> =>
  readJson<Record<string, Track>>(MUSIC_FAVS_KEY, {});
const saveFavs = (f: Record<string, Track>) => writeJson(MUSIC_FAVS_KEY, f);

const loadRecent = (): Track[] => {
  const v = readJson<unknown>(MUSIC_RECENT_KEY, []);
  return Array.isArray(v) ? v : [];
};
const saveRecent = (r: Track[]) => writeJson(MUSIC_RECENT_KEY, r);

function TrackArtwork({ track, size = 40 }: { track: Track; size?: number }) {
  return (
    <div
      className="rounded-lg overflow-hidden bg-(--bg-2) border border-(--border-4) shrink-0"
      style={{ width: size, height: size }}
    >
      {track.artwork ? (
        <img
          src={artworkUrl(track.artwork)}
          alt=""
          loading="lazy"
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-(--text-muted)">
          <MusicIcon size={size * 0.35} />
        </div>
      )}
    </div>
  );
}

const TrackRow = memo(function TrackRow({
  track,
  list,
  index: rowIndex,
  active,
  playing,
  onPlay,
  onAddToPlaylist,
  onAddToQueue,
  onPlayNext,
  onToggleFav,
  isFav,
  onNavigateArtist,
  onNavigateAlbum,
  showIndex = true,
  draggable = false,
}: {
  track: Track;
  /** The list this row was rendered from. It goes back through onPlay so every
   * row can share one stable callback; an inline `() => onPlay(t, list)` per
   * row is a new function each render and defeats the memo. */
  list: Track[];
  index: number;
  active: boolean;
  playing: boolean;
  onPlay: (track: Track, list: Track[]) => void;
  onAddToPlaylist?: (t: Track) => void;
  onAddToQueue?: (t: Track) => void;
  onPlayNext?: (t: Track) => void;
  onToggleFav?: (t: Track) => void;
  isFav?: boolean;
  onNavigateArtist?: (id: number) => void;
  onNavigateAlbum?: (id: number) => void;
  showIndex?: boolean;
  draggable?: boolean;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const openMenu = useCallback((x: number, y: number) => setMenu({ x, y }), []);
  const play = useCallback(() => onPlay(track, list), [onPlay, track, list]);

  return (
    <>
      <div
        className={`group/track cv-row-14 flex items-center gap-3 px-3 h-14 rounded-xl transition-colors cursor-pointer ${active ? "bg-(--bg-2)" : "hover:bg-(--bg-1)"}`}
        onClick={play}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.clientX, e.clientY);
        }}
      >
        {draggable && (
          <div
            className="text-(--border-2) opacity-0 group-hover/track:opacity-100 transition-opacity cursor-grab active:cursor-grabbing shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <GripVertical size={14} />
          </div>
        )}

        {showIndex && (
          <div className="w-7 shrink-0 flex items-center justify-center">
            <span
              className={`text-xs tabular-nums group-hover/track:hidden ${active ? "hidden" : "block text-(--text-muted)"}`}
            >
              {rowIndex + 1}
            </span>
            {active ? (
              <NowPlayingBars playing={playing} />
            ) : (
              <Play
                size={12}
                fill="currentColor"
                strokeWidth={0}
                className="hidden group-hover/track:block text-(--bright-text)"
              />
            )}
          </div>
        )}

        <TrackArtwork track={track} size={38} />

        <div className="flex-1 min-w-0">
          <p
            className={`text-sm font-medium truncate ${active ? "text-(--accent)" : "text-(--bright-text)"}`}
          >
            {track.title}
            {track.explicit && (
              <span className="ml-1.5 text-[9px] font-bold bg-(--bg-3) text-(--text-muted) px-1 py-0.5 rounded-md uppercase align-middle">
                E
              </span>
            )}
          </p>
          <p className="text-xs text-(--text-muted) truncate">
            <TrackLink track={track} kind="artist" onNavigate={onNavigateArtist} />
          </p>
        </div>

        <div className="hidden md:block w-44 min-w-0 shrink-0 text-xs text-(--text-muted) truncate">
          <TrackLink track={track} kind="album" onNavigate={onNavigateAlbum} />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span className="text-xs text-(--text-muted) tabular-nums hidden sm:block mr-1">
            {fmtTime(track.duration)}
          </span>
          <button
            aria-label="More"
            title="More"
            onClick={(e) => {
              e.stopPropagation();
              openMenu(e.clientX, e.clientY);
            }}
            className="w-7 h-7 rounded-xl flex items-center justify-center text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-3) transition-colors opacity-0 group-hover/track:opacity-100 touch:opacity-100"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </div>

      {menu && (
        <TrackContextMenu
          track={track}
          x={menu.x}
          y={menu.y}
          isFav={isFav}
          onClose={() => setMenu(null)}
          onPlay={play}
          onPlayNext={onPlayNext ? () => onPlayNext(track) : undefined}
          onAddToQueue={onAddToQueue ? () => onAddToQueue(track) : undefined}
          onAddToPlaylist={onAddToPlaylist ? () => onAddToPlaylist(track) : undefined}
          onToggleFav={onToggleFav ? () => onToggleFav(track) : undefined}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
          onShare={copyLinkAction(track)}
        />
      )}
    </>
  );
});

const TrackCard = memo(function TrackCard({
  track,
  list,
  active,
  playing,
  onPlay,
  onAddToPlaylist,
  onAddToQueue,
  onPlayNext,
  onToggleFav,
  isFav,
  onNavigateArtist,
  onNavigateAlbum,
}: {
  track: Track;
  /** See TrackRow: passed back through onPlay to keep the callback shared. */
  list: Track[];
  active: boolean;
  playing: boolean;
  onPlay: (track: Track, list: Track[]) => void;
  onAddToPlaylist?: (track: Track) => void;
  onAddToQueue?: (track: Track) => void;
  onPlayNext?: (track: Track) => void;
  onToggleFav?: (track: Track) => void;
  isFav?: boolean;
  onNavigateArtist?: (id: number) => void;
  onNavigateAlbum?: (id: number) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const play = useCallback(() => onPlay(track, list), [onPlay, track, list]);

  return (
    <>
      <motion.div
        whileHover={{ y: -4 }}
        transition={{ type: "spring", stiffness: 400, damping: 30 }}
        className="group relative shrink-0 w-40 sm:w-44"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <button onClick={play} className="block w-full text-left">
          <div
            className={`relative aspect-square rounded-xl overflow-hidden bg-(--bg-2) border transition-colors ${active ? "border-(--accent)/50" : "border-(--border-4) group-hover:border-(--border-2)"}`}
          >
            {track.artwork ? (
              <img
                src={artworkUrl(track.artwork)}
                alt={track.title}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-(--text-muted)">
                <MusicIcon size={28} />
              </div>
            )}
            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity" />
            <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              <div className="w-11 h-11 rounded-full bg-(--accent) flex items-center justify-center shadow-lg">
                {active && playing ? (
                  <Pause size={14} fill="currentColor" strokeWidth={0} className="text-black" />
                ) : (
                  <Play size={14} fill="currentColor" strokeWidth={0} className="text-black ml-0.5" />
                )}
              </div>
            </div>
            {active && (
              <div className="absolute top-2 left-2">
                <NowPlayingBars playing={playing} />
              </div>
            )}
          </div>
          <div className="mt-2.5 px-0.5">
            <p className={`text-sm font-medium truncate ${active ? "text-(--accent)" : "text-(--bright-text)"}`}>
              {track.title}
            </p>
          </div>
        </button>
        <div className="px-0.5 mt-0.5 text-xs text-(--text-muted) truncate">
          <TrackLink track={track} kind="artist" onNavigate={onNavigateArtist} />
        </div>

        <div className="absolute top-2 right-2">
          {/* The blur only while the button is hovered into view. Left on,
              every one was a compositor layer of its own (about 300 on
              Browse), and the browser rebuilt them all on each frame of
              anything that animated layout: the sidebar, a tab opening, the
              shell's media pill. On touch the buttons always show, so there
              it goes without the blur. */}
          <button
            aria-label="More"
            title="More"
            onClick={(e) => {
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY });
            }}
            className="w-7 h-7 rounded-xl bg-black/70 group-hover:backdrop-blur-sm border border-white/10 text-white/80 hover:text-white opacity-0 group-hover:opacity-100 touch:opacity-100 transition-opacity flex items-center justify-center"
          >
            <MoreHorizontal size={12} />
          </button>
        </div>
      </motion.div>

      {menu && (
        <TrackContextMenu
          track={track}
          x={menu.x}
          y={menu.y}
          isFav={isFav}
          onClose={() => setMenu(null)}
          onPlay={play}
          onPlayNext={onPlayNext ? () => onPlayNext(track) : undefined}
          onAddToQueue={onAddToQueue ? () => onAddToQueue(track) : undefined}
          onAddToPlaylist={onAddToPlaylist ? () => onAddToPlaylist(track) : undefined}
          onToggleFav={onToggleFav ? () => onToggleFav(track) : undefined}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
          onShare={copyLinkAction(track)}
        />
      )}
    </>
  );
});

const HorizontalRow = memo(function HorizontalRow({
  label,
  icon,
  tracks,
  loading,
  current,
  playing,
  onPlay,
  onAddToPlaylist,
  onAddToQueue,
  onPlayNext,
  onToggleFav,
  favIds,
  onNavigateArtist,
  onNavigateAlbum,
}: {
  label: string;
  icon: React.ReactNode;
  tracks: Track[];
  loading?: boolean;
  current: Track | null;
  playing: boolean;
  onPlay: (t: Track, queue: Track[]) => void;
  onAddToPlaylist?: (track: Track) => void;
  onAddToQueue?: (track: Track) => void;
  onPlayNext?: (track: Track) => void;
  onToggleFav?: (track: Track) => void;
  favIds?: Set<string>;
  onNavigateArtist?: (id: number) => void;
  onNavigateAlbum?: (id: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(true);

  const updateArrows = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateArrows();
  }, [tracks, updateArrows]);

  const scroll = (dir: 1 | -1) => {
    scrollRef.current?.scrollBy({
      left: dir * scrollRef.current.clientWidth * 0.85,
      behavior: "smooth",
    });
  };

  if (!loading && tracks.length === 0) return null;

  return (
    // A row off screen is not drawn or layered until it is scrolled to. With
    // every row live, anything that animated layout elsewhere (the sidebar, a
    // tab opening) cost 10ms a frame here in layer building alone. 272px is a
    // row's height, held for one that has not been drawn yet.
    <div className="mb-8 [content-visibility:auto] [contain-intrinsic-size:auto_272px]">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
          <span className="text-(--text-muted)">{icon}</span>
          {label}
        </h2>
        <div className="flex items-center gap-1">
          <button
            aria-label="Scroll left"
            title="Scroll left"
            onClick={() => scroll(-1)}
            disabled={!canLeft}
            className="w-6 h-6 rounded-xl bg-(--bg-1) border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center transition-colors"
          >
            <ChevronLeft size={12} />
          </button>
          <button
            aria-label="Scroll right"
            title="Scroll right"
            onClick={() => scroll(1)}
            disabled={!canRight}
            className="w-6 h-6 rounded-xl bg-(--bg-1) border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center transition-colors"
          >
            <ChevronRight size={12} />
          </button>
        </div>
      </div>
      <div
        ref={scrollRef}
        onScroll={updateArrows}
        className="flex gap-3 pt-1 overflow-x-auto pb-2 scroll-smooth scrollbar-none"
      >
        {loading
          ? Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="shrink-0 w-44 aspect-square rounded-xl bg-(--bg-1) border border-(--border-4) animate-pulse"
              />
            ))
          : tracks.map((t) => (
              <TrackCard
                key={t.id}
                track={t}
                list={tracks}
                active={current?.id === t.id}
                playing={current?.id === t.id && playing}
                onPlay={onPlay}
                onAddToPlaylist={onAddToPlaylist}
                onAddToQueue={onAddToQueue}
                onPlayNext={onPlayNext}
                onToggleFav={onToggleFav}
                isFav={favIds?.has(String(t.id))}
                onNavigateArtist={onNavigateArtist}
                onNavigateAlbum={onNavigateAlbum}
              />
            ))}
      </div>
    </div>
  );
});

function SleepTimerModal({
  onClose,
  onSet,
}: {
  onClose: () => void;
  onSet: (mins: number) => void;
}) {
  const options = [5, 10, 15, 20, 30, 45, 60, 90];
  return (
    <Modal onClose={onClose}>
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
            <Timer size={14} className="text-(--accent)" />
            Sleep timer
          </h3>
          <button
            aria-label="Close"
            title="Close"
            onClick={onClose}
            className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) flex items-center justify-center"
          >
            <X size={13} />
          </button>
        </div>
        <div className="grid grid-cols-4 gap-2">
          {options.map((m) => (
            <button
              key={m}
              onClick={() => {
                onSet(m);
                onClose();
              }}
              className="h-10 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--accent) hover:text-black hover:border-(--accent) transition-all"
            >
              {m}m
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            onSet(0);
            onClose();
          }}
          className="w-full mt-3 h-9 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--text-muted) hover:text-(--bright-text) transition-colors"
        >
          Cancel timer
        </button>
      </div>
    </Modal>
  );
}

function KeyboardShortcutsModal({ onClose }: { onClose: () => void }) {
  const shortcuts = [
    ["Space", "Play / Pause"],
    ["←", "Previous track"],
    ["→", "Next track"],
    ["↑", "Volume up"],
    ["↓", "Volume down"],
    ["M", "Mute / Unmute"],
    ["S", "Toggle shuffle"],
    ["R", "Toggle repeat"],
    ["L", "Like current track"],
    ["Q", "Toggle queue"],
    ["F", "Open full player"],
  ];
  return (
    <Modal onClose={onClose}>
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
            <Keyboard size={14} className="text-(--accent)" />
            Keyboard shortcuts
          </h3>
          <button
            aria-label="Close"
            title="Close"
            onClick={onClose}
            className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) flex items-center justify-center"
          >
            <X size={13} />
          </button>
        </div>
        <div className="flex flex-col gap-1">
          {shortcuts.map(([key, desc]) => (
            <div
              key={key}
              className="flex items-center justify-between py-1.5 px-2 rounded-xl hover:bg-(--bg-2) transition-colors"
            >
              <span className="text-xs text-(--text-muted)">{desc}</span>
              <kbd className="text-[10px] font-mono bg-(--bg-3) border border-(--border-4) text-(--bright-text) px-2 py-0.5 rounded-xl">
                {key}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

const ExpandedPlayer = memo(function ExpandedPlayer({
  track,
  playing,
  progressStore,
  duration,
  volume,
  muted,
  shuffle,
  repeat,
  isFav,
  sleepMinsLeft,
  eq,
  onPlayPause,
  onPrev,
  onNext,
  onSeek,
  onVolume,
  onToggleMute,
  onToggleShuffle,
  onToggleRepeat,
  onToggleFav,
  onClose,
  onOpenSleepTimer,
  onToggleQueue,
  onShareTrack,
  onDownload,
  onNavigateAlbum,
  onNavigateArtist,
  onAddToPlaylist,
  dj,
  onStopDj,
}: {
  track: Track;
  playing: boolean;
  progressStore: ProgressStore;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
  isFav: boolean;
  sleepMinsLeft: number | null;
  eq: import("../hooks/useEqualizer").EqualizerState;
  onAddToPlaylist: (t: Track) => void;
  /** Absent without the shell's player. */
  dj?: MusicDjState;
  onStopDj?: () => void;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (s: number) => void;
  onVolume: (v: number) => void;
  onToggleMute: () => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onToggleFav: () => void;
  onClose: () => void;
  onOpenSleepTimer: () => void;
  onToggleQueue: () => void;
  onShareTrack: () => void;
  onDownload: () => void;
  onNavigateAlbum: (id: number) => void;
  onNavigateArtist: (id: number) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [dragPct, setDragPct] = useState(0);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };

  const vibrantColor = useVibrantColor(track.artwork);

  const getPct = (e: React.MouseEvent) => {
    const el = barRef.current;
    if (!el) return 0;
    return Math.min(
      1,
      Math.max(
        0,
        (e.clientX - el.getBoundingClientRect().left) / el.offsetWidth,
      ),
    );
  };

  const progressFillStyle = vibrantColor
    ? { background: vibrantColor }
    : { background: "white" };

  return (
    <motion.div
      initial={{ opacity: 0, y: 40 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 40 }}
      transition={{ type: "spring", stiffness: 340, damping: 34 }}
      className="fixed inset-0 z-50 flex flex-col"
      style={{
        background: track.artwork
          ? `linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,1) 100%)`
          : "var(--bg)",
      }}
    >
      {}
      {track.artwork && (
        <div className="absolute inset-0 -z-10 overflow-hidden">
          <img
            src={artworkUrl(track.artwork)}
            alt=""
            // Paused with the music: a drift nobody is listening to would
            // still cost a full-screen composite every frame.
            className={`w-full h-full object-cover blur-3xl brightness-30 will-change-transform animate-[albumDrift_28s_ease-in-out_infinite] ${playing ? "" : "[animation-play-state:paused]"}`}
          />
        </div>
      )}

      {}
      {/* overflow-y-auto with self-start + min-h-full on the column: when the
          controls are taller than a short or landscape phone the column grows
          and the body scrolls. A stretched column kept the body's height and
          its centred content spilled past both ends, where the top half cannot
          be scrolled to. */}
      <div className="flex flex-1 min-h-0 overflow-hidden overflow-y-auto sm:justify-center">
        {}
        <div
          className={`flex flex-col self-start min-h-full transition-all duration-500 ${lyricsOpen || eqOpen ? "hidden sm:flex sm:w-[420px] sm:shrink-0" : "w-full"}`}
        >
          {}
          <div className="flex items-center justify-between px-6 pt-5 shrink-0">
            <button
              aria-label="Close player"
              title="Close player"
              onClick={onClose}
              className="w-9 h-9 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
            >
              <X size={16} />
            </button>
            <div className="flex items-center gap-2">
              <button
                aria-label="Download" style={{ display: "none" }}
                title="Download"
                onClick={onDownload}
                className="w-9 h-9 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
              >
                <Download size={14} />
              </button>
              <button
                aria-label="Share"
                title="Share"
                onClick={onShareTrack}
                className="w-9 h-9 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
              >
                <Share2 size={14} />
              </button>
              <button
                aria-label="More"
                title="More"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ x: r.left, y: r.bottom });
                }}
                className="w-9 h-9 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
              >
                <MoreHorizontal size={16} />
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col items-center justify-center px-8 gap-6 min-h-0">
            {}
            <div className="relative w-full max-w-xs aspect-square" onContextMenu={openMenu}>
              <motion.div
                key={track.id}
                initial={{ scale: 0.88, opacity: 0 }}
                animate={{ scale: playing ? 1 : 0.94, opacity: 1 }}
                transition={{ type: "spring", stiffness: 300, damping: 28 }}
                className="w-full h-full rounded-2xl overflow-hidden shadow-2xl shadow-black/70 border border-white/10"
              >
                {track.artwork ? (
                  <img
                    src={artworkUrl(track.artwork)}
                    alt={track.title}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-white/5 flex items-center justify-center">
                    <MusicIcon size={64} className="text-white/30" />
                  </div>
                )}
              </motion.div>
            </div>

            <div className="w-full max-w-xs">
              {}
              <div className="flex items-start justify-between mb-4">
                <div className="min-w-0 flex-1 mr-3" onContextMenu={openMenu}>
                  <p className="text-xl font-bold text-white truncate leading-tight">
                    {track.title}
                  </p>
                  <p className="text-sm text-white/60 truncate mt-1">
                    <TrackLink track={track} kind="artist" onNavigate={onNavigateArtist} hoverClass="hover:text-white" />
                  </p>
                  {track.album && (
                    <p className="text-xs text-white/40 truncate mt-0.5">
                      <TrackLink track={track} kind="album" onNavigate={onNavigateAlbum} hoverClass="hover:text-white" />
                    </p>
                  )}
                </div>
                <button
                  aria-label={isFav ? "Unlike" : "Like"}
                  title={isFav ? "Unlike" : "Like"}
                  onClick={onToggleFav}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all shrink-0 mt-0.5 bg-transparent hover:bg-white/10 ${isFav ? "text-white" : "text-white/50 hover:text-white/80"}`}
                >
                  <Heart
                    size={18}
                    fill={isFav ? "currentColor" : "none"}
                    strokeWidth={2}
                  />
                </button>
              </div>

              {dj?.on && (
                <div className="flex items-start gap-2 -mt-1 mb-4">
                  <span className={`${ACCENT_TAG} shrink-0 mt-0.5`}>DJ</span>
                  <p className="flex-1 min-w-0 text-xs leading-relaxed text-white/70">
                    {dj.line ?? (dj.loading ? "Picking what's next…" : "On air")}
                  </p>
                  {onStopDj && (
                    <button
                      aria-label="Stop DJ"
                      title="Stop DJ"
                      onClick={onStopDj}
                      className="w-8 h-8 -mt-1.5 rounded-xl flex items-center justify-center shrink-0 bg-transparent hover:bg-white/10 text-white/50 hover:text-white transition-colors"
                    >
                      <CircleStop size={16} />
                    </button>
                  )}
                </div>
              )}

              {}
              <div
                ref={barRef}
                className="h-1 bg-white/20 rounded-full cursor-pointer relative group/seek mb-1 touch-none"
                // Pointer events with capture, not mouse events: a finger sends
                // no mousemove, and a bar this thin lost the scrub as soon as
                // the pointer left it. The release does the seek a click did.
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDragging(true);
                  setDragPct(getPct(e));
                }}
                onPointerMove={(e) => {
                  if (dragging) setDragPct(getPct(e));
                }}
                onPointerUp={(e) => {
                  if (dragging && duration) onSeek(getPct(e) * duration);
                  setDragging(false);
                }}
                onPointerCancel={() => {
                  if (dragging) setDragging(false);
                }}
              >
                {/* A 4px bar cannot be hit with a finger. A child rather than
                    a wrapper so the bar keeps its box and the handlers. */}
                <div className="hidden touch:block absolute inset-x-0 -inset-y-2.5" />
                <SeekFill
                  store={progressStore}
                  duration={duration}
                  dragPct={dragging ? dragPct : null}
                >
                  {(pct) => (
                    <>
                      <div
                        className="absolute inset-y-0 left-0 rounded-full transition-none"
                        style={{ width: `${pct * 100}%`, ...progressFillStyle }}
                      />
                      <div
                        className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full shadow-lg opacity-0 group-hover/seek:opacity-100 touch:opacity-100 transition-opacity"
                        style={{
                          left: `calc(${pct * 100}% - 6px)`,
                          ...progressFillStyle,
                        }}
                      />
                    </>
                  )}
                </SeekFill>
              </div>
              <div className="flex justify-between text-[11px] text-white/40 tabular-nums">
                <span>
                  <ProgressTime store={progressStore} />
                </span>
                <span>{fmtTime(duration)}</span>
              </div>

              {}
              <div className="flex items-center justify-center gap-5 mt-6">
                <button
                  aria-label="Shuffle"
                  title="Shuffle"
                  onClick={onToggleShuffle}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors bg-transparent hover:bg-white/10 ${shuffle ? "text-white" : "text-white/40 hover:text-white/70"}`}
                >
                  <Shuffle size={16} />
                </button>
                <button
                  aria-label="Previous"
                  title="Previous"
                  onClick={onPrev}
                  className="w-12 h-12 rounded-full bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
                >
                  <SkipBack size={20} fill="currentColor" strokeWidth={0} />
                </button>
                <button
                  aria-label={playing ? "Pause" : "Play"}
                  title={playing ? "Pause" : "Play"}
                  onClick={onPlayPause}
                  className="w-16 h-16 rounded-full bg-transparent hover:bg-white/10 text-white flex items-center justify-center hover:scale-105 active:scale-95 transition-all"
                >
                  {playing ? (
                    <Pause size={22} fill="currentColor" strokeWidth={0} />
                  ) : (
                    <Play
                      size={22}
                      fill="currentColor"
                      strokeWidth={0}
                      className="ml-0.5"
                    />
                  )}
                </button>
                <button
                  aria-label="Next"
                  title="Next"
                  onClick={onNext}
                  className="w-12 h-12 rounded-full bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
                >
                  <SkipForward size={20} fill="currentColor" strokeWidth={0} />
                </button>
                <button
                  aria-label="Repeat"
                  title="Repeat"
                  onClick={onToggleRepeat}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors relative bg-transparent hover:bg-white/10 ${repeat !== "off" ? "text-white" : "text-white/40 hover:text-white/70"}`}
                >
                  {repeat === "one" ? (
                    <Repeat1 size={16} />
                  ) : (
                    <Repeat size={16} />
                  )}
                </button>
              </div>

              {}
              <div className="flex items-center gap-3 mt-5">
                <button
                  aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                  title={muted || volume === 0 ? "Unmute" : "Mute"}
                  onClick={onToggleMute}
                  className="text-white/40 hover:text-white/70 transition-colors"
                >
                  {muted || volume === 0 ? (
                    <VolumeX size={14} />
                  ) : (
                    <Volume2 size={14} />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  onChange={(e) => onVolume(parseFloat(e.target.value))}
                  className="flex-1 h-1 rounded-full cursor-pointer"
                  style={
                    {
                      accentColor: vibrantColor ?? "white",
                    } as React.CSSProperties
                  }
                />
              </div>

              {}
              <div className="flex items-center justify-center gap-4 mt-5">
                <button
                  aria-label="Sleep timer"
                  onClick={onOpenSleepTimer}
                  title={
                    sleepMinsLeft !== null
                      ? `Sleep timer — ${sleepMinsLeft}m left`
                      : "Sleep timer"
                  }
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors bg-transparent hover:bg-white/10 ${sleepMinsLeft !== null ? "text-white" : "text-white/40 hover:text-white/70"}`}
                >
                  <Timer size={16} />
                </button>

                <button
                  aria-label="Lyrics"
                  onClick={() => {
                    setLyricsOpen((o) => !o);
                    setEqOpen(false);
                  }}
                  title="Lyrics"
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors bg-transparent hover:bg-white/10 ${lyricsOpen ? "text-white" : "text-white/40 hover:text-white/70"}`}
                >
                  <Mic2 size={16} />
                </button>

                <button
                  aria-label="Equalizer"
                  onClick={() => {
                    setEqOpen((o) => !o);
                    setLyricsOpen(false);
                  }}
                  title="Equalizer"
                  className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors bg-transparent hover:bg-white/10 ${eqOpen || eq.enabled ? "text-white" : "text-white/40 hover:text-white/70"}`}
                >
                  <SlidersHorizontal size={16} />
                </button>

                <button
                  aria-label="Queue"
                  onClick={onToggleQueue}
                  title="Queue"
                  className="w-10 h-10 rounded-xl flex items-center justify-center transition-colors bg-transparent hover:bg-white/10 text-white/40 hover:text-white/70"
                >
                  <ListMusic size={16} />
                </button>
              </div>

            </div>
          </div>
        </div>

        {}
        <AnimatePresence>
          {eqOpen && (
            <motion.div
              initial={{ opacity: 0, x: 40 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 40 }}
              transition={{ type: "spring", stiffness: 340, damping: 34 }}
              className="flex flex-col min-h-0 sm:w-[420px] sm:shrink-0
                         fixed inset-0 sm:relative sm:inset-auto bg-black/85 sm:bg-transparent overflow-y-auto"
            >
              <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0 sm:px-5 sm:pt-5">
                <p className="text-[11px] font-semibold text-white/40">Equalizer</p>
                <button
                  aria-label="Close equalizer"
                  title="Close equalizer"
                  onClick={() => setEqOpen(false)}
                  className="w-8 h-8 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 min-h-0 px-5 pb-8">
                <EqualizerPanel eq={eq} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {}
        <AnimatePresence>
          {lyricsOpen && (
            <motion.div
              initial={{ opacity: 0, x: 40 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 40 }}
              transition={{ type: "spring", stiffness: 340, damping: 34 }}
              className="flex flex-col min-h-0 sm:w-[650px] sm:shrink-0
                         fixed inset-0 sm:relative sm:inset-auto bg-black/80 sm:bg-transparent"
            >
              {}
              <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0 sm:px-4 sm:pt-5">
                <p className="text-[11px] font-semibold text-white/40">
                  Lyrics
                </p>
                <button
                  aria-label="Close lyrics"
                  title="Close lyrics"
                  onClick={() => setLyricsOpen(false)}
                  className="w-8 h-8 rounded-xl bg-transparent hover:bg-white/10 text-white flex items-center justify-center transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 min-h-0 px-2 pb-6">
                <Suspense fallback={null}>
                  <LyricsPanel
                    track={track}
                    progressSource={progressStore}
                    duration={duration}
                    accentColor={vibrantColor ?? "#ffffff"}
                    className="h-full"
                    onSeek={onSeek}
                  />
                </Suspense>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {menu && (
        <TrackContextMenu
          track={track}
          x={menu.x}
          y={menu.y}
          isFav={isFav}
          onClose={() => setMenu(null)}
          onAddToPlaylist={() => onAddToPlaylist(track)}
          onToggleFav={onToggleFav}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
          onShare={copyLinkAction(track)}
          onDownload={onDownload}
        />
      )}
    </motion.div>
  );
});

// A component only because each row needs its own drag controls.
function UpNextRow({
  track,
  at,
  onSelect,
  onRemove,
  onMenu,
}: {
  track: Track;
  at: number;
  onSelect: (i: number) => void;
  onRemove: (i: number) => void;
  onMenu: (track: Track, x: number, y: number) => void;
}) {
  const controls = useDragControls();
  // motion puts touch-action: pan-x on a row that drags from anywhere, so on a
  // phone a swipe over "Up next" reordered the queue instead of scrolling it.
  // Without hover the drag starts from the grip alone.
  const [gripOnly] = useState(() => window.matchMedia("(hover: none)").matches);
  return (
    <Reorder.Item
      value={track}
      dragListener={!gripOnly}
      dragControls={controls}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(track, e.clientX, e.clientY);
      }}
      className="flex items-center gap-2.5 p-2 rounded-xl hover:bg-(--bg-1) transition-colors cursor-pointer group/qi"
    >
      <TrackArtwork track={track} size={36} />
      <div className="min-w-0 flex-1" onClick={() => onSelect(at)}>
        <p className="text-xs font-medium text-(--bright-text) truncate">
          {track.title}
        </p>
        <p className="text-[11px] text-(--text-muted) truncate">
          {track.artist}
        </p>
      </div>
      <button
        aria-label="Remove from queue"
        title="Remove from queue"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(at);
        }}
        className="w-6 h-6 rounded-xl text-(--text-muted) hover:text-(--bright-text) opacity-0 group-hover/qi:opacity-100 touch:opacity-100 transition-all flex items-center justify-center shrink-0"
      >
        <X size={11} />
      </button>
      {/* iOS sends no contextmenu on a long-press. */}
      <button
        aria-label="More"
        title="More"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(track, r.left, r.bottom);
        }}
        className="hidden touch:flex w-6 h-6 rounded-xl text-(--text-muted) hover:text-(--bright-text) items-center justify-center shrink-0"
      >
        <MoreHorizontal size={12} />
      </button>
      {/* touch:p-2 with the matching negative margin: a 13px icon is the only
          handle there, and this makes it a 29px target without moving it. */}
      <div
        onPointerDown={gripOnly ? (e) => controls.start(e) : undefined}
        className="text-(--border-2) cursor-grab active:cursor-grabbing shrink-0 opacity-0 group-hover/qi:opacity-100 touch:opacity-100 touch:p-2 touch:-m-2 touch-none transition-opacity"
      >
        <GripVertical size={13} />
      </div>
    </Reorder.Item>
  );
}

function QueuePanel({
  open,
  raised,
  queue,
  index,
  onClose,
  onSelect,
  onRemove,
  onReorder,
  onClear,
  playing,
  favIds,
  onToggleFav,
  onAddToPlaylist,
  onNavigateArtist,
  onNavigateAlbum,
  djOn,
}: {
  open: boolean;
  raised: boolean;
  queue: Track[];
  index: number;
  playing: boolean;
  onClose: () => void;
  onSelect: (i: number) => void;
  onRemove: (i: number) => void;
  onReorder: (newQueue: Track[]) => void;
  onClear: () => void;
  favIds: Set<string>;
  onToggleFav: (t: Track) => void;
  onAddToPlaylist: (t: Track) => void;
  onNavigateArtist: (id: number) => void;
  onNavigateAlbum: (id: number) => void;
  /** The DJ's songs are `auto` too, and are headed as its own. */
  djOn: boolean;
}) {
  const [menu, setMenu] = useState<{ track: Track; x: number; y: number } | null>(null);
  const onMenu = useCallback((track: Track, x: number, y: number) => setMenu({ track, x, y }), []);
  // Found again when used: autoplay or a "Not interested" can move the song
  // while its menu is open.
  const menuAt = (t: Track) => queue.findIndex((q, i) => i > index && q.id === t.id);
  const upNext = queue.slice(index + 1);
  const history = queue.slice(0, index);
  // Autoplay's songs come after the listener's own (the host adds a picked
  // song in front of them), so they are one run at the end.
  const autoAt = upNext.findIndex((t) => t.auto);
  const picked = autoAt < 0 ? upNext.length : autoAt;
  const seed = autoAt < 0 ? undefined : queue.slice(0, index + 1 + autoAt).findLast((t) => !t.auto);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          // z-30 keeps the player bar (z-40) usable over the drawer. Opened
          // from the full player (z-50) it has to clear that instead.
          className={`fixed inset-0 ${raised ? "z-[100]" : "z-30"} bg-black/40 backdrop-blur-sm`}
          onClick={onClose}
        >
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 340, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-0 bottom-0 w-full max-w-xs bg-(--bg) border-l border-(--border-4) flex flex-col"
          >
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-(--border-4) shrink-0">
              <h3 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
                <ListMusic size={14} />
                Queue
                <span className="text-xs font-normal text-(--text-muted)">
                  ({queue.length})
                </span>
              </h3>
              <div className="flex items-center gap-1">
                {queue.length > 0 && (
                  <button
                    onClick={onClear}
                    className="h-7 px-2.5 rounded-xl text-xs text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors"
                  >
                    Clear
                  </button>
                )}
                <button
                  aria-label="Close queue"
                  title="Close queue"
                  onClick={onClose}
                  className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) flex items-center justify-center transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto pb-28">
              {queue[index] && (
                <div className="px-4 pt-4 pb-2">
                  <p className="text-[10px] font-semibold uppercase text-(--text-muted) mb-2">
                    Now playing
                  </p>
                  <div className="flex items-center gap-3 p-2 rounded-xl bg-(--bg-1) border border-(--border-4)">
                    <TrackArtwork track={queue[index]} size={40} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-(--accent) truncate">
                        {queue[index].title}
                      </p>
                      <p className="text-[11px] text-(--text-muted) truncate">
                        {queue[index].artist}
                      </p>
                    </div>
                    <NowPlayingBars playing={playing} />
                  </div>
                </div>
              )}

              {upNext.length > 0 && (
                <div className="px-4 pt-3">
                  {picked > 0 && (
                    <p className="text-[10px] font-semibold uppercase text-(--text-muted) mb-2">
                      Next in queue · {picked}
                    </p>
                  )}
                  <Reorder.Group
                    axis="y"
                    values={upNext}
                    onReorder={(reordered) => {
                      const before = queue.slice(0, index + 1);
                      onReorder([...before, ...reordered]);
                    }}
                    className="flex flex-col gap-0.5"
                  >
                    {upNext.flatMap((t, i) => [
                      // Inside the group, where it moves with the first
                      // autoplay song when the list is reordered.
                      i === autoAt && (
                        <li key="autoplay" className={i > 0 ? "pt-3 mb-2" : "mb-2"}>
                          <p className="text-[10px] font-semibold uppercase text-(--text-muted)">
                            {djOn ? "DJ" : "Autoplay"}
                          </p>
                          {seed && !djOn && (
                            <p className="text-[11px] text-(--text-muted) truncate">
                              Based on {seed.title}
                            </p>
                          )}
                        </li>
                      ),
                      <UpNextRow
                        key={`${t.id}-${index + 1 + i}`}
                        track={t}
                        at={index + 1 + i}
                        onSelect={onSelect}
                        onRemove={onRemove}
                        onMenu={onMenu}
                      />,
                    ])}
                  </Reorder.Group>
                </div>
              )}

              {history.length > 0 && (
                <div className="px-4 pt-4">
                  <p className="text-[10px] font-semibold uppercase text-(--text-muted) mb-2">
                    History · {history.length}
                  </p>
                  <div className="flex flex-col gap-0.5 opacity-50">
                    {[...history]
                      .reverse()
                      .slice(0, 10)
                      .map((t, i) => {
                        const realIdx = index - 1 - i;
                        return (
                          <div
                            key={`hist-${t.id}-${i}`}
                            className="flex items-center gap-2.5 p-2 rounded-xl hover:bg-(--bg-1) hover:opacity-100 transition-all cursor-pointer"
                            onClick={() => onSelect(realIdx)}
                          >
                            <TrackArtwork track={t} size={30} />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-medium text-(--bright-text) truncate">
                                {t.title}
                              </p>
                              <p className="text-[11px] text-(--text-muted) truncate">
                                {t.artist}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {queue.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-(--text-muted)">
                  <ListMusic
                    size={28}
                    strokeWidth={1.5}
                    className="mb-3 opacity-40"
                  />
                  <p className="text-xs">Your queue is empty</p>
                </div>
              )}
            </div>
            {menu && (
              <TrackContextMenu
                track={menu.track}
                x={menu.x}
                y={menu.y}
                raised={raised}
                isFav={favIds.has(String(menu.track.id))}
                onClose={() => setMenu(null)}
                onPlay={() => {
                  const at = menuAt(menu.track);
                  if (at >= 0) onSelect(at);
                }}
                onAddToPlaylist={() => onAddToPlaylist(menu.track)}
                onToggleFav={() => onToggleFav(menu.track)}
                onNavigateArtist={onNavigateArtist}
                onNavigateAlbum={onNavigateAlbum}
                onShare={copyLinkAction(menu.track)}
                onRemove={() => {
                  const at = menuAt(menu.track);
                  if (at >= 0) onRemove(at);
                }}
                removeLabel="Remove from queue"
              />
            )}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SourceSwitcher({
  currentSource,
  onSwitch,
}: {
  currentSource: string;
  onSwitch: (source: string) => void;
}) {
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [open, setOpen] = useState(false);

  useEffect(() => {
    fetch("/api/music/source")
      .then((res) => res.json())
      .then((data) => setLatencies(data.latencies || {}))
      .catch(() => {});
  }, []);

  const handleSwitch = (source: string) => {
    onSwitch(source);
    setOpen(false);
  };

  const current = MUSIC_SOURCES.find((s) => s.id === currentSource);

  return (
    <div className="relative">
      <button
        aria-label={`Music source: ${current?.label ?? ""}`}
        title="Music source"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 px-4 h-10 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-2) transition-colors shrink-0"
      >
        <span className="flex items-center gap-2">
          {current?.icon}
          <span className="hidden sm:inline">{current?.label}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-(--text-muted) transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-40"
              onClick={() => setOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: -4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -4 }}
              className="absolute top-full mt-2 right-0 z-50 w-52 rounded-xl bg-(--bg-1) border border-(--border-3) shadow-2xl p-1.5 flex flex-col gap-1"
            >
              <div className="flex flex-col gap-1">
                {MUSIC_SOURCES.map((source) => (
                  <button
                    key={source.id}
                    onClick={() => handleSwitch(source.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-colors ${
                      currentSource === source.id
                        ? "bg-(--accent)/10 text-(--accent)"
                        : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2)"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>{source.icon}</span>
                      <span>{source.label}</span>
                    </span>
                    {latencies[source.id] && (
                      <span className="text-[10px] text-(--text-muted)">
                        {latencies[source.id]}ms
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <button
                onClick={async () => {
                  await fetch("/api/music/ping", { method: "POST" });
                  const res = await fetch("/api/music/source");
                  const data = await res.json();
                  setLatencies(data.latencies || {});
                }}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors border-t border-(--border-4) pt-2 mt-1"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Test all</span>
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

const PlayerBar = memo(function PlayerBar({
  track,
  playing,
  progressStore,
  duration,
  volume,
  muted,
  onPlayPause,
  onPrev,
  onNext,
  onSeek,
  onVolume,
  onToggleMute,
  onToggleQueue,
  queueOpen,
  shuffle,
  onToggleShuffle,
  repeat,
  onToggleRepeat,
  isFav,
  onToggleFav,
  onExpand,
  onDownload,
  sleepMinsLeft,
  loading,
  onAddToPlaylist,
  onNavigateArtist,
  onNavigateAlbum,
  dj,
  onStopDj,
}: {
  track: Track | null;
  playing: boolean;
  loading?: boolean;
  onAddToPlaylist: (t: Track) => void;
  onNavigateArtist: (id: number) => void;
  onNavigateAlbum: (id: number) => void;
  /** Absent without the shell's player. */
  dj?: MusicDjState;
  onStopDj?: () => void;
  progressStore: ProgressStore;
  duration: number;
  volume: number;
  muted: boolean;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (s: number) => void;
  onVolume: (v: number) => void;
  onToggleMute: () => void;
  onToggleQueue: () => void;
  queueOpen: boolean;
  shuffle: boolean;
  onToggleShuffle: () => void;
  repeat: "off" | "all" | "one";
  onToggleRepeat: () => void;
  isFav: boolean;
  onToggleFav: () => void;
  onExpand: () => void;
  onDownload: () => void;
  sleepMinsLeft: number | null;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [dragPct, setDragPct] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const getPct = (e: React.MouseEvent) => {
    const el = barRef.current;
    if (!el) return 0;
    return Math.min(
      1,
      Math.max(
        0,
        (e.clientX - el.getBoundingClientRect().left) / el.offsetWidth,
      ),
    );
  };

  return (
    <motion.div
      initial={{ y: 80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ type: "spring", stiffness: 350, damping: 30, delay: 0.1 }}
      className="fixed bottom-0 left-0 right-0 z-40"
    >
      <div className="bg-(--bg-1)/95 backdrop-blur-2xl border-t border-(--border-4)">
        <div
          ref={barRef}
          className="h-0.75 bg-(--bg-3) cursor-pointer relative group/seek touch-none"
          // Same pointer-capture scrub as the full player's bar, for the same
          // reason: no mousemove from a finger, and a 3px strip to stay inside.
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            setDragPct(getPct(e));
          }}
          onPointerMove={(e) => {
            if (dragging) setDragPct(getPct(e));
          }}
          onPointerUp={(e) => {
            if (dragging && duration) onSeek(getPct(e) * duration);
            setDragging(false);
          }}
          onPointerCancel={() => {
            if (dragging) setDragging(false);
          }}
        >
          <div className="hidden touch:block absolute inset-x-0 -inset-y-2.5" />
          <SeekFill
            store={progressStore}
            duration={duration}
            dragPct={dragging ? dragPct : null}
          >
            {(pct) => (
              <div
                // No transition: the position arrives four times a second,
                // and easing each step was a layout on every frame of a track.
                className="absolute inset-y-0 left-0 bg-(--accent)"
                style={{ width: `${pct * 100}%` }}
              />
            )}
          </SeekFill>
        </div>

        <div className="flex items-center gap-3 px-4 sm:px-6 py-2.5 w-full">
          <div
            className="flex items-center gap-3 flex-1 min-w-0"
            onContextMenu={(e) => {
              if (!track) return;
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY });
            }}
          >
            {track ? (
              <>
                <button
                  aria-label="Open player"
                  title="Open player"
                  onClick={onExpand}
                  className="shrink-0 hover:scale-105 transition-transform"
                >
                  <TrackArtwork track={track} size={44} />
                </button>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={onExpand}
                    className="block max-w-full truncate text-left text-sm font-semibold text-(--bright-text) hover:underline leading-tight"
                  >
                    {track.title}
                  </button>
                  {dj?.on ? (
                    <div
                      title={dj.line ?? undefined}
                      className="flex items-center gap-1.5 min-w-0 text-xs text-(--text-muted) mt-0.5"
                    >
                      <span className={`${ACCENT_TAG} shrink-0`}>DJ</span>
                      {dj.line ? (
                        <button
                          type="button"
                          onClick={onExpand}
                          className="truncate text-left hover:text-(--bright-text) transition-colors"
                        >
                          {dj.line}
                        </button>
                      ) : (
                        <span className="truncate">
                          <TrackLink track={track} kind="artist" onNavigate={onNavigateArtist} />
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="text-xs text-(--text-muted) truncate mt-0.5">
                      <TrackLink track={track} kind="artist" onNavigate={onNavigateArtist} />
                    </div>
                  )}
                </div>
                {dj?.on && onStopDj && (
                  <button
                    aria-label="Stop DJ"
                    title="Stop DJ"
                    onClick={onStopDj}
                    className="w-8 h-8 flex items-center justify-center rounded-xl shrink-0 text-(--text-muted) hover:text-(--bright-text) transition-colors"
                  >
                    <CircleStop size={16} />
                  </button>
                )}
                {/* The menu the cover and title give a right-click, for a
                    phone, where iOS sends no contextmenu on a long-press. */}
                <button
                  aria-label="More"
                  title="More"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({ x: r.left, y: r.top });
                  }}
                  className="hidden touch:flex w-8 h-8 items-center justify-center rounded-xl shrink-0 text-(--text-muted) hover:text-(--bright-text) transition-colors"
                >
                  <MoreHorizontal size={16} />
                </button>
                <button
                  aria-label={isFav ? "Unlike" : "Like"}
                  title={isFav ? "Unlike" : "Like"}
                  onClick={onToggleFav}
                  className={`hidden sm:flex w-8 h-8 items-center justify-center rounded-xl transition-colors ${isFav ? "text-(--accent)" : "text-(--text-muted) hover:text-(--bright-text)"}`}
                >
                  <Heart
                    size={14}
                    fill={isFav ? "currentColor" : "none"}
                    strokeWidth={2}
                  />
                </button>
              </>
            ) : (
              <div className="text-xs text-(--text-muted)">Nothing playing</div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              aria-label="Shuffle"
              title="Shuffle"
              onClick={onToggleShuffle}
              className={`hidden sm:flex w-8 h-8 items-center justify-center rounded-xl transition-colors ${shuffle ? "text-(--accent)" : "text-(--text-muted) hover:text-(--bright-text)"}`}
            >
              <Shuffle size={13} />
            </button>
            <button
              aria-label="Previous"
              title="Previous"
              onClick={onPrev}
              disabled={!track}
              className="w-8 h-8 flex items-center justify-center rounded-xl text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              <SkipBack size={16} fill="currentColor" strokeWidth={0} />
            </button>
            <button
              aria-label={playing ? "Pause" : "Play"}
              title={playing ? "Pause" : "Play"}
              onClick={onPlayPause}
              disabled={!track || loading}
              className="w-10 h-10 flex items-center justify-center rounded-full bg-(--bright-text) text-(--bg) hover:scale-105 active:scale-95 disabled:opacity-50 disabled:pointer-events-none transition-transform mx-0.5"
            >
              {loading ? (
                <Loader2 size={16} className="animate-spin" />
              ) : playing ? (
                <Pause size={16} fill="currentColor" strokeWidth={0} />
              ) : (
                <Play
                  size={16}
                  fill="currentColor"
                  strokeWidth={0}
                  className="ml-0.5"
                />
              )}
            </button>
            <button
              aria-label="Next"
              title="Next"
              onClick={onNext}
              disabled={!track}
              className="w-8 h-8 flex items-center justify-center rounded-xl text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              <SkipForward size={16} fill="currentColor" strokeWidth={0} />
            </button>
            <button
              aria-label="Repeat"
              title="Repeat"
              onClick={onToggleRepeat}
              className={`hidden sm:flex w-8 h-8 items-center justify-center rounded-xl transition-colors relative ${repeat !== "off" ? "text-(--accent)" : "text-(--text-muted) hover:text-(--bright-text)"}`}
            >
              {repeat === "one" ? <Repeat1 size={13} /> : <Repeat size={13} />}
              {repeat !== "off" && (
                <span className="absolute inset-0 rounded-xl border border-current opacity-50"></span>
              )}
            </button>
            <button
              aria-label="Download" style={{ display: "none" }}
              title="Download"
              onClick={onDownload}
              disabled={!track}
              className="hidden sm:flex w-8 h-8 items-center justify-center rounded-xl text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              <Download size={13} />
            </button>
            {/* The cluster below is hidden under md, and it held the only
                on-screen way to open the queue. */}
            <button
              aria-label="Queue"
              title="Queue"
              onClick={onToggleQueue}
              className={`md:hidden w-8 h-8 flex items-center justify-center rounded-xl transition-colors ${queueOpen ? "text-(--accent) bg-(--accent)/10" : "text-(--text-muted) hover:text-(--bright-text)"}`}
            >
              <ListMusic size={16} />
            </button>
          </div>

          <div className="hidden md:flex items-center gap-1.5 flex-1 justify-end min-w-0">
            {sleepMinsLeft !== null && (
              <div className="flex items-center gap-1 text-[10px] text-(--accent) mr-1">
                <Timer size={10} />
                {sleepMinsLeft}m
              </div>
            )}
            <span className="text-[11px] text-(--text-muted) tabular-nums shrink-0">
              <ProgressTime store={progressStore} /> / {fmtTime(duration)}
            </span>
            <button
              aria-label="Queue"
              title="Queue"
              onClick={onToggleQueue}
              className={`w-8 h-8 flex items-center justify-center rounded-xl transition-colors ${queueOpen ? "text-(--accent) bg-(--accent)/10" : "text-(--text-muted) hover:text-(--bright-text)"}`}
            >
              <ListMusic size={13} />
            </button>
            <button
              aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
              title={muted || volume === 0 ? "Unmute" : "Mute"}
              onClick={onToggleMute}
              className="w-8 h-8 flex items-center justify-center rounded-xl text-(--text-muted) hover:text-(--bright-text) transition-colors"
            >
              {muted || volume === 0 ? (
                <VolumeX size={13} />
              ) : (
                <Volume2 size={13} />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => onVolume(parseFloat(e.target.value))}
              className="w-20 h-1 rounded-xl accent-(--accent) cursor-pointer"
            />
          </div>
        </div>
      </div>
      {menu && track && (
        <TrackContextMenu
          track={track}
          x={menu.x}
          y={menu.y}
          isFav={isFav}
          onClose={() => setMenu(null)}
          onAddToPlaylist={() => onAddToPlaylist(track)}
          onToggleFav={onToggleFav}
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
          onShare={copyLinkAction(track)}
          onDownload={onDownload}
        />
      )}
    </motion.div>
  );
});

// memo: the sidebar renders one per playlist inside Music()'s own JSX, so
// without it every Music render rebuilt the covers of the whole library.
const PlaylistCover = memo(function PlaylistCover({
  tracks,
  size = "md",
}: {
  tracks: Track[];
  size?: "sm" | "md" | "lg";
}) {
  // artworkUrl(), like every other cover: raw provider URLs 429 in a grid,
  // and the proxy keeps them on the live API origin on the CDN build. Stops at
  // four; mapping every track of a 300-song playlist just to keep the first
  // four built ~300 URLs per render.
  const arts: string[] = [];
  for (const t of tracks) {
    if (arts.length === 4) break;
    if (t.artwork) arts.push(artworkUrl(t.artwork));
  }
  const dim =
    size === "lg"
      ? "w-44 h-44 sm:w-52 sm:h-52"
      : size === "sm"
        ? "w-10 h-10"
        : "w-full aspect-square";

  if (arts.length === 0) {
    return (
      <div
        className={`${dim} rounded-xl bg-(--bg-2) border border-(--border-4) flex items-center justify-center text-(--text-muted)`}
      >
        <ListMusic
          size={size === "lg" ? 48 : size === "sm" ? 16 : 28}
          strokeWidth={1.5}
        />
      </div>
    );
  }
  if (arts.length === 1) {
    return (
      <div
        className={`${dim} rounded-xl overflow-hidden bg-(--bg-2) border border-(--border-4)`}
      >
        <img src={arts[0]} decoding="async" loading="lazy" alt="" className="w-full h-full object-cover" />
      </div>
    );
  }
  const filled = [...arts, ...arts].slice(0, 4);
  return (
    <div
      className={`${dim} rounded-xl overflow-hidden grid grid-cols-2 gap-px bg-(--border-4) border border-(--border-4)`}
    >
      {filled.map((a, i) => (
        <img
          key={i}
          src={a}
          alt=""
          loading="lazy"
          className="w-full h-full object-cover"
        />
      ))}
    </div>
  );
});

const PlaylistCard = memo(function PlaylistCard({
  playlist,
  onOpen,
}: {
  playlist: Playlist;
  onOpen: (id: string) => void;
}) {
  return (
    <motion.button
      whileHover={{ y: -4 }}
      transition={{ type: "spring", stiffness: 400, damping: 28 }}
      onClick={() => onOpen(playlist.id)}
      className="group relative w-full cursor-pointer text-left"
    >
      <div className="relative">
        <PlaylistCover tracks={playlist.tracks} />
        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity rounded-xl" />
        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
          <div className="w-11 h-11 rounded-full bg-(--accent) flex items-center justify-center shadow-lg">
            <Play
              size={14}
              fill="currentColor"
              strokeWidth={0}
              className="text-white ml-0.5"
            />
          </div>
        </div>
      </div>
      <div className="mt-2.5 px-0.5">
        <p className="text-sm font-medium text-(--bright-text) truncate">
          {playlist.name}
        </p>
        <p className="text-xs text-(--text-muted) truncate mt-0.5">
          {playlist.tracks.length}{" "}
          {playlist.tracks.length === 1 ? "track" : "tracks"}
        </p>
      </div>
    </motion.button>
  );
});

function Modal({
  onClose,
  children,
}: {
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // No client rects means this tab is display:none behind another one,
      // and Escape belongs to whatever is on screen.
      if (e.key === "Escape" && ref.current?.getClientRects().length) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.12 }}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 10, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.97 }}
        transition={{ duration: 0.16 }}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-sm rounded-xl bg-(--bg-1) border border-(--border-3) shadow-2xl shadow-black/50"
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

const PLAYLIST_NAME_MAX = 60;

// promptDialog's input has no maxLength, so the cap the old inline form put on
// typing is applied to the answer. The server does not limit names itself.
async function askPlaylistName(title: string, confirmText: string, defaultValue?: string) {
  const name = await promptDialog({
    title,
    placeholder: "Playlist name",
    defaultValue,
    confirmText,
    required: true,
  });
  return name?.trim().slice(0, PLAYLIST_NAME_MAX) || null;
}

function AddToPlaylistModal({
  track,
  playlists,
  onClose,
  onAdd,
  onCreateNew,
}: {
  track: Track;
  playlists: Playlist[];
  onClose: () => void;
  onAdd: (playlistId: string) => void;
  onCreateNew: () => void;
}) {
  return (
    <Modal onClose={onClose}>
      <div className="flex items-center justify-between px-4 pt-4 pb-3 border-b border-(--border-4)">
        <div className="flex items-center gap-3 min-w-0">
          <TrackArtwork track={track} size={36} />
          <div className="min-w-0">
            <p className="text-xs text-(--text-muted)">Add to playlist</p>
            <p className="text-sm font-semibold text-(--bright-text) truncate">
              {track.title}
            </p>
          </div>
        </div>
        <button
          aria-label="Close"
          title="Close"
          onClick={onClose}
          className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) flex items-center justify-center shrink-0"
        >
          <X size={13} />
        </button>
      </div>
      <div className="max-h-72 overflow-y-auto p-2">
        <button
          onClick={onCreateNew}
          className="w-full flex items-center gap-3 p-2.5 rounded-xl hover:bg-(--bg-2) transition-colors text-left"
        >
          <div className="w-9 h-9 rounded-xl bg-(--accent)/15 border border-(--accent)/25 flex items-center justify-center text-(--accent) shrink-0">
            <Plus size={14} strokeWidth={2.5} />
          </div>
          <div>
            <p className="text-xs font-semibold text-(--bright-text)">
              New playlist
            </p>
            <p className="text-[11px] text-(--text-muted)">Create and add</p>
          </div>
        </button>
        {playlists.map((pl) => {
          const has = pl.tracks.some((t) => t.id === track.id);
          return (
            <button
              key={pl.id}
              onClick={() => onAdd(pl.id)}
              disabled={has}
              className={`w-full flex items-center gap-3 p-2 rounded-xl transition-colors text-left ${has ? "opacity-50 pointer-events-none" : "hover:bg-(--bg-2)"}`}
            >
              <PlaylistCover tracks={pl.tracks} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-(--bright-text) truncate">
                  {pl.name}
                </p>
                <p className="text-[11px] text-(--text-muted)">
                  {pl.tracks.length} tracks
                </p>
              </div>
              {has && <Check size={13} className="text-(--accent) shrink-0" />}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

interface DiscoverRow {
  id: string;
  name: string;
  trackCount: number;
  cover: string | null;
  updatedAt: string;
  owner: { id: string; username: string; display: string; pfp: string } | null;
}

function DiscoverPlaylistsModal({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<DiscoverRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setRows(null);
      return;
    }
    setLoading(true);
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/playlists/search?q=${encodeURIComponent(query)}`, {
        signal: ctrl.signal,
      })
        .then((r) => (r.ok ? r.json() : []))
        .then((d: DiscoverRow[]) => setRows(Array.isArray(d) ? d : []))
        .catch(() => {})
        .finally(() => setLoading(false));
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  return (
    <Modal onClose={onClose}>
      <div className="p-5 w-[32rem] max-w-full">
        <p className="text-sm font-semibold text-(--bright-text) mb-1">
          Discover playlists
        </p>
        <p className="text-xs text-(--text-muted) mb-3">
          Search by playlist name or by the person who made it.
        </p>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Bangers, chill, @someone…"
          className="mb-3 w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) outline-none focus:border-(--accent)"
        />
        <div className="max-h-96 overflow-y-auto -mx-1 px-1">
          {loading && (
            <p className="py-8 text-center text-xs text-(--text-muted)">
              Searching…
            </p>
          )}
          {!loading && rows && rows.length === 0 && (
            <p className="py-8 text-center text-xs text-(--text-muted)">
              No public playlists match that yet.
            </p>
          )}
          {!loading && rows && rows.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {rows.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => {
                    window.__flameNavigate?.(
                      `flame://music?playlist=${pl.id}`,
                    );
                    onClose();
                  }}
                  className="flex items-center gap-3 rounded-xl p-2 text-left hover:bg-(--bg-2)"
                >
                  <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-(--bg-3) flex items-center justify-center">
                    {pl.cover ? (
                      <img
                        src={artworkUrl(pl.cover)}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <ListMusic size={16} className="text-(--text-muted)" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-(--bright-text)">
                      {pl.name}
                    </p>
                    <p className="truncate text-xs text-(--text-muted)">
                      {pl.trackCount} track{pl.trackCount === 1 ? "" : "s"}
                      {pl.owner ? ` · @${pl.owner.username}` : ""}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function ShareCollaboratorsModal({
  playlist,
  onClose,
  onAdd,
  onRemove,
  onTogglePublic,
  isOwner,
}: {
  playlist: Playlist;
  onClose: () => void;
  onAdd: (username: string) => Promise<boolean>;
  onRemove: (userId: string) => void;
  onTogglePublic?: (v: boolean) => void;
  isOwner: boolean;
}) {
  const [username, setUsername] = useState("");
  const [submitting, setSubmitting] = useState(false);

  return (
    <Modal onClose={onClose}>
      <div className="p-5">
        <p className="text-sm font-semibold text-(--bright-text) mb-1">
          Share "{playlist.name}"
        </p>
        <p className="text-xs text-(--text-muted) mb-4">
          Collaborators can add and remove tracks from this playlist.
        </p>

        {isOwner && onTogglePublic && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-(--bright-text)">
                Public playlist
              </p>
              <p className="text-xs text-(--text-muted) mt-0.5">
                Anyone can find and open it. Shows on your profile.
              </p>
            </div>
            <button
              title="Toggle public"
              type="button"
              onClick={() => onTogglePublic(!playlist.isPublic)}
              className={`shrink-0 h-6 w-10 rounded-full transition-colors ${
                playlist.isPublic ? "bg-(--accent)" : "bg-(--bg-3)"
              }`}
              aria-label="Toggle public"
            >
              <span
                className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                  playlist.isPublic ? "translate-x-[18px]" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!username.trim() || submitting) return;
            setSubmitting(true);
            const ok = await onAdd(username.trim());
            setSubmitting(false);
            if (ok) setUsername("");
          }}
          className="flex gap-2 mb-4"
        >
          <input
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            className="flex-1 h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) outline-none focus:border-(--accent)"
          />
          <button
            type="submit"
            disabled={!username.trim() || submitting}
            className="h-9 px-4 rounded-xl bg-(--accent) text-black text-sm font-medium disabled:opacity-50 disabled:pointer-events-none hover:opacity-90 transition-opacity"
          >
            Add
          </button>
        </form>

        {playlist.collaborators && playlist.collaborators.length > 0 ? (
          <div className="flex flex-col gap-1 max-h-56 overflow-y-auto">
            {playlist.collaborators.map((c) => (
              <div
                key={c.id}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded-xl hover:bg-(--bg-2) transition-colors"
              >
                <img
                  src={mediaUrl(c.pfp)}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  className="w-7 h-7 rounded-full object-cover shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-(--bright-text) truncate">{c.display}</p>
                  <p className="text-xs text-(--text-muted) truncate">@{c.username}</p>
                </div>
                <button
                  aria-label="Remove"
                  onClick={() => onRemove(c.id)}
                  className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-rose-400 hover:bg-rose-500/10 flex items-center justify-center transition-colors shrink-0"
                  title="Remove"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-(--text-muted) text-center py-4">
            No collaborators yet.
          </p>
        )}
      </div>
    </Modal>
  );
}

/** One row of an import file, before it's been matched to a real Track. */
interface ImportStub {
  title: string;
  artists: string[];
  album: string;
  id: number;
  duration: number | null;
  explicit: boolean;
}

/** Casefold, strip accents and punctuation, collapse whitespace. */
function normalizeForMatch(s: string) {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Exporters decorate titles in ways the music sources usually don't:
// "Kiss Me More (feat. SZA)", "Smooth Criminal - 2012 Remaster",
// "Dancin - Krono Remix". Comparing those literally against a search result
// misses a match that is plainly the same recording, so strip the decoration
// before comparing. The undecorated title is only ever used for *comparison* —
// the track that ends up in the playlist keeps whatever the source called it.
function coreTitle(s: string) {
  const stripped = s
    .replace(
      /\s*[([][^)\]]*\b(feat|ft|featuring|with|remaster(ed)?|version|edit|mix|remix|deluxe|mono|stereo|bonus|explicit|clean)\b[^)\]]*[)\]]/gi,
      "",
    )
    .replace(
      /\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|remix|radio|single|mono|stereo|live|sped up)\b.*$/i,
      "",
    );
  return normalizeForMatch(stripped || s);
}

/**
 * How well a search result matches what the import file asked for.
 *
 * Returns 0 when the result is not credibly the same song. The caller treats
 * anything at or above MATCH_THRESHOLD as good enough to keep; below that the
 * row is reported as unmatched rather than silently filling the playlist with
 * whatever the search happened to rank first.
 */
function scoreMatch(candidate: Track, stub: ImportStub) {
  const wantTitle = coreTitle(stub.title);
  const gotTitle = coreTitle(candidate.title);
  if (!wantTitle || !gotTitle) return 0;

  let score = 0;
  if (gotTitle === wantTitle) score += 4;
  else if (gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle)) score += 2;
  else return 0; // Different song entirely — no amount of artist overlap saves it.

  // Any of the credited artists appearing is enough; sources disagree wildly
  // about whether features belong in the artist field or the title.
  const gotArtist = normalizeForMatch(candidate.artist);
  if (stub.artists.some((a) => gotArtist.includes(normalizeForMatch(a)))) {
    score += 3;
  }

  if (stub.album && candidate.album) {
    const wantAlbum = normalizeForMatch(stub.album);
    const gotAlbum = normalizeForMatch(candidate.album);
    if (wantAlbum === gotAlbum) score += 2;
    else if (gotAlbum.includes(wantAlbum) || wantAlbum.includes(gotAlbum)) score += 1;
  }

  return score;
}

// An exact title plus a credited artist scores 7; a partial title plus artist
// scores 5. A title match with no artist agreement scores at most 6 but is
// usually 2-4, so this keeps covers and same-named songs by other artists out.
const MATCH_THRESHOLD = 5;

// Resolving is one search request per row, and these files run to hundreds of
// rows. Serially that is a multi-minute wait; this keeps a few in flight
// without turning an import into a burst the backend has to absorb.
const IMPORT_CONCURRENCY = 4;

function ImportPlaylistModal({
  onClose,
  onImport,
}: {
  onClose: () => void;
  onImport: (name: string, tracks: Track[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<"idle" | "resolving" | "done" | "error">(
    "idle",
  );
  const [statusMsg, setStatusMsg] = useState("");
  const [resolved, setResolved] = useState(0);
  const [total, setTotal] = useState(0);
  const [importedName, setImportedName] = useState("");

  const parseJson = (raw: string) => {
    try {
      const data = JSON.parse(raw);

      // Monochrome wraps its rows in {playlist, tracks}; Spotify exporters
      // typically hand back a bare array, and a few use {items}. Accept all
      // three rather than making people reshape the file by hand.
      const rows: unknown[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.tracks)
          ? data.tracks
          : Array.isArray(data?.items)
            ? data.items
            : [];
      if (rows.length === 0) return null;

      const stubs = rows
        .map((row): ImportStub => {
          const t = (row ?? {}) as Record<string, unknown>;
          // Spotify exports credit every artist as an array; other tools use a
          // single comma- or ampersand-joined string.
          const rawArtist = t.artist ?? t.artists ?? t.artist_name ?? "";
          const artists = (
            Array.isArray(rawArtist)
              ? rawArtist.map((a) =>
                  typeof a === "string" ? a : String((a as any)?.name ?? ""),
                )
              : String(rawArtist).split(/,|;|\s+&\s+|\sfeat\.?\s/i)
          )
            .map((a) => a.trim())
            .filter(Boolean);

          const album = t.album ?? t.album_name ?? "";
          return {
            title: String(t.title ?? t.name ?? t.track ?? "").trim(),
            artists,
            album: String(
              typeof album === "object" && album
                ? ((album as any).name ?? "")
                : album,
            ).trim(),
            id: Number(t.id) || 0,
            duration:
              typeof t.duration === "number" ? (t.duration as number) : null,
            explicit: t.explicit === true,
          };
        })
        .filter((s) => s.title);

      if (stubs.length === 0) return null;
      return {
        name: data?.playlist?.name || data?.name || "Imported Playlist",
        stubs,
      };
    } catch {
      return null;
    }
  };

  const parseCsv = (raw: string) => {
    try {
      const lines = raw.trim().split("\n");
      if (lines.length < 2) return null;
      const header = lines[0]
        .split(",")
        .map((h) => h.trim().toLowerCase().replace(/"/g, ""));
      const ti = header.findIndex((h) => h.includes("title") || h === "name");
      const ai = header.findIndex((h) => h.includes("artist"));
      const bi = header.findIndex((h) => h.includes("album"));
      if (ti === -1 || ai === -1) return null;
      const stubs = lines
        .slice(1)
        .map((line): ImportStub => {
          const cols = line
            .split(",")
            .map((c) => c.trim().replace(/^"|"$/g, ""));
          return {
            title: cols[ti] || "",
            artists: (cols[ai] || "")
              .split(/,|;|\s+&\s+/)
              .map((a) => a.trim())
              .filter(Boolean),
            album: bi === -1 ? "" : cols[bi] || "",
            id: 0,
            duration: null,
            explicit: false,
          };
        })
        .filter((s) => s.title);
      if (stubs.length === 0) return null;
      return { name: "Imported Playlist", stubs };
    } catch {
      return null;
    }
  };

  const handleFile = async (file: File) => {
    setPhase("resolving");
    setStatusMsg("Reading file…");
    const raw = await file.text();
    const parsed = file.name.endsWith(".json") ? parseJson(raw) : parseCsv(raw);
    if (!parsed || parsed.stubs.length === 0) {
      setPhase("error");
      setStatusMsg("Couldn't parse the file.");
      return;
    }
    setImportedName(parsed.name);
    setTotal(parsed.stubs.length);
    setResolved(0);
    setStatusMsg(`Matching ${parsed.stubs.length} tracks…`);

    const resolveStub = async (stub: ImportStub): Promise<Track | null> => {
      const primary = stub.artists[0] ?? "";
      // The decorated title ("... - 2012 Remaster") is often what the source
      // calls it too, so try it first and fall back to the plain one rather
      // than throwing away a query that might be the better of the two.
      const queries = [`${stub.title} ${primary}`.trim()];
      const plain = `${coreTitle(stub.title)} ${primary}`.trim();
      if (normalizeForMatch(queries[0]) !== normalizeForMatch(plain))
        queries.push(plain);

      let best: Track | null = null;
      let bestScore = 0;
      for (const q of queries) {
        let results: Track[] = [];
        try {
          results = await searchTracks(q, 8);
        } catch {
          continue;
        }
        for (const r of results) {
          const score = scoreMatch(r, stub);
          if (score > bestScore) {
            best = r;
            bestScore = score;
          }
        }
        // An exact title with the artist agreeing is as good as this gets;
        // there's nothing a second query could improve on.
        if (bestScore >= 7) break;
      }
      return bestScore >= MATCH_THRESHOLD ? best : null;
    };

    // Keep the playlist in the file's order even though resolution is
    // concurrent and finishes out of order.
    const matched: (Track | null)[] = new Array(parsed.stubs.length).fill(null);
    let cursor = 0;
    const worker = async () => {
      for (;;) {
        const i = cursor++;
        if (i >= parsed.stubs.length) return;
        matched[i] = await resolveStub(parsed.stubs[i]);
        setResolved((r) => r + 1);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(IMPORT_CONCURRENCY, parsed.stubs.length) }, worker),
    );

    const tracks = matched.filter((t): t is Track => t !== null);
    if (tracks.length === 0) {
      setPhase("error");
      setStatusMsg("No tracks could be matched.");
      return;
    }
    const missed = parsed.stubs.length - tracks.length;
    setPhase("done");
    setStatusMsg(
      missed === 0
        ? `Matched all ${tracks.length} tracks.`
        : `Matched ${tracks.length} of ${parsed.stubs.length} tracks — ${missed} couldn't be found.`,
    );
    onImport(parsed.name, tracks);
  };

  return (
    <Modal onClose={phase === "resolving" ? () => {} : onClose}>
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-(--bright-text)">
            Import playlist
          </h3>
          <button
            aria-label="Close"
            title="Close"
            onClick={onClose}
            className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) flex items-center justify-center"
          >
            <X size={13} />
          </button>
        </div>

        {phase === "idle" && (
          <>
            <p className="text-xs text-(--text-muted) mb-4 leading-relaxed">
              Import from a <span className="text-(--bright-text)">.json</span>{" "}
              (Spotify export or Monochrome format) or{" "}
              <span className="text-(--bright-text)">.csv</span>. Each entry
              needs a{" "}
              <code className="bg-(--bg-3) px-1 rounded-md">title</code> and{" "}
              <code className="bg-(--bg-3) px-1 rounded-md">artist</code>;{" "}
              <code className="bg-(--bg-3) px-1 rounded-md">album</code> improves
              matching.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFile(f);
              }}
            />
            <button
              onClick={() => fileRef.current?.click()}
              className="w-full h-20 rounded-xl border-2 border-dashed border-(--border-3) hover:border-(--accent)/40 hover:bg-(--accent)/5 text-(--text-muted) hover:text-(--accent) transition-colors flex flex-col items-center justify-center gap-2"
            >
              <ListPlus size={18} />
              <span className="text-xs">Choose file</span>
            </button>
            <button
              onClick={onClose}
              className="w-full mt-3 h-9 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm font-medium text-(--text) hover:text-(--bright-text) transition-colors"
            >
              Cancel
            </button>
          </>
        )}

        {phase === "resolving" && (
          <div className="py-2">
            <p className="text-xs text-(--text-muted) mb-3">{statusMsg}</p>
            <div className="w-full h-1.5 rounded-xl bg-(--bg-3) overflow-hidden">
              <motion.div
                className="h-full bg-(--accent) rounded-xl"
                animate={{
                  width: total > 0 ? `${(resolved / total) * 100}%` : "0%",
                }}
                transition={{ duration: 0.2 }}
              />
            </div>
            <p className="text-[11px] text-(--text-muted) mt-2 tabular-nums">
              {resolved} / {total}
            </p>
          </div>
        )}

        {(phase === "done" || phase === "error") && (
          <div className="py-2">
            <div
              className={`flex items-center gap-2 mb-3 ${phase === "error" ? "text-rose-400" : "text-(--accent)"}`}
            >
              {phase === "done" ? <Check size={14} /> : <X size={14} />}
              <p className="text-xs font-medium">{statusMsg}</p>
            </div>
            {phase === "done" && (
              <p className="text-[11px] text-(--text-muted)">
                "<span className="text-(--bright-text)">{importedName}</span>"
                added to your library.
              </p>
            )}
            <button
              onClick={onClose}
              className="w-full mt-4 h-9 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm font-medium text-(--text) hover:text-(--bright-text) transition-colors"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

function PlaylistDetail({
  playlist,
  current,
  playing,
  onBack,
  onPlay,
  onPlayShuffled,
  onRemove,
  onRename,
  onDelete,
  onAddToPlaylist,
  onAddToQueue,
  onPlayNext,
  isOwner,
  onShare,
  onNavigateAlbum,
  onNavigateArtist,
}: {
  playlist: Playlist;
  current: Track | null;
  playing: boolean;
  onBack: () => void;
  onPlay: (track: Track, list: Track[]) => void;
  onPlayShuffled: (list: Track[]) => void;
  onRemove: (trackId: number) => void;
  onRename: () => void;
  onDelete: () => void;
  onAddToPlaylist: (t: Track) => void;
  onAddToQueue: (t: Track) => void;
  onPlayNext: (t: Track) => void;
  isOwner: boolean;
  onShare: () => void;
  onNavigateAlbum: (id: number) => void;
  onNavigateArtist: (id: number) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [rowMenu, setRowMenu] = useState<{ track: Track; x: number; y: number } | null>(null);
  const totalSec = useMemo(
    () => playlist.tracks.reduce((s, t) => s + (t.duration || 0), 0),
    [playlist.tracks],
  );
  const totalLabel = useMemo(() => {
    const m = Math.floor(totalSec / 60);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }, [totalSec]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.18 }}
    >
      <button
        onClick={onBack}
        className="flex items-center gap-1.5 text-xs text-(--text-muted) hover:text-(--bright-text) transition-colors mb-6"
      >
        <ArrowLeft size={12} /> Library
      </button>

      <div className="flex flex-col sm:flex-row gap-6 mb-8 items-center">
        <div className="shrink-0 self-center sm:self-auto">
          <PlaylistCover tracks={playlist.tracks} size="lg" />
        </div>
        <div className="flex-1 min-w-0 flex flex-col justify-end">
          <h1 className="text-3xl sm:text-4xl font-bold text-(--bright-text) tracking-tight wrap-break-word mb-2">
            {playlist.name}
          </h1>
          <p className="text-xs text-(--text-muted) mb-5">
            {playlist.tracks.length}{" "}
            {playlist.tracks.length === 1 ? "track" : "tracks"}
            {playlist.tracks.length > 0 && (
              <>
                <span className="mx-1.5">·</span>
                {totalLabel}
              </>
            )}
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() =>
                playlist.tracks[0] &&
                onPlay(playlist.tracks[0], playlist.tracks)
              }
              disabled={playlist.tracks.length === 0}
              className="h-10 px-5 rounded-xl bg-(--accent) text-black text-sm font-semibold flex items-center gap-2 hover:opacity-90 disabled:opacity-50 disabled:pointer-events-none transition-opacity"
            >
              <Play size={14} fill="currentColor" strokeWidth={0} /> Play
            </button>
            <button
              onClick={() => onPlayShuffled(playlist.tracks)}
              disabled={playlist.tracks.length === 0}
              className="h-10 px-4 rounded-xl bg-(--bg-2) border border-(--border-4) text-(--bright-text) text-sm font-medium flex items-center gap-2 hover:bg-(--bg-3) disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              <Shuffle size={13} /> Shuffle
            </button>
            <button style={{ display: "none" }}
              onClick={async () => {
                setDownloading(true);
                // finally: a failed fetch or zip-library chunk left the button
                // disabled until the page was reloaded.
                try {
                  await downloadPlaylist(playlist, (current, total) => {
                    setProgress(Math.round((current / total) * 100));
                  });
                } finally {
                  setDownloading(false);
                  setProgress(0);
                }
              }}
              disabled={downloading}
              className="h-10 px-4 rounded-xl bg-(--bg-2) border border-(--border-4) text-(--bright-text) text-sm font-medium flex items-center gap-2 hover:bg-(--bg-3) disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              <Download size={13} />
              {downloading ? `${progress}%` : "Download Playlist"}
            </button>
            {isOwner && (
              <button
                onClick={onShare}
                className="h-10 px-4 rounded-xl bg-(--bg-2) border border-(--border-4) text-(--bright-text) text-sm font-medium flex items-center gap-2 hover:bg-(--bg-3) transition-colors"
                title="Share / manage collaborators"
              >
                <Share2 size={13} />
                {playlist.collaborators && playlist.collaborators.length > 0
                  ? `${playlist.collaborators.length} collaborator${playlist.collaborators.length === 1 ? "" : "s"}`
                  : "Share"}
              </button>
            )}
            {!isOwner && (
              <span className="h-10 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-(--text-muted) text-xs font-medium flex items-center gap-1.5">
                <Share2 size={12} /> Shared with you
              </span>
            )}
            {isOwner && (
              <div className="relative">
                <button
                  aria-label="Playlist options"
                  title="Playlist options"
                  onClick={() => setMenuOpen((o) => !o)}
                  className="h-10 w-10 rounded-xl bg-(--bg-2) border border-(--border-4) text-(--bright-text) flex items-center justify-center hover:bg-(--bg-3) transition-colors"
                >
                  <MoreHorizontal size={14} />
                </button>
                <AnimatePresence>
                  {menuOpen && (
                    <>
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-20"
                        onClick={() => setMenuOpen(false)}
                      />
                      <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: -4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: -4 }}
                        transition={{ duration: 0.1 }}
                        className="absolute z-30 top-full mt-1 left-0 w-44 rounded-xl bg-(--bg-1) border border-(--border-3) shadow-2xl p-1"
                      >
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            onRename();
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors text-left"
                        >
                          <Pencil size={12} /> Rename
                        </button>
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            onDelete();
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-rose-400 hover:bg-rose-500/10 transition-colors text-left"
                        >
                          <Trash2 size={12} /> Delete
                        </button>
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>
      </div>

      {playlist.tracks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-(--border-4) p-10 text-center">
          <p className="text-sm text-(--text-muted)">This playlist is empty.</p>
        </div>
      ) : (
        <div>
          {playlist.tracks.map((t, i) => (
            <div
              key={t.id}
              className="group/pltrack cv-row-14 flex items-center gap-3 px-3 h-14 rounded-xl hover:bg-(--bg-1) transition-colors"
            >
              <div className="w-7 shrink-0 flex items-center justify-center">
                <span
                  className={`text-xs tabular-nums group-hover/pltrack:hidden ${current?.id === t.id ? "hidden" : "text-(--text-muted)"}`}
                >
                  {i + 1}
                </span>
                {current?.id === t.id ? (
                  <NowPlayingBars playing={playing} />
                ) : (
                  <button
                    aria-label="Play"
                    title="Play"
                    onClick={() => onPlay(t, playlist.tracks)}
                    className="hidden group-hover/pltrack:flex"
                  >
                    <Play
                      size={12}
                      fill="currentColor"
                      strokeWidth={0}
                      className="text-(--bright-text)"
                    />
                  </button>
                )}
              </div>
              <button
                onClick={() => onPlay(t, playlist.tracks)}
                className="flex items-center gap-3 flex-1 min-w-0 text-left"
              >
                <TrackArtwork track={t} size={38} />
                <div className="min-w-0 flex-1">
                  <p
                    className={`text-sm font-medium truncate ${current?.id === t.id ? "text-(--accent)" : "text-(--bright-text)"}`}
                  >
                    {t.title}
                  </p>
                  <p className="text-xs text-(--text-muted) truncate">
                    {t.artist}
                  </p>
                </div>
              </button>
              {t.album && (
                <p className="hidden sm:block text-xs text-(--text-muted) truncate max-w-35 shrink-0">
                  <TrackLink track={t} kind="album" onNavigate={onNavigateAlbum} />
                </p>
              )}
              <button
                aria-label="More"
                onClick={(e) => {
                  e.stopPropagation();
                  setRowMenu({ track: t, x: e.clientX, y: e.clientY });
                }}
                className="w-7 h-7 rounded-xl text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) flex items-center justify-center transition-colors opacity-0 group-hover/pltrack:opacity-100 touch:opacity-100 shrink-0"
                title="More"
              >
                <MoreHorizontal size={14} />
              </button>
              <span className="text-xs text-(--text-muted) tabular-nums shrink-0 w-9 text-right">
                {fmtTime(t.duration)}
              </span>
            </div>
          ))}
        </div>
      )}
      {rowMenu && (
        <TrackContextMenu
          track={rowMenu.track}
          x={rowMenu.x}
          y={rowMenu.y}
          onClose={() => setRowMenu(null)}
          onPlay={() => onPlay(rowMenu.track, playlist.tracks)}
          onPlayNext={() => onPlayNext(rowMenu.track)}
          onAddToQueue={() => onAddToQueue(rowMenu.track)}
          onAddToPlaylist={() => onAddToPlaylist(rowMenu.track)}
          onRemove={() => onRemove(rowMenu.track.id)}
          removeLabel="Remove from playlist"
          onNavigateArtist={onNavigateArtist}
          onNavigateAlbum={onNavigateAlbum}
        />
      )}
    </motion.div>
  );
}

export default function Music() {
  const token = useMemo(() => getSessionToken(), []);
  const [me, setMe] = useState<{ id: string; username: string } | null>(null);
  useEffect(() => {
    if (!token) return;
    // Only the id is read, and a different account reloads this tab, so there is
    // nothing to refresh here.
    getMe()
      .then((user) => {
        if (user) setMe(user);
      })
      .catch(() => {});
  }, [token]);

  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [tab, setTab] = useState<"browse" | "search" | "library">("browse");
  const [search, setSearch] = useState("");
  const [searchResultTracks, setSearchResultTracks] = useState<Track[]>([]);
  const [searchResultAlbums, setSearchResultAlbums] = useState<ClientAlbum[]>([]);
  const [searchResultArtists, setSearchResultArtists] = useState<ClientArtist[]>([]);
  const [searching, setSearching] = useState(false);
  type MusicView =
    | { type: "home" }
    | { type: "album"; id: number }
    | { type: "artist"; id: number }
    | { type: "mix"; mix: TasteMix };
  const [viewStack, setViewStack] = useState<MusicView[]>([{ type: "home" }]);
  const currentView = viewStack[viewStack.length - 1];
  const navigateTo = useCallback((view: MusicView) => {
    setViewStack((s) => [...s, view]);
  }, []);
  const navigateBack = useCallback(() => {
    setViewStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);
  // A sidebar tab lands on that tab. Setting only the tab left an album or
  // artist page opened from it on screen until Back was pressed.
  const showTab = useCallback((t: "browse" | "search" | "library") => {
    setTab(t);
    setViewStack([{ type: "home" }]);
  }, []);
  // A page opened from far down a list starts at its top.
  const mainScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mainScrollRef.current?.scrollTo(0, 0);
  }, [currentView]);
  const handleNavigateArtist = useCallback(
    (id: number) => navigateTo({ type: "artist", id }),
    [navigateTo],
  );
  const handleNavigateAlbum = useCallback(
    (id: number) => navigateTo({ type: "album", id }),
    [navigateTo],
  );
  const handleOpenMix = useCallback((mix: TasteMix) => navigateTo({ type: "mix", mix }), [navigateTo]);
  const [browse, setBrowse] = useState<Record<string, Track[]>>({});
  const [browseLoaded, setBrowseLoaded] = useState(false);
  const [browseAlbums, setBrowseAlbums] = useState<ClientAlbum[]>([]);
  const [currentSource, setCurrentSource] = useState<string>(
    () => getPreferredStreamSource() ?? "tidal",
  );
  // Settings picks the same source, so the update and the refetch live in the
  // listener; the switcher below only writes the pick, which fires the event.
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });
  useEffect(
    () =>
      onPreferredStreamSourceChange((picked) => {
        const source = picked ?? "tidal";
        setCurrentSource(source);
        if (searchRef.current.trim()) {
          setSearchResultTracks([]);
          setSearchResultAlbums([]);
          setSearchResultArtists([]);
          searchMusic(searchRef.current, 30, source).then((r) => {
            setSearchResultTracks(r.tracks);
            setSearchResultAlbums(r.albums);
            setSearchResultArtists(r.artists);
          });
        }
      }),
    [],
  );
  // Signed out there is nothing to restore: a saved queue would be loaded as
  // the page opens, and the refusal would send a guest who only came to browse
  // straight to the sign-in.
  const persistedQ = useMemo(() => (token ? loadPersistedQueue() : { queue: [], index: 0 }), [token]);
  const [queue, setQueue] = useState<Track[]>(persistedQ.queue);
  const [index, setIndex] = useState(persistedQ.index);
  const [playing, setPlaying] = useState(false);
  const [progressStore] = useState(createProgressStore);
  const [duration, setDuration] = useState(0);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [, setStreamError] = useState<string | null>(null);
  const [volume, setVolume] = useState(() => {
    const v = parseFloat(localStorage.getItem(MUSIC_VOLUME_KEY) || "0.7");
    return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.7;
  });
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<"off" | "all" | "one">("off");
  const [queueOpen, setQueueOpen] = useState(false);
  const [expandedOpen, setExpandedOpen] = useState(false);
  const [sleepTimerOpen, setSleepTimerOpen] = useState(false);
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [paletteWanted, setPaletteWanted] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [partyRoster, setPartyRoster] = useState<PartyRoster | null>(null);
  const [partyPanelOpen, setPartyPanelOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dj, setDj] = useState<MusicDjState>(DJ_OFF);
  const [aiBusy, setAiBusy] = useState(false);
  const navigate = useNavigate();

  const [favs, setFavs] = useState<Record<string, Track>>(loadFavs);
  const [recent, setRecent] = useState<Track[]>(loadRecent);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  // Deep-link from flame://music?playlist=<id> (used by profile carousel
  // and Discover). The shell runs MemoryRouter, so window.location.search
  // won't have the query — read it off the router's location instead.
  const routerLocation = useLocation();
  const [viewPlaylistId, setViewPlaylistId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(routerLocation.search).get("playlist");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const pid = new URLSearchParams(routerLocation.search).get("playlist");
    if (pid) {
      setViewPlaylistId(pid);
      // Playlists live under the library tab; flip to it so PlaylistDetail
      // actually renders instead of the current browse/search view.
      setTab("library");
      setViewStack([{ type: "home" }]);
    }
  }, [routerLocation.search]);

  // Deep-linking to a public playlist owned by someone else — pull it in so
  // viewingPlaylist (which resolves against the local library) can find it.
  const knownIds = useMemo(() => new Set(playlists.map((p) => p.id)), [playlists]);
  useEffect(() => {
    if (!viewPlaylistId) return;
    if (knownIds.has(viewPlaylistId)) return;
    let cancelled = false;
    authedFetch(`/api/playlists/${viewPlaylistId}`, token)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { playlist?: ServerPlaylist } | null) => {
        if (cancelled || !data?.playlist) return;
        const pl = fromServerPlaylist(data.playlist);
        setPlaylists((prev) =>
          prev.some((p) => p.id === pl.id) ? prev : [pl, ...prev],
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [viewPlaylistId, knownIds, token]);
  const [addingTrack, setAddingTrack] = useState<Track | null>(null);
  const [sharingPlaylistId, setSharingPlaylistId] = useState<string | null>(null);

  // Playlists are server-backed (so they can be shared/collaborated on). Load
  // them once we know who's signed in, migrating any legacy localStorage
  
  useEffect(() => {
    if (!token) return;
    (async () => {
      const legacy = loadLegacyPlaylists();
      if (legacy.length > 0 && !localStorage.getItem(MUSIC_PLAYLISTS_MIGRATED_KEY)) {
        await apiMigratePlaylists(token, legacy);
        localStorage.setItem(MUSIC_PLAYLISTS_MIGRATED_KEY, "1");
      }
      setPlaylists(await apiFetchPlaylists(token));
    })();
  }, [token]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const eq = useEqualizer(audioRef);
  // Internal tabs stay mounted under display:none, so window-level key handlers
  // here would keep firing while the user types in chat. A hidden subtree has
  // no client rects. (Not frameElement: tabs are React roots, not iframes.)
  const rootRef = useRef<HTMLDivElement>(null);
  const isTabHidden = useCallback(
    () => rootRef.current?.getClientRects().length === 0,
    [],
  );
  // Context from the shell tab is deterministic; the window flag is the
  // framed-pane fallback. State, not a mount memo, so a host that only
  // becomes visible after mount still flips this page to shell playback
  // instead of leaving it playing standalone under a "Nothing playing"
  // toolbar widget.
  const hostFromContext = useContext(FlameHostContext);
  const [isEmbedded, setIsEmbedded] = useState(
    () => hostFromContext || isFlameHostAvailable(),
  );
  const dispatch = useCallback(
    (cmd: MusicCommand | PartyCommand) => {
      // Re-check at send time, not the mount-time memo: the shell flag can
      // land after this page mounts. Same-window shell tabs hear the
      // window postMessage; framed panes hear the parent one.
      if (isEmbedded || isFlameHostAvailable()) {
        try {
          window.postMessage(cmd, "*");
          if (window.parent !== window) window.parent.postMessage(cmd, "*");
        } catch {
          
        }
      }
    },
    [isEmbedded],
  );
  const current = queue[index] ?? null;

  // A host flag that lands after mount (framed pane, shell still booting):
  // flip to embedded, handing a locally playing song to the shell first so
  // the toolbar widget picks it up instead of the song just stopping.
  useEffect(() => {
    if (isEmbedded) return;
    const check = () => {
      if (!hostFromContext && !isFlameHostAvailable()) return;
      if (current && playing) {
        dispatch({ type: "flame:music:play", track: current, queue });
      }
      setIsEmbedded(true);
    };
    check();
    const id = setInterval(check, 500);
    return () => clearInterval(id);
  }, [isEmbedded, hostFromContext, current, playing, queue, dispatch]);

  
  
  
  
  const hostAudio = useCallback((): HTMLAudioElement | undefined => {
    try {
      // String key, as in isFlameHostAvailable: dot access can be renamed
      // per chunk by the obfuscator, the string cannot.
      return (window.parent as unknown as Record<string, unknown>)[
        "__flameAudio"
      ] as HTMLAudioElement | undefined;
    } catch {
      return undefined;
    }
  }, []);

  
  
  
  
  
  const hostUnlockedRef = useRef(false);
  const silentUrlRef = useRef<string | null>(null);
  const ensureHostUnlocked = useCallback(() => {
    if (hostUnlockedRef.current) return;
    const a = hostAudio();
    if (!a) return;
    hostUnlockedRef.current = true;
    try {
      const idle =
        !a.getAttribute("src") &&
        !(a as HTMLAudioElement & { srcObject?: unknown }).srcObject &&
        a.paused;
      if (idle) {
        if (!silentUrlRef.current) {
          const sr = 8000;
          const n = 400; 
          const buf = new ArrayBuffer(44 + n * 2);
          const view = new DataView(buf);
          const wr = (o: number, s: string) => {
            for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
          };
          wr(0, "RIFF");
          view.setUint32(4, 36 + n * 2, true);
          wr(8, "WAVE");
          wr(12, "fmt ");
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, sr, true);
          view.setUint32(28, sr * 2, true);
          view.setUint16(32, 2, true);
          view.setUint16(34, 16, true);
          wr(36, "data");
          view.setUint32(40, n * 2, true);
          silentUrlRef.current = URL.createObjectURL(
            new Blob([buf], { type: "audio/wav" }),
          );
        }
        a.src = silentUrlRef.current;
      } else {
        // Only the silent clip is ours to start. An element that already holds
        // a track has been reached by a gesture before, and playing it here
        // resumed that track under the caller: the first Play press after a
        // pause from the toolbar or a media key started it and paused it again
        // in the same click, and Next or Previous let the old song through.
        return;
      }
      void a.play().catch(() => {
        hostUnlockedRef.current = false;
      });
    } catch {
      hostUnlockedRef.current = false;
    }
  }, [hostAudio]);

  useEffect(
    () => () => {
      if (silentUrlRef.current) URL.revokeObjectURL(silentUrlRef.current);
      silentUrlRef.current = null;
    },
    [],
  );

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2200);
  }, []);

  useEffect(() => {
    if (queue.length > 0) saveQueue(queue, index);
  }, [queue, index]);

  useEffect(() => {
    if (isEmbedded) return;
    const a = new Audio();
    // CORS mode, set before any src: the equalizer pipes this element through
    // createMediaElementSource, and Web Audio outputs pure silence for
    // cross-origin media fetched without CORS. On the CDN build the stream is
    // always cross-origin (API host), so without this the track "plays" —
    // progress moves — with no sound.
    a.crossOrigin = "anonymous";
    a.preload = "metadata";
    audioRef.current = a;
    const onTime = () => progressStore.set(a.currentTime);
    const onMeta = () => {
      setDuration(a.duration || 0);
      // The OS scrubber sits at 0:00 until it's told the real duration.
      setPositionState(a);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => setPlaying(false);
    const onCanPlay = () => setLoadingTrack(false);
    const onError = () => {
      setLoadingTrack(false);
      setPlaying(false);
      setStreamError("Stream unavailable");
    };
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("loadedmetadata", onMeta);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", onEnd);
    a.addEventListener("canplay", onCanPlay);
    a.addEventListener("error", onError);
    return () => {
      a.pause();
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("loadedmetadata", onMeta);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", onEnd);
      a.removeEventListener("canplay", onCanPlay);
      a.removeEventListener("error", onError);
    };
  }, [isEmbedded, progressStore]);

  useEffect(() => {
    if (isEmbedded) return;
    const a = audioRef.current;
    if (!a) return;
    a.volume = muted ? 0 : volume;
  }, [volume, muted, isEmbedded]);

  useEffect(() => {
    localStorage.setItem(MUSIC_VOLUME_KEY, String(volume));
  }, [volume]);

  useEffect(() => {
    if (isEmbedded) return;
    const a = audioRef.current;
    if (!a) return;
    let cancelled = false;
    setStreamError(null);

    a.pause();

    if (!current) {
      a.removeAttribute("src");
      a.load();
      queueMicrotask(() => {
        if (cancelled) return;
        progressStore.set(0);
        setDuration(0);
        setLoadingTrack(false);
      });
      return () => {
        cancelled = true;
      };
    }

    setLoadingTrack(true);
    progressStore.set(0);
    setDuration(current.duration);

    // A plain <audio> source, as on the host (App.tsx): nothing streams DASH
    // any more and /api/music/manifest only echoed the stream result, so shaka
    // and that extra round trip cost a multi-MB chunk and a second server-side
    // resolve per track for nothing. A failed stream reaches onError above.
    //
    // As on the host, this is where playing asks for a sign-in: no URL means
    // nobody is signed in, so the song is taken back off the player (the
    // branch above then clears the element) and the prompt is asked for.
    void playUrlFor(current).then((url) => {
      if (cancelled) return;
      if (!url) {
        setQueue([]);
        setIndex(0);
        window.postMessage({ type: MUSIC_SIGN_IN_MESSAGE }, "*");
        return;
      }
      a.src = url;
      a.load();
      void a
        .play()
        .catch(() => {
          if (!cancelled) setPlaying(false);
        })
        .finally(() => {
          if (!cancelled) setLoadingTrack(false);
        });
    });

    return () => {
      cancelled = true;
    };
  }, [current, isEmbedded, progressStore]);

  useEffect(() => {
    if (!isEmbedded) return;
    const handler = (e: MessageEvent) => {
      const data = e.data as
        | { type?: string; state?: MusicHostState; progress?: number }
        | undefined;
      // Lets the host send a bare position on a tick instead of cloning the
      // whole state, queue included, four times a second.
      if (data?.type === "flame:music:progress") {
        if (typeof data.progress === "number") progressStore.set(data.progress);
        return;
      }
      if (data?.type !== "flame:music:state" || !data.state) return;
      const s = data.state;
      // The host re-posts everything on every progress tick. Each setter below
      // bails out on an unchanged value, and the queue, which arrives as a fresh
      // structured clone, is kept by reference when its tracks are the same.
      setIndex(s.index);
      setQueue((prev) => (sameQueue(prev, s.queue) ? prev : s.queue));
      setPlaying(s.playing);
      progressStore.set(s.progress);
      setDuration(s.duration);
      setLoadingTrack(s.loading);
      setVolume(s.volume);
      setMuted(s.muted);
      setShuffle(s.shuffle);
      setRepeat(s.repeat ? "all" : "off");
      setStreamError(s.streamError);
      const d = s.dj ?? DJ_OFF;
      setDj((prev) =>
        prev.on === d.on && prev.loading === d.loading && prev.line === d.line ? prev : d,
      );
    };
    window.addEventListener("message", handler);
    try {
      window.parent.postMessage({ type: "flame:music:request-state" }, "*");
    } catch {
      
    }
    return () => window.removeEventListener("message", handler);
  }, [isEmbedded, progressStore]);

  useEffect(() => {
    if (!isEmbedded) return;
    const handler = (e: MessageEvent) => {
      const data = e.data as
        | { type?: string; roster?: PartyRoster | null }
        | undefined;
      if (data?.type !== "flame:party:state") return;
      setPartyRoster(data.roster ?? null);
    };
    window.addEventListener("message", handler);
    try {
      window.parent.postMessage({ type: "flame:party:request-state" }, "*");
    } catch {
      
    }
    return () => window.removeEventListener("message", handler);
  }, [isEmbedded]);

  useEffect(() => {
    if (!sleepEndsAt) return;
    const interval = setInterval(() => {
      const left = sleepEndsAt - Date.now();
      if (left <= 0) {
        const a = audioRef.current;
        if (a) a.pause();
        // Embedded, the shell owns the <audio> and audioRef is null: the timer
        // ended and the music played on. dispatch() is a no-op standalone.
        dispatch({ type: "flame:music:pause" });
        setPlaying(false);
        setSleepEndsAt(null);
        showToast("Sleep timer ended");
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [sleepEndsAt, showToast, dispatch]);

  const sleepMinsLeft = useMemo(() => {
    if (!sleepEndsAt) return null;
    return Math.max(0, Math.ceil((sleepEndsAt - Date.now()) / 60000));
  }, [sleepEndsAt, playing]);

  
  
  
  const canControlParty = useCallback(() => {
    if (!partyRoster) return true;
    return partyRoster.hostId === me?.id || partyRoster.openControl;
  }, [partyRoster, me]);

  const playNext = useCallback(() => {
    if (isEmbedded) {
      if (!canControlParty()) {
        showToast("Only the host can control playback");
        return;
      }
      ensureHostUnlocked();
      dispatch({ type: "flame:music:next" });
      return;
    }
    setIndex((i) => {
      if (queue.length === 0) return 0;
      if (repeat === "one") return i;
      if (shuffle) {
        if (queue.length === 1) return 0;
        let n = i;
        while (n === i) n = Math.floor(Math.random() * queue.length);
        return n;
      }
      const n = i + 1;
      return n >= queue.length ? (repeat === "all" ? 0 : i) : n;
    });
  }, [queue.length, shuffle, repeat, isEmbedded, dispatch, ensureHostUnlocked, canControlParty, showToast]);

  const playPrev = useCallback(() => {
    if (isEmbedded) {
      if (!canControlParty()) {
        showToast("Only the host can control playback");
        return;
      }
      ensureHostUnlocked();
      dispatch({ type: "flame:music:prev" });
      return;
    }
    setIndex((i) => {
      if (queue.length === 0) return 0;
      if (progressStore.get() > 3) {
        const a = audioRef.current;
        if (a) a.currentTime = 0;
        return i;
      }
      const n = i - 1;
      return n < 0 ? (repeat !== "off" ? queue.length - 1 : 0) : n;
    });
  }, [queue.length, progressStore, repeat, isEmbedded, dispatch, ensureHostUnlocked, canControlParty, showToast]);

  const seekTo = useCallback(
    (s: number) => {
      if (isEmbedded) {
        if (!canControlParty()) {
          showToast("Only the host can control playback");
          return;
        }
        dispatch({ type: "flame:music:seek", seconds: s });
        return;
      }
      const a = audioRef.current;
      if (!a) return;
      a.currentTime = s;
      setPositionState(a);
    },
    [isEmbedded, dispatch, canControlParty, showToast],
  );

  useEffect(() => {
    if (isEmbedded) return;
    const a = audioRef.current;
    if (!a) return;
    const onEnd = () => {
      if (repeat === "one") {
        a.currentTime = 0;
        void a.play().catch(() => {});
      } else playNext();
    };
    a.addEventListener("ended", onEnd);
    return () => a.removeEventListener("ended", onEnd);
  }, [playNext, repeat, isEmbedded]);

  const togglePlayPause = useCallback(() => {
    if (isEmbedded) {
      if (!canControlParty()) {
        showToast("Only the host can control playback");
        return;
      }
      ensureHostUnlocked();
      
      
      
      const a = hostAudio();
      if (a && a.getAttribute("src")) {
        const wasPaused = a.paused;
        if (wasPaused) void a.play().catch(() => {});
        else a.pause();
        
        
        
        
        dispatch({ type: wasPaused ? "flame:music:resume" : "flame:music:pause" });
      } else {
        dispatch({ type: "flame:music:toggle" });
      }
      return;
    }
    const a = audioRef.current;
    if (!a || !current) return;
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  }, [current, isEmbedded, dispatch, hostAudio, ensureHostUnlocked, canControlParty, showToast]);

  // Feed the OS media controls. Disabled when embedded: the shell owns the
  // <audio> element there and registers its own handlers, and two documents
  // both claiming the media session would fight over it.
  useMediaSession({
    audio: () => audioRef.current,
    track: current
      ? {
          title: current.title,
          artist: current.artist,
          album: current.album,
          artwork: artworkUrl(current.artwork),
          duration: current.duration,
        }
      : null,
    playing,
    enabled: !isEmbedded,
    handlers: {
      play: () => {
        void audioRef.current?.play().catch(() => {});
      },
      pause: () => audioRef.current?.pause(),
      next: playNext,
      prev: playPrev,
      seekTo,
    },
  });

  const toggleRepeat = useCallback(() => {
    if (isEmbedded) {
      dispatch({ type: "flame:music:toggle-repeat" });
      return;
    }
    setRepeat((r) => (r === "off" ? "all" : r === "all" ? "one" : "off"));
  }, [isEmbedded, dispatch]);

  // Embedded, the host owns these and its next state post overwrites a local
  // change: the palette and the S and M keys only set them here, so nothing
  // happened.
  const toggleShuffle = useCallback(() => {
    if (isEmbedded) {
      dispatch({ type: "flame:music:toggle-shuffle" });
      return;
    }
    setShuffle((s) => !s);
  }, [isEmbedded, dispatch]);

  const toggleMute = useCallback(() => {
    if (isEmbedded) {
      dispatch({ type: "flame:music:toggle-mute" });
      return;
    }
    setMuted((m) => !m);
  }, [isEmbedded, dispatch]);

  const changeVolume = useCallback(
    (v: number) => {
      setVolume(v);
      setMuted(false);
      if (isEmbedded) dispatch({ type: "flame:music:set-volume", volume: v });
    },
    [isEmbedded, dispatch],
  );

  const playFromList = useCallback(
    (picked: Track, picks: Track[]) => {
      const track = ownTrack(picked);
      const list = picks.map(ownTrack);
      setRecent((prev) => {
        const filtered = prev.filter((t) => t.id !== track.id);
        const next = [track, ...filtered].slice(0, RECENT_LIMIT);
        saveRecent(next);
        return next;
      });
      if (isEmbedded || isFlameHostAvailable()) {
        ensureHostUnlocked();
        dispatch({ type: "flame:music:play", track, queue: list });
        return;
      }
      const i = list.findIndex((t) => t.id === track.id);
      setQueue(list);
      setIndex(i >= 0 ? i : 0);
    },
    [isEmbedded, dispatch, ensureHostUnlocked],
  );

  // "Listen along" from a member card. When there's no shell to postMessage
  // to, the track is parked in sessionStorage and we land here — pick it up
  // once and clear it so a later reload doesn't restart the song.
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(LISTEN_ALONG_KEY);
      if (raw) sessionStorage.removeItem(LISTEN_ALONG_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const t = JSON.parse(raw) as Track;
      if (t && t.id != null && t.title) playFromList(t, [t]);
    } catch {
      /* malformed handoff, ignore */
    }
  }, [playFromList]);

  const addToQueue = useCallback(
    (track: Track) => {
      setQueue((prev) => [...prev, track]);
      showToast(`Added "${track.title}" to queue`);
      if (isEmbedded) {
        dispatch({ type: "flame:music:queue-add", track });
      }
    },
    [isEmbedded, showToast, dispatch],
  );

  const addAllToQueue = useCallback(
    (tracks: Track[]) => {
      setQueue((prev) => [...prev, ...tracks]);
      showToast(`Added ${tracks.length} track${tracks.length === 1 ? "" : "s"} to queue`);
      if (isEmbedded) for (const track of tracks) dispatch({ type: "flame:music:queue-add", track });
    },
    [isEmbedded, showToast, dispatch],
  );

  const playNextInQueue = useCallback(
    (track: Track) => {
      if (queue.length === 0) {
        setQueue([track]);
        setIndex(0);
      } else {
        setQueue((prev) => {
          const next = [...prev];
          next.splice(index + 1, 0, track);
          return next;
        });
      }
      showToast(`"${track.title}" plays next`);
      if (isEmbedded) {
        dispatch({ type: "flame:music:queue-next", track });
      }
    },
    [isEmbedded, index, queue.length, showToast, dispatch],
  );

  const removeFromQueue = useCallback(
    (i: number) => {
      setQueue((prev) => {
        const next = [...prev];
        next.splice(i, 1);
        return next;
      });
      setIndex((idx) => {
        if (i < idx) return idx - 1;
        return idx;
      });
      if (isEmbedded) {
        dispatch({ type: "flame:music:queue-remove", index: i });
      }
    },
    [isEmbedded, dispatch],
  );

  const reorderQueue = useCallback(
    (newQueue: Track[]) => {
      setQueue(newQueue);
      if (isEmbedded) {
        dispatch({ type: "flame:music:queue-reorder", queue: newQueue });
      }
    },
    [isEmbedded, dispatch],
  );

  const clearQueue = useCallback(() => {
    setQueue([]);
    setIndex(0);
    setPlaying(false);
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    if (isEmbedded) {
      dispatch({ type: "flame:music:queue-clear" });
    }
  }, [isEmbedded, dispatch]);

  // A guest has no taste store. Embedded, the host takes it, as it also has
  // to drop a hidden song or artist from what is coming up.
  const sendTaste = useCallback(
    (
      target: { track?: Track; artist?: { name: string; artistId?: number } },
      value: TasteFeedback,
    ) => {
      if (!token) return;
      if (isEmbedded) dispatch({ type: "flame:music:feedback", ...target, value });
      else void sendFeedback(target, value);
    },
    [token, isEmbedded, dispatch],
  );

  // Read through a ref so toggleFav stays one function for every memo'd row,
  // and outside the updater, which StrictMode runs twice.
  const favsRef = useRef(favs);
  useEffect(() => {
    favsRef.current = favs;
  }, [favs]);

  const toggleFav = useCallback(
    (track: Track) => {
      sendTaste({ track }, favsRef.current[track.id] ? 0 : 1);
      setFavs((prev) => {
        const next = { ...prev };
        if (next[track.id]) {
          delete next[track.id];
          showToast("Removed from liked songs");
        } else {
          next[track.id] = ownTrack(track);
          showToast("Added to liked songs");
        }
        saveFavs(next);
        return next;
      });
    },
    [showToast, sendTaste],
  );

  const tasteActions = useMemo<TrackTasteActions>(
    () => ({
      startRadio: isEmbedded
        ? (track) => {
            ensureHostUnlocked();
            dispatch({ type: "flame:music:radio-start", track });
          }
        : undefined,
      // A page, so it needs neither the shell's player nor an account. The
      // queue and the full player are drawn over this page and are closed
      // for the mix to be seen, as with their Go to artist.
      artistMix: (track) => {
        setQueueOpen(false);
        setExpandedOpen(false);
        handleOpenMix(
          artistMix({
            name: primaryArtist(track.artist),
            artistId: track.source === "tidal" ? track.artistId : undefined,
            seeds: [track],
            cover: track.artwork,
          }),
        );
      },
      notInterested: token
        ? (track) => {
            sendTaste({ track }, -1);
            showToast("Hidden from your recommendations");
          }
        : undefined,
      hideArtist: token
        ? (track) => {
            const name = primaryArtist(track.artist);
            sendTaste({ artist: { name, artistId: track.artistId } }, -1);
            showToast(`${name} is hidden from your recommendations`);
          }
        : undefined,
    }),
    [isEmbedded, token, ensureHostUnlocked, dispatch, sendTaste, showToast, handleOpenMix],
  );

  const startDj = useCallback(() => {
    ensureHostUnlocked();
    dispatch({ type: "flame:music:dj-start" });
  }, [ensureHostUnlocked, dispatch]);
  const stopDj = useCallback(() => dispatch({ type: "flame:music:dj-stop" }), [dispatch]);
  const startArtistRadio = useCallback(
    (artistId: number, artist: string) => {
      ensureHostUnlocked();
      dispatch({ type: "flame:music:radio-start", artistId, artist });
    },
    [ensureHostUnlocked, dispatch],
  );

  const askSignIn = useCallback(() => {
    // Fern signs in with a dialog the shell draws; asking the shell for the
    // login address opens it and leaves this tab where it is.
    if (__FERN__ && window.__flameNavigate) window.__flameNavigate(SCHEME + "login");
    else navigate(`/login?next=${encodeURIComponent("/music")}`);
  }, [navigate]);

  // A player (the shell's, or this page's own) would not load a song because
  // nobody is signed in. Hidden tabs stay mounted and hear this too: only the
  // page that is showing answers, or every Music tab would leave for the
  // sign-in at once. From this window or the shell only: an ad's frame can
  // post here too, and must not be able to send the page away.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window && e.source !== window.parent) return;
      if ((e.data as { type?: string } | undefined)?.type !== MUSIC_SIGN_IN_MESSAGE) return;
      if (!isTabHidden()) askSignIn();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isTabHidden, askSignIn]);

  // The server picks the songs and saves them as an ordinary playlist, which
  // then opens like any other.
  const makeAiPlaylist = useCallback(async () => {
    if (!token) return askSignIn();
    if (aiBusy) return;
    const prompt = (
      await promptDialog({
        title: "Make a playlist with AI",
        message: "Describe it: a mood, a moment, a genre or a few artists.",
        placeholder: "Late night drive, synthwave and a bit of city pop",
        confirmText: "Make it",
        required: true,
      })
    )
      ?.trim()
      .slice(0, AI_PLAYLIST_PROMPT_MAX);
    if (!prompt) return;
    setAiBusy(true);
    showToast("Making your playlist, about half a minute");
    try {
      const res = await gatedFetch("/api/ai/music/playlist", {
        method: "POST",
        headers: authHeaders(true),
        // `chk` says this build can show the day's puzzle (lib/check.ts).
        body: JSON.stringify({ prompt, chk: "" }),
      });
      const data = (await res.json().catch(() => ({}))) as { playlistId?: string; error?: string };
      if (!res.ok || !data.playlistId) {
        showToast(data.error ?? "Couldn't make that playlist");
        return;
      }
      setPlaylists(await apiFetchPlaylists(token));
      showTab("library");
      setViewPlaylistId(data.playlistId);
    } catch {
      showToast("Couldn't make that playlist");
    } finally {
      setAiBusy(false);
    }
  }, [token, aiBusy, askSignIn, showToast, showTab]);

  const updatePlaylists = useCallback(
    (updater: (prev: Playlist[]) => Playlist[]) => {
      setPlaylists((prev) => updater(prev));
    },
    [],
  );

  const createPlaylist = useCallback(
    (name: string, tracks?: Track[]) => {
      if (!token) {
        showToast("Sign in to create playlists");
        return "";
      }
      const tempId = newPlaylistId();
      const now = Date.now();
      const optimistic: Playlist = {
        id: tempId,
        name,
        tracks: tracks ?? [],
        createdAt: now,
        updatedAt: now,
        ownerId: me?.id,
        collaborators: [],
      };
      updatePlaylists((prev) => [optimistic, ...prev]);
      void apiCreatePlaylist(token, name, optimistic.tracks).then((created) => {
        if (!created) {
          updatePlaylists((prev) => prev.filter((p) => p.id !== tempId));
          showToast("Failed to create playlist");
          return;
        }
        updatePlaylists((prev) => prev.map((p) => (p.id === tempId ? created : p)));
        setViewPlaylistId((id) => (id === tempId ? created.id : id));
      });
      return tempId;
    },
    [token, me, updatePlaylists, showToast],
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, picked: Track) => {
      const track = ownTrack(picked);
      updatePlaylists((prev) =>
        prev.map((pl) =>
          pl.id === playlistId
            ? pl.tracks.some((t) => t.id === track.id)
              ? pl
              : { ...pl, tracks: [...pl.tracks, track], updatedAt: Date.now() }
            : pl,
        ),
      );
      showToast("Added to playlist");
      const pl = playlists.find((p) => p.id === playlistId);
      if (pl && !pl.tracks.some((t) => t.id === track.id)) {
        void apiPatchPlaylist(token, playlistId, {
          tracks: [...pl.tracks, track],
        });
      }
    },
    [updatePlaylists, showToast, playlists, token],
  );

  const removeTrackFromPlaylist = useCallback(
    (playlistId: string, trackId: number) => {
      let nextTracks: Track[] | null = null;
      updatePlaylists((prev) =>
        prev.map((pl) => {
          if (pl.id !== playlistId) return pl;
          nextTracks = pl.tracks.filter((t) => t.id !== trackId);
          return { ...pl, tracks: nextTracks, updatedAt: Date.now() };
        }),
      );
      if (nextTracks) void apiPatchPlaylist(token, playlistId, { tracks: nextTracks });
    },
    [updatePlaylists, token],
  );

  const renamePlaylistById = useCallback(
    (playlistId: string, name: string) => {
      updatePlaylists((prev) =>
        prev.map((pl) =>
          pl.id === playlistId ? { ...pl, name, updatedAt: Date.now() } : pl,
        ),
      );
      void apiPatchPlaylist(token, playlistId, { name });
    },
    [updatePlaylists, token],
  );

  const setPlaylistPublic = useCallback(
    (playlistId: string, isPublic: boolean) => {
      updatePlaylists((prev) =>
        prev.map((pl) =>
          pl.id === playlistId ? { ...pl, isPublic, updatedAt: Date.now() } : pl,
        ),
      );
      apiPatchPlaylist(token, playlistId, { isPublic }).then((res) => {
        if (!res) {
          showToast("Couldn't change visibility");
          updatePlaylists((prev) =>
            prev.map((pl) =>
              pl.id === playlistId ? { ...pl, isPublic: !isPublic } : pl,
            ),
          );
        } else {
          showToast(isPublic ? "Playlist is now public" : "Playlist is private");
        }
      });
    },
    [updatePlaylists, showToast, token],
  );

  const deletePlaylistById = useCallback(
    (playlistId: string) => {
      updatePlaylists((prev) => prev.filter((pl) => pl.id !== playlistId));
      setViewPlaylistId((id) => (id === playlistId ? null : id));
      void apiDeletePlaylist(token, playlistId);
    },
    [updatePlaylists, token],
  );

  // forTrack: "Add to playlist" then "New playlist" creates the playlist with
  // that track already in it.
  const newPlaylist = async (forTrack?: Track) => {
    const name = await askPlaylistName("New playlist", "Create");
    if (name) createPlaylist(name, forTrack ? [forTrack] : undefined);
  };
  const renamePlaylist = async (pl: Playlist) => {
    const name = await askPlaylistName("Rename playlist", "Save", pl.name);
    if (name) renamePlaylistById(pl.id, name);
  };
  const deletePlaylist = async (pl: Playlist) => {
    const ok = await confirmDialog({
      title: "Delete playlist?",
      message: `"${pl.name}" will be removed permanently.`,
      confirmText: "Delete",
      danger: true,
    });
    if (ok) deletePlaylistById(pl.id);
  };

  const addPlaylistCollaborator = useCallback(
    async (playlistId: string, username: string) => {
      const result = await apiAddCollaborator(token, playlistId, username);
      if (!result.ok) {
        showToast(result.error ?? "Failed to add collaborator");
        return false;
      }
      setPlaylists(await apiFetchPlaylists(token));
      showToast(`Added ${username} as a collaborator`);
      return true;
    },
    [token, showToast],
  );

  const removePlaylistCollaborator = useCallback(
    async (playlistId: string, userId: string) => {
      const ok = await apiRemoveCollaborator(token, playlistId, userId);
      if (ok) {
        updatePlaylists((prev) =>
          prev.map((pl) =>
            pl.id === playlistId
              ? {
                  ...pl,
                  collaborators: (pl.collaborators ?? []).filter((c) => c.id !== userId),
                }
              : pl,
          ),
        );
      }
      return ok;
    },
    [token, updatePlaylists],
  );

  const playShuffled = useCallback(
    (list: Track[]) => {
      if (list.length === 0) return;
      const shuffled = [...list].sort(() => Math.random() - 0.5);
      if (isEmbedded) {
        ensureHostUnlocked();
        dispatch({
          type: "flame:music:play",
          track: shuffled[0],
          queue: shuffled,
        });
        return;
      }
      setQueue(shuffled);
      setIndex(0);
    },
    [isEmbedded, dispatch, ensureHostUnlocked],
  );

  const handleShareTrack = useCallback(() => {
    if (!current) return;
    const text = `${current.title} by ${current.artist}`;
    if (navigator.share) {
      navigator.share({ title: text, text }).catch(() => {});
    } else {
      void copyText(text).then((ok) => {
        if (ok) showToast("Copied to clipboard");
      });
    }
  }, [current, showToast]);

  const handleDownloadTrack = useCallback(async () => {
    if (!current) return;
    try {
      showToast("Downloading...");
      const params = new URLSearchParams();
      params.set("id", current.id.toString());
      if (current.isrc) params.set("isrc", current.isrc);
      if (current.source) params.set("source", current.source);
      if (current.title) params.set("title", current.title);
      if (current.artist) params.set("artist", current.artist);
      if (current.duration) params.set("duration", String(current.duration));
      params.set("quality", "HIGH");

      const response = await fetch(`/api/music/stream?${params}`, { headers: authHeaders() });
      if (!response.ok) {
        showToast("Download failed");
        return;
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${current.title} - ${current.artist}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast("Downloaded successfully");
    } catch (e) {
      console.error("Download error:", e);
      showToast("Download failed");
    }
  }, [current, showToast]);

  useEffect(() => {
    let aborted = false;
    (async () => {
      // Editorial playlists from the server; a row it has nothing for falls
      // back to the keyword search, which is what every row used to be.
      let albums: ClientAlbum[] = [];
      const charts: Record<string, Track[]> = await fetch("/api/music/browse")
        .then((r) => (r.ok ? r.json() : {}))
        .then((d: { rows?: Record<string, Track[]>; albums?: ClientAlbum[] }) => {
          albums = d.albums ?? [];
          return d.rows ?? {};
        })
        .catch(() => ({}));
      const entries = await Promise.all(
        BROWSE_ROWS.map(async (r) => {
          if (charts[r.key]?.length) return [r.key, charts[r.key]] as const;
          try {
            return [r.key, await searchTracks(r.query, r.limit ?? 20)] as const;
          } catch {
            return [r.key, [] as Track[]] as const;
          }
        }),
      );
      if (aborted) return;
      const next: Record<string, Track[]> = {};
      for (const [k, v] of entries) next[k] = v;
      setBrowse(next);
      setBrowseAlbums(albums);
      setBrowseLoaded(true);
    })();
    return () => {
      aborted = true;
    };
  }, []);

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setSearchResultTracks([]);
      setSearchResultAlbums([]);
      setSearchResultArtists([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const results = await searchMusic(q, 30);
        setSearchResultTracks(results.tracks);
        setSearchResultAlbums(results.albums);
        setSearchResultArtists(results.artists);
      } catch {
        setSearchResultTracks([]);
        setSearchResultAlbums([]);
        setSearchResultArtists([]);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  // Read through a ref so the listener below is registered once. Depending on
  // `current` and the callbacks re-registered it on every change of either.
  const keyActionsRef = useRef({
    current,
    togglePlayPause,
    playNext,
    playPrev,
    toggleRepeat,
    toggleFav,
    volume,
    changeVolume,
    toggleMute,
    toggleShuffle,
  });
  useEffect(() => {
    keyActionsRef.current = {
      current,
      togglePlayPause,
      playNext,
      playPrev,
      toggleRepeat,
      toggleFav,
      volume,
      changeVolume,
      toggleMute,
      toggleShuffle,
    };
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isTabHidden()) return;
      const {
        current,
        togglePlayPause,
        playNext,
        playPrev,
        toggleRepeat,
        toggleFav,
        volume,
        changeVolume,
        toggleMute,
        toggleShuffle,
      } = keyActionsRef.current;
      // Before the typing check: Ctrl+K works from the search box too. The
      // palette mounts open and toggles itself from then on; this only has to
      // catch the first press, and keeps the browser's own Ctrl+K away while
      // the chunk loads.
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setPaletteWanted(true);
        return;
      }
      if (isTypingElement(deepActiveElement() as HTMLElement | null)) return;

      switch (e.key) {
        case " ":
          e.preventDefault();
          if (current) togglePlayPause();
          break;
        case "ArrowRight":
          e.preventDefault();
          playNext();
          break;
        case "ArrowLeft":
          e.preventDefault();
          playPrev();
          break;
        case "ArrowUp":
          e.preventDefault();
          changeVolume(Math.min(1, volume + 0.05));
          break;
        case "ArrowDown":
          e.preventDefault();
          changeVolume(Math.max(0, volume - 0.05));
          break;
        case "m":
        case "M":
          toggleMute();
          break;
        case "s":
        case "S":
          toggleShuffle();
          break;
        case "r":
        case "R":
          toggleRepeat();
          break;
        case "l":
        case "L":
          if (current) toggleFav(current);
          break;
        case "q":
        case "Q":
          setQueueOpen((o) => !o);
          break;
        case "f":
        case "F":
          if (current) setExpandedOpen((o) => !o);
          break;
        case "?":
          setShowShortcuts((o) => !o);
          break;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isTabHidden]);

  // A fresh slice() per render handed HorizontalRow a new array each time,
  // which defeated its memo and re-ran its scroll-arrow layout reads.
  const recentRow = useMemo(() => recent.slice(0, 18), [recent]);
  const favList = useMemo(() => Object.values(favs), [favs]);
  // Keys as stored: YouTube Music ids are strings, which Number() made NaN.
  const favIds = useMemo(() => new Set(Object.keys(favs)), [favs]);
  const isFavCurrent = current ? Boolean(favs[current.id]) : false;
  const viewingPlaylist = useMemo(
    () =>
      viewPlaylistId
        ? (playlists.find((p) => p.id === viewPlaylistId) ?? null)
        : null,
    [playlists, viewPlaylistId],
  );
  const handleAddToPlaylist = useCallback((track: Track) => {
    setAddingTrack(track);
  }, []);
  const sharingPlaylist = useMemo(
    () =>
      sharingPlaylistId
        ? (playlists.find((p) => p.id === sharingPlaylistId) ?? null)
        : null,
    [playlists, sharingPlaylistId],
  );
  const ownedPlaylists = useMemo(
    () =>
      playlists
        .filter((p) => !me || !p.ownerId || p.ownerId === me.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [playlists, me],
  );
  const sortedPlaylists = ownedPlaylists;
  const sharedWithMePlaylists = useMemo(
    () =>
      playlists
        .filter((p) => me && p.ownerId && p.ownerId !== me.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [playlists, me],
  );

  const aiPlaylistButton = null && (
    <button
      aria-label="Make a playlist with AI"
      title="Make a playlist with AI"
      onClick={() => void makeAiPlaylist()}
      disabled={aiBusy}
      className={`${BTN_SECONDARY} flex items-center gap-2`}
    >
      {aiBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
      <span className="max-sm:hidden">{aiBusy ? "Making playlist…" : "AI playlist"}</span>
    </button>
  );

  const sidebarInner = (
    <>
      <div className="p-6">
        <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
          Music
        </h1>
      </div>

      <nav className="flex-1 px-3 overflow-y-auto">
          <button
            onClick={() => {
              showTab("browse");
              setMobileNavOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3 h-10 rounded-xl text-sm font-medium transition-colors mb-1 ${
              tab === "browse"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
            }`}
          >
            <Flame size={18} />
            Browse
          </button>

          <button
            onClick={() => {
              showTab("search");
              setMobileNavOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3 h-10 rounded-xl text-sm font-medium transition-colors mb-1 ${
              tab === "search"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
            }`}
          >
            <Search size={18} />
            Search
          </button>

          <button
            onClick={() => {
              showTab("library");
              setMobileNavOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3 h-10 rounded-xl text-sm font-medium transition-colors mb-6 ${
              tab === "library"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
            }`}
          >
            <ListMusic size={18} />
            Your Library
          </button>

          <div className="mb-2 px-3">
            <p className="text-xs font-semibold text-(--text-muted) uppercase">
              Playlists
            </p>
          </div>

          {sortedPlaylists.map((pl) => (
            <button
              key={pl.id}
              onClick={() => {
                showTab("library");
                setViewPlaylistId(pl.id);
                setMobileNavOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-2 rounded-xl py-1.5 text-sm transition-colors mb-0.5 ${
                viewPlaylistId === pl.id
                  ? "bg-(--bg-3) text-(--bright-text)"
                  : "text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
              }`}
            >
              <div className="shrink-0">
                <PlaylistCover tracks={pl.tracks} size="sm" />
              </div>
              <span className="truncate flex-1 text-left">{pl.name}</span>
            </button>
          ))}

          {sortedPlaylists.length === 0 && (
            <div className="px-3 py-8 text-center">
              <p className="text-xs text-(--text-muted) mb-3">
                Create your first playlist
              </p>
              <button
                onClick={() => void newPlaylist()}
                className="h-8 px-3 rounded-xl bg-(--accent) text-black text-xs font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-1.5"
              >
                <Plus size={12} /> New Playlist
              </button>
            </div>
          )}
        </nav>

      <div className="p-3 border-t border-(--border-4)">
        <button
          onClick={() => setShowShortcuts(true)}
          className="w-full flex items-center gap-3 px-3 h-9 rounded-xl text-sm text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors"
        >
          <Keyboard size={16} />
          Shortcuts
        </button>
      </div>
    </>
  );

  return (
    <TrackTasteContext value={tasteActions}>
    <div
      ref={rootRef}
      className="flex h-full bg-(--bg) text-(--bright-text) overflow-hidden"
    >
      <aside className="hidden md:flex flex-col w-64 bg-(--bg-1) border-r border-(--border-4) shrink-0">
        {sidebarInner}
      </aside>

      {/* Mobile flyout — same nav as the desktop sidebar, opened by the
          hamburger in the header. */}
      <AnimatePresence>
        {mobileNavOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-40 bg-black/60 md:hidden"
              onClick={() => setMobileNavOpen(false)}
            />
            <motion.aside
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "spring", damping: 26, stiffness: 260 }}
              className="fixed top-0 left-0 bottom-0 z-50 w-72 max-w-[85%] flex flex-col bg-(--bg-1) border-r border-(--border-4) md:hidden"
            >
              {sidebarInner}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <main
        className={`flex-1 flex flex-col min-w-0 ${current ? "pb-17" : ""}`}
      >
        <header className="sticky top-0 z-20 bg-(--bg)/95 backdrop-blur-xl border-b border-(--border-4)/60">
          <div className="mx-auto w-full max-w-7xl flex items-center gap-3 px-6 h-16">
            <button
              aria-label="Menu"
              title="Menu"
              onClick={() => setMobileNavOpen(true)}
              className="md:hidden w-9 h-9 flex items-center justify-center rounded-xl text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors"
            >
              <Menu size={18} />
            </button>

            {tab === "search" && (
              <div className="flex items-center gap-3 flex-1">
                <div className="flex-1 flex items-center gap-2 h-10 px-4 rounded-xl bg-(--bg-1) border border-(--border-4) focus-within:border-(--border-2) transition-colors max-w-full">
                  <Search size={14} className="text-(--text-muted) shrink-0" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      // The results only draw on the tab itself; typing on an
                      // artist page used to update them out of sight.
                      setViewStack((st) => (st.length > 1 ? [{ type: "home" }] : st));
                    }}
                    placeholder="What do you want to listen to?"
                    className="flex-1 bg-transparent outline-none text-sm text-(--bright-text) placeholder:text-(--text-muted)"
                  />
                  {search && (
                    <button
                      aria-label="Clear search"
                      title="Clear search"
                      onClick={() => setSearch("")}
                      className="text-(--text-muted) hover:text-(--bright-text)"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <span className="text-xs text-(--text-muted)">30-second previews</span>
                {false && (
                  <SourceSwitcher currentSource={currentSource} onSwitch={setPreferredStreamSource} />
                )}
              </div>
            )}

            {tab === "library" && !viewingPlaylist && (
              <div className="flex items-center gap-2">
                {/* With their labels these three, Menu and the party button are
                    wider than a phone and the last ones were clipped; under sm
                    the labels go. */}
                <button
                  aria-label="Discover playlists"
                  title="Discover playlists"
                  onClick={() => setDiscoverOpen(true)}
                  className="h-9 px-4 rounded-xl bg-(--bg-1) border border-(--border-4) text-sm font-medium text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors flex items-center gap-2"
                >
                  <Globe2 size={14} />
                  <span className="max-sm:hidden">Discover</span>
                </button>
                <button
                  aria-label="Import playlist"
                  title="Import playlist"
                  onClick={() => setImportingPlaylist(true)}
                  className="h-9 px-4 rounded-xl bg-(--bg-1) border border-(--border-4) text-sm font-medium text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors flex items-center gap-2"
                >
                  <ListPlus size={14} />
                  <span className="max-sm:hidden">Import</span>
                </button>
                <button
                  aria-label="Create playlist"
                  title="Create playlist"
                  onClick={() => void newPlaylist()}
                  className="h-9 px-4 rounded-xl bg-(--accent) text-black text-sm font-medium hover:opacity-90 transition-opacity flex items-center gap-2"
                >
                  <Plus size={14} />
                  <span className="max-sm:hidden">Create Playlist</span>
                </button>
                {aiPlaylistButton}
              </div>
            )}

            {tab === "library" && viewingPlaylist && (
              <div className="flex items-center gap-2">
                <h1 className="font-bold">Library</h1>
              </div>
            )}

            {tab === "browse" && (
              <div className="flex items-center gap-2">
                <h1 className="font-bold">Browse</h1>
                {aiPlaylistButton}
              </div>
            )}

            <div className="relative ml-auto">
              <button
                aria-label={partyRoster ? "Listening party" : "Start a listening party"}
                onClick={() => setPartyPanelOpen((v) => !v)}
                title={partyRoster ? "Listening party" : "Start a listening party"}
                className={`h-9 px-3 flex items-center gap-2 rounded-xl text-sm font-medium transition-colors ${
                  partyRoster
                    ? "bg-(--accent)/10 text-(--accent)"
                    : "text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
                }`}
              >
                <Users size={16} />
                {partyRoster && (
                  <span className="tabular-nums">{partyRoster.members.length}</span>
                )}
              </button>

              {partyPanelOpen && (
                <div className="absolute right-0 top-full mt-2 w-72 rounded-xl border border-(--border-4) bg-(--bg-1) shadow-xl z-30 overflow-hidden">
                  {!partyRoster ? (
                    <div className="p-4">
                      <p className="text-sm font-medium text-(--bright-text) mb-1">
                        Listening party
                      </p>
                      <p className="text-xs text-(--text-muted) mb-3">
                        Listen in sync with friends — invite them from chat.
                      </p>
                      <button
                        onClick={() => {
                          dispatch({ type: "flame:party:create" });
                          setPartyPanelOpen(false);
                        }}
                        className="w-full h-9 rounded-xl bg-(--accent) text-black text-sm font-medium hover:opacity-90 transition-opacity"
                      >
                        Start party
                      </button>
                    </div>
                  ) : (
                    <div>
                      <div className="flex items-center justify-between px-4 py-3 border-b border-(--border-4)">
                        <p className="text-sm font-medium text-(--bright-text)">
                          Listening party
                        </p>
                        <button
                          aria-label="Leave party"
                          onClick={() => {
                            dispatch({ type: "flame:party:leave" });
                            setPartyPanelOpen(false);
                          }}
                          title="Leave party"
                          className="text-(--text-muted) hover:text-(--bright-text)"
                        >
                          <LogOut size={14} />
                        </button>
                      </div>
                      <div className="max-h-48 overflow-y-auto py-1">
                        {partyRoster.members.map((m) => (
                          <div
                            key={m.userId}
                            className="flex items-center gap-2.5 px-4 py-1.5 text-sm"
                          >
                            {m.avatarUrl ? (
                              <img
                                src={mediaUrl(m.avatarUrl)}
                                loading="lazy"
                                decoding="async"
                                alt=""
                                className="h-6 w-6 rounded-full object-cover"
                              />
                            ) : (
                              <div className="h-6 w-6 rounded-full bg-(--bg-2)" />
                            )}
                            <span className="flex-1 truncate text-(--text)">
                              {m.username}
                            </span>
                            {m.userId === partyRoster.hostId && (
                              <span className="text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)">
                                Host
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                      {me?.id === partyRoster.hostId && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={partyRoster.openControl}
                          onClick={() =>
                            dispatch({
                              type: "flame:party:set-open-control",
                              openControl: !partyRoster.openControl,
                            })
                          }
                          className="flex w-full items-center justify-between gap-2 px-4 py-2.5 border-t border-(--border-4) text-xs text-(--text-muted) hover:text-(--text) transition-colors"
                        >
                          Anyone can control playback
                          <span
                            className={`relative flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors ${
                              partyRoster.openControl ? "bg-(--accent)" : "bg-(--bg-3)"
                            }`}
                          >
                            <span
                              className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${
                                partyRoster.openControl ? "translate-x-4" : "translate-x-0"
                              }`}
                            />
                          </span>
                        </button>
                      )}
                      <button
                        onClick={() => {
                          try {
                            localStorage.setItem(PARTY_INVITE_KEY, partyRoster.id);
                          } catch {
                            
                          }
                          dispatch({ type: "flame:party:open-chat" });
                          setPartyPanelOpen(false);
                        }}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 border-t border-(--border-4) text-sm font-medium text-(--accent) hover:bg-(--bg-2) transition-colors"
                      >
                        <UserPlus size={14} />
                        Invite via chat
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        <div ref={mainScrollRef} className="overflow-y-auto flex-1 min-h-0">
          <div className="mx-auto w-full max-w-7xl px-6 pt-6 pb-8">
            {}
            <AnimatePresence mode="wait">
              {currentView.type === "album" && (
                <AlbumPage
                  key={`album-${currentView.id}`}
                  albumId={currentView.id}
                  current={current}
                  playing={playing}
                  onBack={navigateBack}
                  onPlay={playFromList}
                  onPlayShuffled={playShuffled}
                  onAddToQueue={addToQueue}
                  onAddAllToQueue={addAllToQueue}
                  onPlayNext={playNextInQueue}
                  onToggleFav={toggleFav}
                  isFav={(id) => favIds.has(String(id))}
                  onNavigateArtist={handleNavigateArtist}
                  onNavigateAlbum={handleNavigateAlbum}
                />
              )}
              {currentView.type === "artist" && (
                <ArtistPage
                  key={`artist-${currentView.id}`}
                  artistId={currentView.id}
                  current={current}
                  playing={playing}
                  onBack={navigateBack}
                  onPlay={playFromList}
                  onPlayShuffled={playShuffled}
                  onAddToQueue={addToQueue}
                  onPlayNext={playNextInQueue}
                  onToggleFav={toggleFav}
                  isFav={(id) => favIds.has(String(id))}
                  onNavigateAlbum={handleNavigateAlbum}
                  onNavigateArtist={handleNavigateArtist}
                  onStartRadio={isEmbedded ? startArtistRadio : undefined}
                  onOpenMix={handleOpenMix}
                />
              )}
              {currentView.type === "mix" && (
                <MixPage
                  key={`mix-${currentView.mix.key}`}
                  mix={currentView.mix}
                  onBack={navigateBack}
                  onPlay={playFromList}
                  onPlayShuffled={playShuffled}
                  onSave={(name, tracks) => {
                    if (createPlaylist(name, tracks.map(ownTrack))) showToast(`Saved "${name}" to your library`);
                  }}
                  renderRows={(list) =>
                    list.map((t, i) => (
                      <TrackRow
                        key={`${t.id}-${i}`}
                        track={t}
                        list={list}
                        index={i}
                        active={current?.id === t.id}
                        playing={current?.id === t.id && playing}
                        onPlay={playFromList}
                        onAddToPlaylist={handleAddToPlaylist}
                        onAddToQueue={addToQueue}
                        onPlayNext={playNextInQueue}
                        onToggleFav={toggleFav}
                        isFav={favIds.has(String(t.id))}
                        onNavigateArtist={handleNavigateArtist}
                        onNavigateAlbum={handleNavigateAlbum}
                      />
                    ))
                  }
                />
              )}
            </AnimatePresence>

            {}
            {currentView.type === "home" && (
            <AnimatePresence mode="wait">
              {tab === "search" ? (
                <motion.div
                  key="search"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                  className="h-full"
                >
                  {!search.trim() ? (
                    <div className="text-(--text-muted) text-sm py-16 text-center">
                      Start typing to search.
                    </div>
                  ) : searchResultTracks.length === 0 && searchResultAlbums.length === 0 && searchResultArtists.length === 0 && !searching ? (
                    <div className="text-(--text-muted) text-sm py-16 text-center">
                      No results for "{search.trim()}"
                    </div>
                  ) : (
                    <>
                      <p className="text-xs text-(--text-muted) mb-4">
                        {searching ? "Searching…" : `${searchResultTracks.length} tracks`}
                      </p>

                      {}
                      {searchResultArtists.length > 0 && (
                        <div className="mb-6">
                          <h3 className="text-sm font-semibold text-(--bright-text) mb-3">Artists</h3>
                          <div className="flex gap-4 overflow-x-auto px-1 pt-2 pb-2 scrollbar-none">
                            {searchResultArtists.map((a) => (
                              <button
                                key={a.id}
                                onClick={() => navigateTo({ type: "artist", id: a.id })}
                                className="flex flex-col items-center gap-2 shrink-0 w-20 group"
                              >
                                <div className="w-16 h-16 rounded-full overflow-hidden bg-(--bg-2) group-hover:ring-2 ring-(--accent) transition-all">
                                  {a.picture ? (
                                    <img src={artworkUrl(a.picture)} decoding="async" loading="lazy" alt={a.name} className="w-full h-full object-cover" />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center">
                                      <ChevronRight size={16} className="text-(--text-muted) opacity-30" />
                                    </div>
                                  )}
                                </div>
                                <span className="text-xs text-(--text-muted) group-hover:text-(--bright-text) text-center leading-tight truncate w-full transition-colors">
                                  {a.name}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {}
                      {searchResultAlbums.length > 0 && (
                        <div className="mb-6">
                          <h3 className="text-sm font-semibold text-(--bright-text) mb-3">Albums</h3>
                          <div className="flex gap-3 overflow-x-auto px-1 pt-2 pb-2 scrollbar-none">
                            {searchResultAlbums.map((a) => (
                              <button
                                key={a.id}
                                onClick={() => navigateTo({ type: "album", id: a.id })}
                                className="flex flex-col gap-1.5 shrink-0 w-28 text-left group"
                              >
                                <div className="w-28 h-28 rounded-xl overflow-hidden bg-(--bg-2) group-hover:ring-2 ring-(--accent) transition-all">
                                  {a.cover ? (
                                    <img src={artworkUrl(a.cover)} decoding="async" loading="lazy" alt={a.title} className="w-full h-full object-cover" />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center">
                                      <Disc3 size={28} className="text-(--text-muted) opacity-30" />
                                    </div>
                                  )}
                                </div>
                                <p className="text-xs font-medium text-(--bright-text) truncate leading-tight">{a.title}</p>
                                <p className="text-xs text-(--text-muted) truncate">{a.artist.name}</p>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {}
                      {searchResultTracks.length > 0 && (
                        <div>
                          {(searchResultAlbums.length > 0 || searchResultArtists.length > 0) && (
                            <h3 className="text-sm font-semibold text-(--bright-text) mb-3">Tracks</h3>
                          )}
                          <div className="flex flex-col">
                            {searchResultTracks.map((t, i) => (
                              <TrackRow
                                key={t.id}
                                track={t}
                                list={searchResultTracks}
                                index={i}
                                active={current?.id === t.id}
                                playing={current?.id === t.id && playing}
                                onPlay={playFromList}
                                onAddToPlaylist={handleAddToPlaylist}
                                onAddToQueue={addToQueue}
                                onPlayNext={playNextInQueue}
                                onToggleFav={toggleFav}
                                isFav={favIds.has(String(t.id))}
                                onNavigateArtist={handleNavigateArtist}
                                onNavigateAlbum={handleNavigateAlbum}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </motion.div>
              ) : tab === "library" ? (
                viewingPlaylist ? (
                  <PlaylistDetail
                    key={`pl-${viewingPlaylist.id}`}
                    playlist={viewingPlaylist}
                    current={current}
                    playing={playing}
                    onBack={() => setViewPlaylistId(null)}
                    onPlay={playFromList}
                    onPlayShuffled={playShuffled}
                    onRemove={(trackId) =>
                      removeTrackFromPlaylist(viewingPlaylist.id, trackId)
                    }
                    onRename={() => void renamePlaylist(viewingPlaylist)}
                    onDelete={() => void deletePlaylist(viewingPlaylist)}
                    onAddToPlaylist={handleAddToPlaylist}
                    onAddToQueue={addToQueue}
                    onPlayNext={playNextInQueue}
                    isOwner={!me || !viewingPlaylist.ownerId || viewingPlaylist.ownerId === me.id}
                    onShare={() => setSharingPlaylistId(viewingPlaylist.id)}
                    onNavigateAlbum={handleNavigateAlbum}
                    onNavigateArtist={handleNavigateArtist}
                  />
                ) : (
                  <motion.div
                    key="library"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.16 }}
                  >
                    {sortedPlaylists.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-(--border-4) p-10 text-center mb-8">
                        <p className="text-sm text-(--text-muted) mb-4">
                          No playlists yet.
                        </p>
                        <button
                          onClick={() => void newPlaylist()}
                          className="h-10 px-5 rounded-xl bg-(--accent) text-black text-sm font-medium hover:opacity-90 transition-opacity inline-flex items-center gap-2"
                        >
                          <Plus size={14} /> Create Playlist
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-4 mb-8">
                        {sortedPlaylists.map((pl) => (
                          <PlaylistCard
                            key={pl.id}
                            playlist={pl}
                            onOpen={setViewPlaylistId}
                          />
                        ))}
                      </div>
                    )}

                    {sharedWithMePlaylists.length > 0 && (
                      <>
                        <div className="mb-3">
                          <h2 className="text-lg font-bold text-(--bright-text) flex items-center gap-2">
                            <Share2 size={16} className="text-(--accent)" />
                            Shared with me
                          </h2>
                        </div>
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-4 mb-8">
                          {sharedWithMePlaylists.map((pl) => (
                            <PlaylistCard
                              key={pl.id}
                              playlist={pl}
                              onOpen={setViewPlaylistId}
                            />
                          ))}
                        </div>
                      </>
                    )}

                    {recent.length > 0 && (
                      <HorizontalRow
                        label="Recently played"
                        icon={<Clock size={13} />}
                        tracks={recentRow}
                        current={current}
                        playing={playing}
                        onPlay={playFromList}
                        onAddToPlaylist={handleAddToPlaylist}
                        onAddToQueue={addToQueue}
                        onPlayNext={playNextInQueue}
                        onToggleFav={toggleFav}
                        favIds={favIds}
                        onNavigateArtist={handleNavigateArtist}
                        onNavigateAlbum={handleNavigateAlbum}
                      />
                    )}

                    {token && (
                      <TasteSection
                        onFeedback={sendTaste}
                        onToast={showToast}
                        onNavigateArtist={handleNavigateArtist}
                      />
                    )}

                    <div className="mb-3">
                      <h2 className="text-lg font-bold text-(--bright-text) flex items-center gap-2">
                        <Heart size={16} className="text-(--accent)" />
                        Liked Songs
                        <span className="text-sm font-normal text-(--text-muted)">
                          {favList.length}
                        </span>
                      </h2>
                    </div>
                    {favList.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-(--border-4) p-10 text-center">
                        <p className="text-sm text-(--text-muted)">
                          Nothing here yet. Heart a track to save it.
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col">
                        {favList.map((t, i) => (
                          <TrackRow
                            key={t.id}
                            track={t}
                            list={favList}
                            index={i}
                            active={current?.id === t.id}
                            playing={current?.id === t.id && playing}
                            onPlay={playFromList}
                            onAddToPlaylist={handleAddToPlaylist}
                            onAddToQueue={addToQueue}
                            onPlayNext={playNextInQueue}
                            onToggleFav={toggleFav}
                            isFav={true}
                            onNavigateArtist={handleNavigateArtist}
                            onNavigateAlbum={handleNavigateAlbum}
                          />
                        ))}
                      </div>
                    )}
                  </motion.div>
                )
              ) : (
                <motion.div
                  key="browse"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                >
                  {token && (
                    <MadeForYou
                      dj={isEmbedded && !partyRoster ? dj : null}
                      onStartDj={startDj}
                      onStopDj={stopDj}
                      onPlay={playFromList}
                      onOpen={handleOpenMix}
                      onToast={showToast}
                    />
                  )}
                  {recent.length > 0 && (
                    <HorizontalRow
                      label="Recently played"
                      icon={<Clock size={13} />}
                      tracks={recentRow}
                      current={current}
                      playing={playing}
                      onPlay={playFromList}
                      onAddToPlaylist={handleAddToPlaylist}
                      onAddToQueue={addToQueue}
                      onPlayNext={playNextInQueue}
                      onNavigateArtist={handleNavigateArtist}
                      onNavigateAlbum={handleNavigateAlbum}
                    />
                  )}
                  <AlbumRow
                    label="New albums"
                    icon={<Disc3 size={13} />}
                    albums={browseAlbums}
                    loading={!browseLoaded}
                    onOpen={handleNavigateAlbum}
                    onNavigateArtist={handleNavigateArtist}
                  />
                  {BROWSE_ROWS.map((r) => (
                    <HorizontalRow
                      key={r.key}
                      label={r.label}
                      icon={r.icon}
                      tracks={browse[r.key] ?? []}
                      loading={!browseLoaded}
                      current={current}
                      playing={playing}
                      onPlay={playFromList}
                      onAddToPlaylist={handleAddToPlaylist}
                      onAddToQueue={addToQueue}
                      onPlayNext={playNextInQueue}
                      onToggleFav={toggleFav}
                      favIds={favIds}
                      onNavigateArtist={handleNavigateArtist}
                      onNavigateAlbum={handleNavigateAlbum}
                    />
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
            )}
          </div>
        </div>
      </main>

      <AnimatePresence>
        {current && (
          <PlayerBar
            track={current}
            playing={playing}
            loading={loadingTrack}
            progressStore={progressStore}
            duration={duration}
            volume={volume}
            muted={muted}
            onPlayPause={togglePlayPause}
            onPrev={playPrev}
            onNext={playNext}
            onSeek={seekTo}
            onVolume={changeVolume}
            onToggleMute={toggleMute}
            onToggleQueue={() => setQueueOpen((o) => !o)}
            queueOpen={queueOpen}
            shuffle={shuffle}
            onToggleShuffle={toggleShuffle}
            repeat={repeat}
            onToggleRepeat={toggleRepeat}
            isFav={isFavCurrent}
            onToggleFav={() => current && toggleFav(current)}
            onExpand={() => setExpandedOpen(true)}
            onDownload={handleDownloadTrack}
            sleepMinsLeft={sleepMinsLeft}
            onAddToPlaylist={handleAddToPlaylist}
            onNavigateArtist={handleNavigateArtist}
            onNavigateAlbum={handleNavigateAlbum}
            dj={isEmbedded ? dj : undefined}
            onStopDj={stopDj}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {expandedOpen && current && (
          <ExpandedPlayer
            track={current}
            playing={playing}
            progressStore={progressStore}
            duration={duration}
            volume={volume}
            muted={muted}
            shuffle={shuffle}
            repeat={repeat}
            isFav={isFavCurrent}
            sleepMinsLeft={sleepMinsLeft}
            onPlayPause={togglePlayPause}
            onPrev={playPrev}
            onNext={playNext}
            onSeek={seekTo}
            onVolume={changeVolume}
            onToggleMute={toggleMute}
            onToggleShuffle={toggleShuffle}
            onToggleRepeat={toggleRepeat}
            onToggleFav={() => toggleFav(current)}
            onClose={() => setExpandedOpen(false)}
            onOpenSleepTimer={() => {
              setExpandedOpen(false);
              setSleepTimerOpen(true);
            }}
            onToggleQueue={() => setQueueOpen((o) => !o)}
            onShareTrack={handleShareTrack}
            onDownload={handleDownloadTrack}
            onNavigateAlbum={(id) => {
              setExpandedOpen(false);
              handleNavigateAlbum(id);
            }}
            onNavigateArtist={(id) => {
              setExpandedOpen(false);
              handleNavigateArtist(id);
            }}
            eq={eq}
            onAddToPlaylist={handleAddToPlaylist}
            dj={isEmbedded ? dj : undefined}
            onStopDj={stopDj}
          />
        )}
      </AnimatePresence>

      <QueuePanel
        open={queueOpen}
        raised={expandedOpen}
        queue={queue}
        index={index}
        playing={playing}
        onClose={() => setQueueOpen(false)}
        onSelect={(i) => {
          if (isEmbedded) {
            dispatch({ type: "flame:music:select-index", index: i });
            return;
          }
          setIndex(i);
        }}
        onRemove={removeFromQueue}
        onReorder={reorderQueue}
        onClear={clearQueue}
        favIds={favIds}
        onToggleFav={toggleFav}
        onAddToPlaylist={handleAddToPlaylist}
        onNavigateArtist={(id) => {
          setQueueOpen(false);
          setExpandedOpen(false);
          handleNavigateArtist(id);
        }}
        onNavigateAlbum={(id) => {
          setQueueOpen(false);
          setExpandedOpen(false);
          handleNavigateAlbum(id);
        }}
        djOn={dj.on}
      />

      <AnimatePresence>
        {addingTrack && (
          <AddToPlaylistModal
            track={addingTrack}
            playlists={sortedPlaylists}
            onClose={() => setAddingTrack(null)}
            onAdd={(plId) => {
              addTrackToPlaylist(plId, addingTrack);
              setAddingTrack(null);
            }}
            onCreateNew={() => {
              void newPlaylist(addingTrack);
              setAddingTrack(null);
            }}
          />
        )}
        {sharingPlaylist && (
          <ShareCollaboratorsModal
            key="share-pl"
            playlist={sharingPlaylist}
            onClose={() => setSharingPlaylistId(null)}
            onAdd={(username) => addPlaylistCollaborator(sharingPlaylist.id, username)}
            onRemove={(userId) => removePlaylistCollaborator(sharingPlaylist.id, userId)}
            isOwner={!!me && sharingPlaylist.ownerId === me.id}
            onTogglePublic={(v) => setPlaylistPublic(sharingPlaylist.id, v)}
          />
        )}
        {discoverOpen && (
          <DiscoverPlaylistsModal
            key="discover-pl"
            onClose={() => setDiscoverOpen(false)}
          />
        )}
        {importingPlaylist && (
          <ImportPlaylistModal
            onClose={() => setImportingPlaylist(false)}
            onImport={(name, tracks) => {
              createPlaylist(name, tracks);
              setImportingPlaylist(false);
            }}
          />
        )}
        {sleepTimerOpen && (
          <SleepTimerModal
            onClose={() => setSleepTimerOpen(false)}
            onSet={(mins) => {
              if (mins === 0) {
                setSleepEndsAt(null);
                showToast("Sleep timer cancelled");
              } else {
                setSleepEndsAt(Date.now() + mins * 60 * 1000);
                showToast(`Sleep timer set for ${mins} minutes`);
              }
            }}
          />
        )}
        {showShortcuts && (
          <KeyboardShortcutsModal onClose={() => setShowShortcuts(false)} />
        )}
      </AnimatePresence>

      {paletteWanted && (
        <Suspense fallback={null}>
          <CommandPalette
            playing={playing}
            shuffle={shuffle}
            muted={muted}
            volume={volume}
            onPlayPause={togglePlayPause}
            onNext={playNext}
            onPrev={playPrev}
            onToggleShuffle={toggleShuffle}
            onToggleRepeat={toggleRepeat}
            onToggleMute={toggleMute}
            onSetVolume={changeVolume}
            onClearQueue={() => {
              clearQueue();
              showToast("Queue cleared");
            }}
            onPlayTrack={(track, list) => playFromList(track, list)}
            onOpenQueue={() => setQueueOpen(true)}
            onOpenSleepTimer={() => setSleepTimerOpen(true)}
            onOpenExpanded={() => { if (current) setExpandedOpen(true); }}
            isHidden={isTabHidden}
          />
        </Suspense>
      )}

      <AnimatePresence>
        {toastMsg && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            transition={{ duration: 0.18 }}
            className="fixed bottom-28 left-1/2 -translate-x-1/2 z-50 bg-(--bg-1) border border-(--border-3) text-(--bright-text) text-xs font-medium px-4 py-2.5 rounded-xl shadow-xl shadow-black/30 whitespace-nowrap max-w-[calc(100%-2rem)] truncate"
          >
            {toastMsg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </TrackTasteContext>
  );
}
