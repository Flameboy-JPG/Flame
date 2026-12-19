import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type KeyboardEvent,
} from "react";
import Fuse from "fuse.js";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  VolumeX,
  Volume2,
  ListMusic,
  Trash2,
  Timer,
  Keyboard,
  Music,
  Mic2,
  Search,
  X,
  Heart
} from "lucide-react";
import { artworkUrl, type Track } from "../../lib/music";
import { fmtTime } from "../../lib/duration";



interface Command {
  id: string;
  group: string;
  label: string;
  keywords?: string[];
  shortcut?: string;
  icon: React.ReactNode;
  action: () => void;
}

interface Props {
  
  playing: boolean;
  shuffle: boolean;
  muted: boolean;
  volume: number;
  
  onPlayPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onToggleMute: () => void;
  onSetVolume: (v: number) => void;
  onClearQueue: () => void;
  onPlayTrack: (track: Track, queue: Track[]) => void;
  onOpenQueue: () => void;
  onOpenSleepTimer: () => void;
  onOpenExpanded: () => void;
  /** True while the page is mounted but display:none behind another tab. */
  isHidden?: () => boolean;
}



function debounce<T extends (...args: Parameters<T>) => void>(
  fn: T,
  ms: number,
): (...args: Parameters<T>) => void {
  let t: ReturnType<typeof setTimeout>;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

async function fetchTracks(query: string, signal: AbortSignal): Promise<Track[]> {
  const url = new URL("/api/music/search", window.location.origin);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "6");
  const r = await fetch(url, { signal });
  if (!r.ok) return [];
  const data = (await r.json()) as { items?: Track[] };
  return data.items ?? [];
}



const ICON_SIZE = 15;
const icons: Record<string, React.ReactNode> = {
  play: <Play size={ICON_SIZE} />,
  pause: <Pause size={ICON_SIZE} />,
  prev: <SkipBack size={ICON_SIZE} />,
  next: <SkipForward size={ICON_SIZE} />,
  shuffle: <Shuffle size={ICON_SIZE} />,
  repeat: <Repeat size={ICON_SIZE} />,
  mute: <VolumeX size={ICON_SIZE} />,
  volume: <Volume2 size={ICON_SIZE} />,
  queue: <ListMusic size={ICON_SIZE} />,
  trash: <Trash2 size={ICON_SIZE} />,
  heart: <Heart size={ICON_SIZE} />,
  timer: <Timer size={ICON_SIZE} />,
  keyboard: <Keyboard size={ICON_SIZE} />,
  lyrics: <Mic2 size={ICON_SIZE} />,
  music: <Music size={ICON_SIZE} />,
};



