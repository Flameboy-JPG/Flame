import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Disc3 } from "lucide-react";
import { artworkUrl, type ClientAlbum } from "../../lib/music";

/** A browse row of albums, drawn like the track rows beside it; a card opens
 * the album page. */
export default function AlbumRow({
  label,
  icon,
  albums,
  loading,
  onOpen,
  onNavigateArtist,
}: {
  label: string;
  icon: React.ReactNode;
  albums: ClientAlbum[];
  loading?: boolean;
  onOpen: (id: number) => void;
  onNavigateArtist?: (id: number) => void;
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
  }, [albums, updateArrows]);

  const scroll = (dir: 1 | -1) =>
    scrollRef.current?.scrollBy({ left: dir * scrollRef.current.clientWidth * 0.85, behavior: "smooth" });

  if (!loading && albums.length === 0) return null;

  const arrow = "w-6 h-6 rounded-xl bg-(--bg-1) border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center transition-colors";

  return (
    <div className="mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-(--bright-text) flex items-center gap-2">
          <span className="text-(--text-muted)">{icon}</span>
          {label}
        </h2>
        <div className="flex items-center gap-1">
          <button onClick={() => scroll(-1)} disabled={!canLeft} aria-label="Scroll left" title="Scroll left" className={arrow}>
            <ChevronLeft size={12} />
          </button>
          <button onClick={() => scroll(1)} disabled={!canRight} aria-label="Scroll right" title="Scroll right" className={arrow}>
            <ChevronRight size={12} />
          </button>
        </div>
      </div>
      <div ref={scrollRef} onScroll={updateArrows} className="flex gap-3 pt-1 overflow-x-auto pb-2 scroll-smooth scrollbar-none">
        {loading
          ? Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="shrink-0 w-44 aspect-square rounded-xl bg-(--bg-1) border border-(--border-4) animate-pulse" />
            ))
          : albums.map((a) => (
              <div key={a.id} className="group shrink-0 w-40 sm:w-44 text-left">
                <button type="button" onClick={() => onOpen(a.id)} className="block w-full text-left">
                  <div className="relative aspect-square rounded-xl overflow-hidden bg-(--bg-2) border border-(--border-4) group-hover:border-(--border-2) transition-colors">
                    {a.cover ? (
                      <img src={artworkUrl(a.cover)} alt={a.title} loading="lazy" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-(--text-muted)">
                        <Disc3 size={28} />
                      </div>
                    )}
                  </div>
                  <p className="mt-2.5 px-0.5 text-sm font-medium truncate text-(--bright-text)">{a.title}</p>
                </button>
                <div className="px-0.5 mt-0.5 text-xs text-(--text-muted) truncate">
                  {onNavigateArtist && a.artist.id ? (
                    <button
                      type="button"
                      onClick={() => onNavigateArtist(a.artist.id)}
                      className="max-w-full truncate text-left hover:text-(--bright-text) hover:underline transition-colors"
                    >
                      {a.artist.name}
                    </button>
                  ) : (
                    <span>{a.artist.name}</span>
                  )}
                </div>
              </div>
            ))}
      </div>
    </div>
  );
}
