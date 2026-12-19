import { Fragment, useEffect, useRef, useState } from "react";
import { albumIdFor, artistIdFor, hasArtistPage, type Track } from "../../lib/music";

// Splits Tidal's comma-joined artist credits ("ericdoa, glaive") while keeping
// single names that contain ", The " ("Tyler, The Creator") intact.
const MULTI_ARTIST_SPLIT = /,\s*(?!the\b)/i;

function SingleLink({
  label,
  kind,
  lookup,
  onNavigate,
  className = "",
  hoverClass = "hover:text-(--bright-text)",
  inline = false,
}: {
  label: string;
  kind: "album" | "artist";
  lookup: () => Promise<number | null>;
  onNavigate: (id: number) => void;
  className?: string;
  hoverClass?: string;
  inline?: boolean;
}) {
  const [state, setState] = useState<"idle" | "finding" | "missing">("idle");
  // A lookup that answers after the list is gone must not pull the listener
  // to a page they have moved on from.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <button
      type="button"
      aria-busy={state === "finding"}
      title={state === "missing" ? `No ${kind} page for this track` : undefined}
      onClick={async (e) => {
        // Not `disabled` while looking: a disabled button's second click
        // would land on the row underneath and play the track.
        e.stopPropagation();
        if (state === "finding") return;
        setState("finding");
        const id = await lookup();
        if (!mounted.current) return;
        setState(id ? "idle" : "missing");
        if (id) onNavigate(id);
      }}
      className={`${inline ? "inline" : "max-w-full truncate text-left"} transition-colors ${state === "finding" ? "opacity-50 cursor-progress" : ""} ${
        state === "missing" ? "cursor-not-allowed" : `${hoverClass} hover:underline`
      } ${className}`}
    >
      {label}
    </button>
  );
}

/** A track's album or artist name that opens its page. A track from a source
 * without Tidal ids is looked up by name on click, so the link shows it is
 * busy while it looks and says so when nothing matched, rather than a click
 * that silently does nothing. */
export default function TrackLink({
  track,
  kind,
  onNavigate,
  className = "",
  hoverClass = "hover:text-(--bright-text)",
}: {
  track: Track;
  kind: "album" | "artist";
  onNavigate?: (id: number) => void;
  className?: string;
  hoverClass?: string;
}) {
  const label = kind === "album" ? track.album : track.artist;
  if (!label) return null;
  const linkable = kind === "album" || hasArtistPage(track);
  if (!onNavigate || !linkable) return <span className={className}>{label}</span>;

  if (kind === "album") {
    return (
      <SingleLink
        label={label}
        kind="album"
        lookup={() => albumIdFor(track)}
        onNavigate={onNavigate}
        className={className}
        hoverClass={hoverClass}
      />
    );
  }

  const names = label
    .split(MULTI_ARTIST_SPLIT)
    .map((n) => n.trim())
    .filter(Boolean);

  if (names.length <= 1) {
    return (
      <SingleLink
        label={label}
        kind="artist"
        lookup={() => artistIdFor(track)}
        onNavigate={onNavigate}
        className={className}
        hoverClass={hoverClass}
      />
    );
  }

  return (
    <span className={`inline-block max-w-full truncate align-bottom ${className}`}>
      {names.map((name, i) => (
        <Fragment key={`${name}-${i}`}>
          {i > 0 && <span className="pointer-events-none">, </span>}
          <SingleLink
            label={name}
            kind="artist"
            lookup={() =>
              i === 0 && track.artistId
                ? Promise.resolve(track.artistId)
                : artistIdFor({ artist: name, artistId: undefined })
            }
            onNavigate={onNavigate}
            hoverClass={hoverClass}
            inline
          />
        </Fragment>
      ))}
    </span>
  );
}
