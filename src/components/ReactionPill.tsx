import { useState } from "react";
import { createPortal } from "react-dom";
import { appRoot } from "../lib/app-root";
import { safeAvatarUrl } from "../lib/artwork";
import StillImg from "./StillImg";

export type Reactor = { id: string; name: string; avatar: string };

const CARD_WIDTH = 224;
const MAX_ROWS = 8;

// Hover state lives here rather than in Chat.tsx so entering a pill does not
// re-render the whole message list.
export default function ReactionPill({
  emoji,
  src,
  reactors,
  mine,
  onToggle,
}: {
  emoji: string;
  src: string;
  reactors: Reactor[];
  mine: boolean;
  onToggle: () => void;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const more = reactors.length - MAX_ROWS;
  // ponytail: fixed guess at the card's height (header + 8 rows + footer);
  // measure it like ContextMenu does if rows ever grow.
  const below = !!anchor && anchor.top < 260;

  return (
    <>
      <button
        onClick={onToggle}
        onMouseEnter={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setAnchor(null)}
        onWheel={() => setAnchor(null)}
        aria-label={`${emoji}: ${reactors.map((r) => r.name).join(", ")}`}
        className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-colors ${
          mine
            ? "border-(--accent) bg-(--accent)/15 text-(--bright-text) hover:bg-(--accent)/25"
            : "border-(--border-4) bg-(--bg-2) text-(--text-muted) hover:border-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
        }`}
      >
        <StillImg
          src={src}
          alt={emoji}
          draggable={false}
          loading="lazy"
          decoding="async"
          className="h-3.5 w-3.5 object-contain"
        />
        <span className="flex -space-x-1">
          {reactors.slice(0, 3).map((r) => (
            <img
              key={r.id}
              src={safeAvatarUrl(r.avatar)}
              alt=""
              draggable={false}
              loading="lazy"
              decoding="async"
              className="h-4 w-4 rounded-full object-cover ring-2 ring-(--bg-2)"
            />
          ))}
        </span>
        <span>{reactors.length}</span>
      </button>
      {/* Portaled: the message list scrolls and would clip an absolute card
          on messages near its top edge. */}
      {anchor &&
        createPortal(
          <div
            style={{
              left: Math.max(8, Math.min(anchor.left, window.innerWidth - CARD_WIDTH - 8)),
              top: below ? anchor.bottom + 6 : anchor.top - 6,
            }}
            className={`pointer-events-none fixed z-50 w-56 rounded-xl border border-(--border-4) bg-(--bg-1) p-2 shadow-xl ${
              below ? "" : "-translate-y-full"
            }`}
          >
            <div className="mb-1.5 flex items-center gap-2 border-b border-(--border-4) pb-1.5">
              <img src={src} alt={emoji} draggable={false} className="h-6 w-6 object-contain" />
              <span className="text-xs font-semibold text-(--bright-text)">
                {reactors.length === 1 ? "1 reaction" : `${reactors.length} reactions`}
              </span>
            </div>
            {reactors.slice(0, MAX_ROWS).map((r) => (
              <div key={r.id} className="flex items-center gap-2 py-0.5 text-xs text-(--text)">
                <img
                  src={safeAvatarUrl(r.avatar)}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  draggable={false}
                  className="h-5 w-5 shrink-0 rounded-full object-cover"
                />
                <span className="truncate">{r.name}</span>
              </div>
            ))}
            {more > 0 && <p className="py-0.5 text-[11px] text-(--text-muted)">and {more} more</p>}
            <p className="mt-1.5 text-[10px] text-(--text-muted)">
              {mine ? "Click to remove yours" : "Click to add yours"}
            </p>
          </div>,
          appRoot(),
        )}
    </>
  );
}
