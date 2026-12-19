import { useEffect, useState } from "react";
import { ListMusic } from "lucide-react";
import {
  cardSurface,
  cardSurfaceSunken,
  useCardHasGradient,
} from "../lib/cardSurface";

interface PlaylistRow {
  id: string;
  name: string;
  trackCount: number;
  cover: string | null;
  updatedAt: string;
}

// Renders the user's public playlists inline in a profile popover. Clicking
// a card asks the shell to navigate into /music at that playlist. Empty
// state is silent — no card, no header, no wasted vertical space.
export default function PublicPlaylistStrip({
  username,
}: {
  username: string;
}) {
  const [rows, setRows] = useState<PlaylistRow[] | null>(null);
  // Translucent when this strip sits on a gradient profile card.
  const grad = useCardHasGradient();

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    fetch(`/api/users/${encodeURIComponent(username)}/playlists`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d: PlaylistRow[]) => {
        if (!cancelled) setRows(Array.isArray(d) ? d : []);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [username]);

  if (!rows || rows.length === 0) return null;

  return (
    <div className="mt-4">
      <p className="mb-1.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
        Public playlists
      </p>
      <div className="-mx-1 flex gap-2 overflow-x-auto scrollbar-none px-1 pb-1">
        {rows.map((pl) => (
          <button
            key={pl.id}
            type="button"
            onClick={() =>
              window.__cherriNavigate?.(`cherri://music?playlist=${pl.id}`)
            }
            className={`group flex w-32 shrink-0 flex-col overflow-hidden rounded-xl ${cardSurface(grad, "bg-(--bg-2) border border-(--border-4)")} text-left ${grad ? "hover:border-white/25" : "hover:border-(--border-2)"}`}
          >
            <div className={`flex h-20 w-full items-center justify-center ${cardSurfaceSunken(grad)}`}>
              {pl.cover ? (
                <img
                  src={pl.cover}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
              ) : (
                <ListMusic
                  size={22}
                  className="text-(--text-muted) opacity-60"
                />
              )}
            </div>
            <div className="p-2">
              <p className="truncate text-xs font-medium text-(--bright-text)">
                {pl.name}
              </p>
              <p className="text-[10px] text-(--text-muted)">
                {pl.trackCount} track{pl.trackCount === 1 ? "" : "s"}
              </p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
