import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { appRoot } from "../lib/app-root";
import { FERN } from "../lib/brand";

export type MenuEntry =
  | {
      label: string;
      icon: ReactNode;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** Selecting leaves the menu up: the row reports its own progress in
       * its label (a lookup) and the caller closes when that settles. */
      keepOpen?: boolean;
    }
  | { label: string; icon: ReactNode; slider: { value: number; max: number; onChange: (v: number) => void } }
  | "divider";

// Right-click menu for chat messages, channels and categories, and for music
// tracks. The caller owns every handler and builds the item list; this only
// positions, dismisses and draws it.
export default function ContextMenu({
  x,
  y,
  header,
  reactions,
  onReact,
  items,
  footer,
  onClose,
  panelClass = "w-52",
}: {
  x: number;
  y: number;
  header?: ReactNode;
  reactions?: { emoji: string; src: string; mine: boolean }[];
  onReact?: (emoji: string) => void;
  items: (MenuEntry | false)[];
  /** Drawn under the rows, for a control that is not one of them (a button
   * that is held down, in the shell's site popover). */
  footer?: ReactNode;
  onClose: () => void;
  /** The panel's width class. */
  panelClass?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // offsetWidth/Height, not getBoundingClientRect: the entry animation starts
  // scaled down, which would under-measure and let the menu clip the edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    // On the app root, not window: the closed shadow root retargets e.target
    // to the host for outside listeners, so `contains` never matched and the
    // menu unmounted before its own buttons could receive the click.
    const root = appRoot();
    const onDown = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // pointerdown, not mousedown: a touch scroll never sends mousedown, which
    // left the menu floating over the list it was opened from. The wheel goes
    // through the same test so a menu taller than the screen can be scrolled.
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("wheel", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("wheel", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return createPortal(
    <motion.div
      ref={ref}
      role="menu"
      initial={{ opacity: 0, scale: FERN ? 0.95 : 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      // Plays only where the caller wraps the menu in AnimatePresence.
      exit={FERN ? { opacity: 0, scale: 0.95 } : undefined}
      transition={{ duration: FERN ? 0.15 : 0.1 }}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className={`fixed z-50 max-h-[calc(100dvh-1rem)] ${panelClass} ${
        FERN
          ? "origin-top-left overflow-y-auto rounded-3xl border border-(--border-4) bg-(--bg-base)/80 p-1.5 shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl outline-none"
          : "glass-pane origin-top-left overflow-y-auto rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-2xl"
      }`}
    >
      {header && <div className={FERN ? "px-2.5 py-1.5 text-[13px]" : "px-2 py-1.5"}>{header}</div>}
      {!!reactions?.length && (
        <div className="flex gap-1 p-1">
          {reactions.map((r) => (
            <button
              key={r.emoji}
              type="button"
              aria-label={`React with ${r.emoji}`}
              title={r.emoji}
              onClick={() => {
                onClose();
                onReact?.(r.emoji);
              }}
              className={`flex h-8 flex-1 items-center justify-center rounded-lg transition-colors ${
                r.mine ? "bg-(--accent)/15 hover:bg-(--accent)/25" : "bg-(--bg-2) hover:bg-(--bg-3)"
              }`}
            >
              <img src={r.src} alt={r.emoji} draggable={false} className="h-5 w-5" />
            </button>
          ))}
        </div>
      )}
      {items.map((it, i) =>
        !it ? null : it === "divider" ? (
          <div key={i} className={FERN ? "mx-2 my-1 h-px bg-(--border-4)" : "my-1 h-px bg-(--border-4)"} />
        ) : "slider" in it ? (
          // Not a menuitem and doesn't close on change: dragging fires onChange
          // many times and the user wants to hear the result before leaving.
          <label
            key={i}
            className={FERN ? "block px-2.5 py-1.5 text-[13px] text-(--text)" : "block rounded-md px-2 py-1.5 text-xs text-(--text)"}
          >
            <span className={FERN ? "mb-1 flex items-center gap-2.5" : "mb-1 flex items-center gap-2"}>
              {it.icon}
              <span className="flex-1">{it.label}</span>
              <span className="text-[11px] tabular-nums text-(--text-muted)">{it.slider.value}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={it.slider.max}
              value={it.slider.value}
              onChange={(e) => it.slider.onChange(Number(e.target.value))}
              aria-label={it.label}
              className="h-1 w-full cursor-pointer accent-(--accent)"
            />
          </label>
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              if (!it.keepOpen) onClose();
              it.onSelect();
            }}
            className={`${
              FERN
                ? "flex w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none touch:py-2.5"
                : "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors disabled:opacity-50 disabled:pointer-events-none touch:py-2.5"
            } ${
              it.danger
                ? "text-rose-400 hover:bg-rose-500/15"
                : FERN
                  ? "text-(--text) hover:bg-(--bright-text)/10 hover:text-(--bright-text)"
                  : "text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
            }`}
          >
            {it.icon}
            {it.label}
          </button>
        ),
      )}
      {footer}
    </motion.div>,
    appRoot(),
  );
}
