import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Film } from "lucide-react";
import { authHeaders } from "../../lib/session";
import { giphyStillUrl } from "../../lib/giphy";
import StillImg from "../StillImg";

interface Gif {
  id: string;
  title: string;
  url: string;
}

/** Same Giphy search the channel picker uses (`/api/giphy`); picking sends the
 * id, never the URL, so the server decides what a GIF is. */
export default function DmGifPicker({ onPick }: { onPick: (gifId: string) => void }) {
  const [query, setQuery] = useState("");
  const [gifs, setGifs] = useState<Gif[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(
      async () => {
        setLoading(true);
        try {
          const res = await fetch(`/api/giphy?q=${encodeURIComponent(query.trim())}`, { headers: authHeaders() });
          if (!cancelled && res.ok) setGifs(await res.json());
        } catch {
          /* the empty state covers it */
        } finally {
          if (!cancelled) setLoading(false);
        }
      },
      query ? 350 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  return (
    <motion.div
      className="absolute bottom-full left-2 right-2 z-30 mb-2 flex max-h-80 flex-col overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) shadow-xl sm:left-4 sm:right-4"
      initial={{ opacity: 0, scale: 0.95, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.95, y: 4 }}
      transition={{ duration: 0.12 }}
    >
      <div className="flex items-center gap-2 border-b border-(--border-4) p-2">
        <Film size={15} className="shrink-0 text-(--text-muted)" />
        <input
          // Not on touch: the keyboard would cover the grid.
          autoFocus={!window.matchMedia("(hover: none)").matches}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search Giphy…"
          className="h-8 flex-1 rounded-md bg-(--bg-2) px-2 text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted)"
        />
        <span className="pr-1 text-[10px] text-(--text-muted)">via GIPHY</span>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {gifs.length === 0 ? (
          <p className="py-6 text-center text-xs text-(--text-muted)">{loading ? "Loading…" : "No GIFs found."}</p>
        ) : (
          <div className="columns-3 gap-2 [&>button]:mb-2">
            {gifs.map((g) => (
              <button
                key={g.id}
                onClick={() => onPick(g.id)}
                className="block w-full break-inside-avoid overflow-hidden rounded-lg border border-(--border-4) hover:border-(--accent)"
              >
                <StillImg src={g.url} still={giphyStillUrl(g.url)} alt={g.title || "GIF"} loading="lazy" decoding="async" className="w-full" />
              </button>
            ))}
          </div>
        )}
      </div>
    </motion.div>
  );
}