export default function CommandPalette({
  playing,
  shuffle,
  muted,
  volume,
  onPlayPause,
  onNext,
  onPrev,
  onToggleShuffle,
  onToggleRepeat,
  onToggleMute,
  onSetVolume,
  onClearQueue,
  onPlayTrack,
  onOpenQueue,
  onOpenSleepTimer,
  onOpenExpanded,
  isHidden,
}: Props) {
  // Music.tsx mounts this on the first Ctrl+K (the chunk is lazy), so it
  // starts open; closed, that first press would do nothing.
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [trackResults, setTrackResults] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  

  const buildCommands = useCallback((): Command[] => [
    {
      id: "play-pause",
      group: "Playback",
      label: playing ? "Pause" : "Play",
      keywords: ["play", "pause", "toggle", "resume"],
      shortcut: "Space",
      icon: playing ? icons.pause : icons.play,
      action: onPlayPause,
    },
    {
      id: "play-next",
      group: "Playback",
      label: "Next track",
      keywords: ["next", "skip", "forward"],
      shortcut: "⇧→",
      icon: icons.next,
      action: onNext,
    },
    {
      id: "play-prev",
      group: "Playback",
      label: "Previous track",
      keywords: ["previous", "back", "rewind"],
      shortcut: "⇧←",
      icon: icons.prev,
      action: onPrev,
    },
    {
      id: "play-shuffle",
      group: "Playback",
      label: shuffle ? "Disable shuffle" : "Enable shuffle",
      keywords: ["shuffle", "random"],
      shortcut: "S",
      icon: icons.shuffle,
      action: onToggleShuffle,
    },
    {
      id: "play-repeat",
      group: "Playback",
      label: "Toggle repeat",
      keywords: ["repeat", "loop"],
      shortcut: "R",
      icon: icons.repeat,
      action: onToggleRepeat,
    },
    {
      id: "play-mute",
      group: "Playback",
      label: muted ? "Unmute" : "Mute",
      keywords: ["mute", "unmute", "sound", "volume", "silent"],
      shortcut: "M",
      icon: muted ? icons.mute : icons.volume,
      action: onToggleMute,
    },
    {
      id: "play-vol-up",
      group: "Playback",
      label: "Volume up",
      keywords: ["volume", "louder"],
      shortcut: "↑",
      icon: icons.volume,
      action: () => onSetVolume(Math.min(1, volume + 0.1)),
    },
    {
      id: "play-vol-down",
      group: "Playback",
      label: "Volume down",
      keywords: ["volume", "quieter", "softer"],
      shortcut: "↓",
      icon: icons.volume,
      action: () => onSetVolume(Math.max(0, volume - 0.1)),
    },
    {
      id: "queue-open",
      group: "Queue",
      label: "Open queue",
      keywords: ["queue", "list", "up next"],
      shortcut: "Q",
      icon: icons.queue,
      action: onOpenQueue,
    },
    {
      id: "queue-clear",
      group: "Queue",
      label: "Clear queue",
      keywords: ["clear", "wipe", "empty", "queue"],
      icon: icons.trash,
      action: onClearQueue,
    },
    {
      id: "view-expanded",
      group: "View",
      label: "Open fullscreen player",
      keywords: ["fullscreen", "expand", "immersive", "cover"],
      icon: icons.music,
      action: onOpenExpanded,
    },
    {
      id: "view-lyrics",
      group: "View",
      label: "Open lyrics",
      keywords: ["lyrics", "words", "text", "karaoke"],
      shortcut: "L",
      icon: icons.lyrics,
      action: onOpenExpanded,
    },
    {
      id: "sleep-timer",
      group: "Utility",
      label: "Set sleep timer",
      keywords: ["sleep", "timer", "auto stop"],
      icon: icons.timer,
      action: onOpenSleepTimer,
    },
    {
      id: "shortcuts",
      group: "Utility",
      label: "Keyboard shortcuts",
      keywords: ["keyboard", "shortcuts", "hotkeys", "bindings"],
      icon: icons.keyboard,
      action: () => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "?", bubbles: true }),
        );
      },
    },
  ], [playing, shuffle, muted, volume, onPlayPause, onNext, onPrev, onToggleShuffle, onToggleRepeat, onToggleMute, onSetVolume, onClearQueue, onOpenQueue, onOpenSleepTimer, onOpenExpanded]);

  

  const fuse = useRef<Fuse<Command>>(new Fuse<Command>([], {
    keys: [
      { name: "label", weight: 0.6 },
      { name: "keywords", weight: 0.3 },
      { name: "group", weight: 0.1 },
    ],
    threshold: 0.4,
    ignoreLocation: true,
  }));

  const commands = buildCommands();

  
  useEffect(() => {
    fuse.current.setCollection(buildCommands());
  
  }, [playing, shuffle, muted, volume]);

  

  const openPalette = useCallback(() => {
    setOpen(true);
    setQuery("");
    setTrackResults([]);
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  const closePalette = useCallback(() => {
    setOpen(false);
    setQuery("");
    setTrackResults([]);
    abortRef.current?.abort();
  }, []);

  
  useEffect(() => {
    const handler = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        // Ctrl+K belongs to whichever tab is on screen; opening the palette
        // (and swallowing the key) from a hidden Music tab broke it elsewhere.
        if (isHidden?.()) return;
        e.preventDefault();
        if (open) closePalette();
        else openPalette();
      }
      if (e.key === "Escape" && open) closePalette();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, openPalette, closePalette, isHidden]);

  

  const doMusicSearch = useCallback(
    debounce(async (q: string) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setSearching(true);
      try {
        const results = await fetchTracks(q, ctrl.signal);
        setTrackResults(results);
      } catch {
        
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 280),
    [],
  );

  const handleInput = (value: string) => {
    setQuery(value);
    setSelectedIndex(0);
    if (value.trim().length >= 2) doMusicSearch(value.trim());
    else {
      abortRef.current?.abort();
      setTrackResults([]);
      setSearching(false);
    }
  };

  

  const filteredCommands = query.trim()
    ? fuse.current.search(query.trim()).map((r) => r.item)
    : commands.filter((c) =>
        [
          "play-pause",
          "play-next",
          "play-prev",
          "play-shuffle",
          "queue-open",
          "view-expanded",
          "view-lyrics",
          "sleep-timer",
          "shortcuts",
        ].includes(c.id),
      );

  type FlatItem =
    | { kind: "command"; data: Command }
    | { kind: "track"; data: Track };

  const flatItems: FlatItem[] = [
    ...filteredCommands.map((c) => ({ kind: "command" as const, data: c })),
    ...trackResults.map((t) => ({ kind: "track" as const, data: t })),
  ];

  

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, flatItems.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = flatItems[selectedIndex];
      if (!item) return;
      if (item.kind === "command") {
        item.data.action();
      } else {
        onPlayTrack(item.data, trackResults);
      }
      closePalette();
    }
  };

  
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${selectedIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  

  const grouped: Record<string, Command[]> = {};
  for (const cmd of filteredCommands) {
    (grouped[cmd.group] ??= []).push(cmd);
  }

  

  if (!open) return null;

  let globalIdx = 0;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center bg-black/50 px-4 pt-[15vh] backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePalette();
      }}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"
      >
        {}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-(--border-4)">
          <Search size={16} className="text-(--text-muted) shrink-0" />
          <input
            ref={inputRef}
            // openPalette() focuses on a toggle; the first open never calls it.
            autoFocus
            value={query}
            onChange={(e) => handleInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search commands or music…"
            className="flex-1 bg-transparent text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none"
          />
          {query && (
            <button
              aria-label="Clear search"
              title="Clear search"
              onClick={() => handleInput("")}
              className="text-(--text-muted) hover:text-(--bright-text) transition-colors"
            >
              <X size={14} />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] text-(--text-muted) border border-(--border-4)">
            Esc
          </kbd>
        </div>

        {}
        <div ref={listRef} className="max-h-[400px] overflow-y-auto py-1.5">
          {}
          {Object.entries(grouped).map(([group, cmds]) => (
            <div key={group}>
              <p className="px-4 pt-2 pb-1 text-[10px] font-semibold text-(--text-muted)">
                {group}
              </p>
              {cmds.map((cmd) => {
                const idx = globalIdx++;
                const active = idx === selectedIndex;
                return (
                  <button
                    key={cmd.id}
                    data-idx={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      cmd.action();
                      closePalette();
                    }}
                    className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                      active
                        ? "bg-(--bg-3) text-(--bright-text)"
                        : "text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                    }`}
                  >
                    <span className="w-4 shrink-0 flex items-center justify-center text-(--text-muted)">
                      {cmd.icon}
                    </span>
                    <span className="flex-1 text-sm">{cmd.label}</span>
                    {cmd.shortcut && (
                      <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] text-(--text-muted) border border-(--border-4)">
                        {cmd.shortcut}
                      </kbd>
                    )}
                  </button>
                );
              })}
            </div>
          ))}

          {}
          {(trackResults.length > 0 || searching) && (
            <div>
              <p className="px-4 pt-2 pb-1 text-[10px] font-semibold text-(--text-muted)">
                Tracks
              </p>
              {searching && trackResults.length === 0 && (
                <p className="px-4 py-2 text-sm text-(--text-muted)">Searching…</p>
              )}
              {trackResults.map((track) => {
                const idx = globalIdx++;
                const active = idx === selectedIndex;
                return (
                  <button
                    key={track.id}
                    data-idx={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      onPlayTrack(track, trackResults);
                      closePalette();
                    }}
                    className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${
                      active
                        ? "bg-(--bg-3) text-(--bright-text)"
                        : "text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                    }`}
                  >
                    {track.artwork ? (
                      <img
                        src={artworkUrl(track.artwork)}
                        loading="lazy"
                        decoding="async"
                        alt=""
                        className="w-8 h-8 rounded-md object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-md bg-(--bg-3) flex items-center justify-center shrink-0">
                        <Music size={12} className="text-(--text-muted)" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">{track.title}</p>
                      <p className="text-xs text-(--text-muted) truncate">{track.artist}</p>
                    </div>
                    {track.duration > 0 && (
                      <span className="text-xs text-(--text-muted) shrink-0 tabular-nums">
                        {fmtTime(track.duration)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {}
          {flatItems.length === 0 && !searching && query.trim() && (
            <p className="px-4 py-6 text-sm text-center text-(--text-muted)">
              No results for "{query}"
            </p>
          )}
        </div>

        {}
        <div className="px-4 py-2 border-t border-(--border-4) flex items-center gap-3 text-[10px] text-(--text-muted)">
          <span>↑↓ navigate</span>
          <span>↵ select</span>
          <span>Esc close</span>
        </div>
      </div>
    </div>
  );
}
