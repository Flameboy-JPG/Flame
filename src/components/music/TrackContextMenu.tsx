import { useContext, useEffect, useRef, useState } from "react";
import {
  Play,
  ListStart,
  ListEnd,
  Plus,
  Heart,
  Download,
  Share2,
  User,
  Disc3,
  ExternalLink,
  X,
  Radio,
  ListMusic,
  ThumbsDown,
  Ban,
} from "lucide-react";
import ContextMenu, { type MenuEntry } from "../ContextMenu";
import { albumIdFor, artistIdFor, hasArtistPage, type Track } from "../../lib/music";
import { primaryArtist } from "../../lib/taste";
import { TrackTasteContext } from "./trackTaste";

export interface TrackContextMenuProps {
  track: Track | null;
  x: number;
  y: number;
  isFav?: boolean;
  onClose: () => void;
  onPlay?: () => void;
  onPlayNext?: () => void;
  onAddToQueue?: () => void;
  onAddToPlaylist?: () => void;
  onToggleFav?: () => void;
  onDownload?: () => void;
  onShare?: () => void;
  onNavigateArtist?: (id: number) => void;
  onNavigateAlbum?: (id: number) => void;
  onRemove?: () => void;
  removeLabel?: string;
  /** Opened from a drawer drawn over a modal (the queue over the full
   * player), which the menu's usual z-50 would sit under. */
  raised?: boolean;
}

// The track's actions as an entry list for the shared ContextMenu, which
// positions, dismisses and draws it inside the shadow root.
export default function TrackContextMenu({
  track,
  x,
  y,
  isFav,
  onClose,
  onPlay,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onToggleFav,
  onDownload,
  onShare,
  onNavigateArtist,
  onNavigateAlbum,
  onRemove,
  removeLabel = "Remove",
  raised,
}: TrackContextMenuProps) {
  // Start radio, the artist's mix, Not interested and Don't play, from the Music page.
  const { startRadio, artistMix, notInterested, hideArtist } = useContext(TrackTasteContext);
  // A track without Tidal ids is looked up by name; the menu stays open and
  // says what it is doing until the page opens or nothing matched.
  const [finding, setFinding] = useState<Partial<Record<"album" | "artist", "busy" | "missing">>>({});
  // Closed while looking (Escape, a click outside): the answer is dropped
  // rather than opening a page the listener has dismissed.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const goTo = (kind: "album" | "artist", open?: (id: number) => void) => async () => {
    if (!track || !open || finding[kind] === "busy") return;
    setFinding((f) => ({ ...f, [kind]: "busy" }));
    const id = await (kind === "album" ? albumIdFor(track) : artistIdFor(track));
    if (!mounted.current) return;
    if (!id) return setFinding((f) => ({ ...f, [kind]: "missing" }));
    open(id);
    onClose();
  };
  const goToLabel = (kind: "album" | "artist", idle: string) =>
    finding[kind] === "busy" ? `Finding ${kind}…` : finding[kind] === "missing" ? `No ${kind} page found` : idle;

  if (!track) return null;

  const artist = !!onNavigateArtist && hasArtistPage(track);
  const album = !!onNavigateAlbum && !!(track.albumId || track.album);

  const items: (MenuEntry | false)[] = [
    "divider",
    !!onPlay && { label: "Play now", icon: <Play size={14} />, onSelect: onPlay },
    !!onPlayNext && { label: "Play next", icon: <ListStart size={14} />, onSelect: onPlayNext },
    !!onAddToQueue && { label: "Add to queue", icon: <ListEnd size={14} />, onSelect: onAddToQueue },
    !!startRadio && { label: "Start radio", icon: <Radio size={14} />, onSelect: () => startRadio(track) },
    !!artistMix &&
      hasArtistPage(track) &&
      !!primaryArtist(track.artist) && {
        label: `${primaryArtist(track.artist)} mix`,
        icon: <ListMusic size={14} />,
        onSelect: () => artistMix(track),
      },
    "divider",
    !!onAddToPlaylist && { label: "Add to playlist", icon: <Plus size={14} />, onSelect: onAddToPlaylist },
    !!onToggleFav && {
      label: isFav ? "Unlike" : "Like",
      icon: (
        <Heart
          size={14}
          fill={isFav ? "currentColor" : "none"}
          className={isFav ? "text-(--accent)" : undefined}
        />
      ),
      onSelect: onToggleFav,
    },
    (!!notInterested || !!hideArtist) && "divider",
    !!notInterested && {
      label: "Not interested",
      icon: <ThumbsDown size={14} />,
      onSelect: () => notInterested(track),
    },
    !!hideArtist && {
      label: `Don't play ${primaryArtist(track.artist)}`,
      icon: <Ban size={14} />,
      onSelect: () => hideArtist(track),
    },
    (artist || album) && "divider",
    artist && {
      label: goToLabel("artist", `Go to ${track.artist.split(/, | & /)[0]}`),
      icon: <User size={14} />,
      onSelect: goTo("artist", onNavigateArtist),
      keepOpen: true,
    },
    album && {
      label: goToLabel("album", "Go to album"),
      icon: <Disc3 size={14} />,
      onSelect: goTo("album", onNavigateAlbum),
      keepOpen: true,
    },
    "divider",
    !!onShare && { label: "Copy link", icon: <Share2 size={14} />, onSelect: onShare },
    !!onDownload && { label: "Download", icon: <Download size={14} />, onSelect: onDownload },
    track.source === "tidal" &&
      !!track.id && {
        label: "Open in Tidal",
        icon: <ExternalLink size={14} />,
        onSelect: () => {
          window.open(`https://listen.tidal.com/track/${track.id}`, "_blank");
        },
      },
    !!onRemove && "divider",
    !!onRemove && { label: removeLabel, icon: <X size={14} />, danger: true, onSelect: onRemove },
  ];

  return (
    <ContextMenu
      x={x}
      y={y}
      onClose={onClose}
      items={items}
      panelClass={raised ? "w-52 z-[100]" : undefined}
      header={
        <>
          <p className="truncate text-sm font-medium text-(--bright-text)">{track.title}</p>
          <p className="truncate text-xs text-(--text-muted)">{track.artist}</p>
        </>
      }
    />
  );
}
