import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import { appRoot, deepActiveElement } from "../lib/app-root";
import { clamp } from "../lib/clamp";
import { preferredPopupSize } from "../lib/popupSize";
import { SCHEME } from "../lib/internalPages";
import { Blocks, ChevronDown, Puzzle, Settings } from "lucide-react";
import type { Sapphire, InstalledExtensionSummary } from "@x8r/sapphire";

// With Fern's look, the corner of the toolbar buttons beside these: a pill
// on Fern, and whatever --radius-chip says where a site sets it.
const BUTTON_RADIUS = typeof __FERN__ !== "undefined" && __FERN__ ? "var(--radius-chip, 999px)" : "8px";

interface ExtensionToolbarProps {
  sapphire: Sapphire | null;
  activeTabId: number;
  /** Opens the extensions page. Left out, it opens as a shell tab. */
  onOpenManager?: () => void;
  /** One button that lists every enabled extension, with the first few given
   * a button of their own before it. */
  compact?: boolean;
  /** Classes of the compact bar's buttons. */
  triggerClassName?: string;
}

const VISIBLE_COUNT = 4;
// The compact bar's own buttons, beside the one that opens the list. The
// list still names every extension: these are the first few, one press away.
const COMPACT_VISIBLE = 3;
const DEFAULT_POPUP_SIZE = { width: 320, height: 420 };



// Chrome's own limits for a popup.
const MIN_POPUP_SIZE = { width: 25, height: 25 };
const MAX_POPUP_SIZE = { width: 800, height: 600 };

const COMPACT_ROW =
  "flex w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-[13px] text-(--text) outline-none transition-colors hover:bg-(--bright-text)/10 hover:text-(--bright-text) active:scale-[0.98]";

function ExtensionIconButton({
  ext,
  active,
  onClick,
  buttonRef,
  compactClass,
}: {
  ext: InstalledExtensionSummary;
  active: boolean;
  onClick: () => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  /** Set in the compact bar: the classes of its round buttons. */
  compactClass?: string;
}) {
  // The compact bar's button: named by a tooltip like its neighbours, not by
  // `title`, and gone below lg, where the bar has no room beside the address
  // and the list is still one press away.
  if (compactClass)
    return (
      <button
        ref={buttonRef}
        type="button"
        aria-label={ext.title || ext.name}
        data-tip={ext.title || ext.name}
        aria-pressed={active}
        onClick={onClick}
        // No tooltip while its popup is open: it would sit half under it.
        className={`${compactClass} relative max-lg:hidden ${active ? "bg-(--bg-2) text-(--bright-text)" : "tip"}`}
      >
        {ext.iconUrl ? (
          <img src={ext.iconUrl} alt="" className="size-4 object-contain" />
        ) : (
          <Puzzle size={16} />
        )}
        {ext.badgeText && (
          <span
            className={`pointer-events-none absolute right-0.5 bottom-0.5 min-w-2.5 rounded-full px-0.5 py-px text-center text-[7px] leading-none font-bold text-white ${
              ext.badgeColor ? "" : "bg-rose-500"
            }`}
            style={ext.badgeColor ? { background: ext.badgeColor } : undefined}
          >
            {ext.badgeText}
          </span>
        )}
      </button>
    );
  return (
    <button
      ref={buttonRef}
      type="button"
      title={ext.title || ext.name}
      onClick={onClick}
      className={`relative w-7 h-7 flex items-center justify-center transition-colors shrink-0 ${
        active
          ? "bg-(--bg-3) text-(--bright-text)"
          : "text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
      }`}
      style={{ borderRadius: BUTTON_RADIUS }}
    >
      {ext.iconUrl ? (
        <img src={ext.iconUrl} alt="" className="w-4 h-4 object-contain" />
      ) : (
        <Puzzle size={13} strokeWidth={2} />
      )}
      {ext.badgeText && (
        <span
          className="absolute bottom-0 right-0 text-[7px] font-bold leading-none px-0.5 py-px pointer-events-none"
          style={{
            background: ext.badgeColor || "#ef4444",
            color: "#fff",
            borderRadius: "3px",
            minWidth: "8px",
            textAlign: "center",
          }}
        >
          {ext.badgeText}
        </span>
      )}
    </button>
  );
}

export default function ExtensionToolbar({
  sapphire,
  activeTabId,
  onOpenManager,
  compact,
  triggerClassName,
}: ExtensionToolbarProps) {
  const [extensions, setExtensions] = useState<InstalledExtensionSummary[]>(
    [],
  );
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [popup, setPopup] = useState<{
    extId: string;
    anchor: DOMRect;
  } | null>(null);
  const [popupSize, setPopupSize] = useState(DEFAULT_POPUP_SIZE);

  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const overflowRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const popupResizeObserverRef = useRef<ResizeObserver | null>(null);

  const refresh = useCallback(() => {
    if (!sapphire) return;
    setExtensions(sapphire.getInstalledExtensions().filter((e) => e.enabled));
  }, [sapphire]);

  useEffect(() => {
    refresh();
    if (!sapphire) return;
    return sapphire.onChange(refresh);
  }, [sapphire, refresh]);

  useEffect(() => {
    if (popup) return;
    popupResizeObserverRef.current?.disconnect();
    popupResizeObserverRef.current = null;
  }, [popup]);

  // Dismissal listens on the app root, for both layouts. Seen from document,
  // the closed shadow root retargets e.target to its host, so no press ever
  // counts as inside: a list or popup closes on the press and its own button
  // opens it again on the click, and a row held past the list's exit never
  // gets its click at all.
  useEffect(() => {
    if (!overflowOpen && !popup) return;
    const root = appRoot();
    const close = () => {
      setOverflowOpen(false);
      setPopup(null);
    };
    const onDown = (e: Event) => {
      const target = e.target as Node;
      if (overflowRef.current?.contains(target)) return;
      if (popupRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      // An inline button closes or swaps the popup itself, on its click.
      if (Object.values(buttonRefs.current).some((el) => el?.contains(target)))
        return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    // A press inside a page's frame never reaches the app root; focus going
    // to that frame is the only sign. The popup is a frame itself, so using it
    // takes the focus too: it closes only for a frame that is not its own.
    let focused = deepActiveElement();
    const closeForPage = () => {
      const now = deepActiveElement();
      if (now === focused) return;
      focused = now;
      if (now instanceof HTMLIFrameElement && !popupRef.current?.contains(now)) setPopup(null);
    };
    const onBlur = () => {
      setOverflowOpen(false);
      // The frame is the active element only once the blur has been handled.
      setTimeout(closeForPage, 0);
    };
    // From the popup's frame to a page's the window was never focused in
    // between, so nothing fires: there is only the active element to watch.
    const watch = popup ? window.setInterval(closeForPage, 200) : 0;
    root.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearInterval(watch);
      root.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [overflowOpen, popup]);

  const handleClick = async (ext: InstalledExtensionSummary) => {
    setOverflowOpen(false);
    if (!sapphire) return;
    if (popup?.extId === ext.id) {
      setPopup(null);
      return;
    }
    if (!ext.hasPopup) {
      sapphire.triggerActionClicked(ext.id, activeTabId);
      return;
    }
    // An extension in the list has no button of its own, so its popup hangs
    // from the button that opened the list. So does one whose button is not
    // drawn (the compact bar hides them in a narrow window): a hidden
    // button's box is all zeros.
    const own = buttonRefs.current[ext.id];
    const btn = own && own.offsetParent !== null ? own : triggerRef.current;
    if (!btn) return;
    popupResizeObserverRef.current?.disconnect();
    popupResizeObserverRef.current = null;
    setPopupSize(DEFAULT_POPUP_SIZE);
    setPopup({ extId: ext.id, anchor: btn.getBoundingClientRect() });
  };

  if (!compact && (!sapphire || extensions.length === 0)) return null;

  // The compact bar's list names every extension, by name: the order they
  // arrive in changes between a fresh install and a reload, and with only a
  // few given a button, which few should not depend on that.
  const listed = compact
    ? [...extensions].sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name))
    : extensions;
  const visible = listed.slice(0, compact ? COMPACT_VISIBLE : VISIBLE_COUNT);
  const overflow = compact ? listed : extensions.slice(VISIBLE_COUNT);
  const activePopupExt = popup
    ? extensions.find((e) => e.id === popup.extId)
    : null;

  return (
    <div className="relative flex items-center gap-0.5 shrink-0">
      {visible.map((ext) => (
        <ExtensionIconButton
          key={ext.id}
          ext={ext}
          active={popup?.extId === ext.id}
          buttonRef={(el) => {
            buttonRefs.current[ext.id] = el;
          }}
          onClick={() => void handleClick(ext)}
          compactClass={compact ? triggerClassName : undefined}
        />
      ))}

      {compact && (
        <button
          ref={triggerRef}
          type="button"
          aria-label="Extensions"
          aria-expanded={overflowOpen}
          data-tip="Extensions"
          onClick={() => {
            // A popup hangs from this same button and would cover the list.
            setPopup(null);
            setOverflowOpen((v) => !v);
          }}
          className={`${triggerClassName ?? ""} tip`}
        >
          <Blocks size={16} />
        </button>
      )}

      {!compact && overflow.length > 0 && (
        <button
          ref={triggerRef}
          type="button"
          title="More extensions"
          onClick={() => {
            // An open popup hangs from this button or one beside it and is
            // drawn over the list, so it goes first.
            setPopup(null);
            setOverflowOpen((v) => !v);
          }}
          className="w-6 h-7 flex items-center justify-center text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors shrink-0"
          style={{ borderRadius: BUTTON_RADIUS }}
        >
          <ChevronDown size={13} strokeWidth={2.2} />
        </button>
      )}

      <AnimatePresence>
        {overflowOpen && (compact || overflow.length > 0) && (
          <motion.div
            ref={overflowRef}
            initial={{ opacity: 0, scale: 0.95, y: compact ? 0 : -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: compact ? 0 : -4 }}
            transition={compact ? { duration: 0.15 } : { type: "spring", duration: 0.2, bounce: 0.2 }}
            className={
              compact
                ? "absolute top-full right-0 z-40 mt-2 flex w-72 origin-top-right flex-col rounded-3xl border border-(--border-4) bg-(--bg-base)/80 p-1.5 shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl outline-none"
                : "absolute top-full right-0 mt-1 z-40 w-52 bg-(--bg-1) border border-(--border-4) rounded-lg shadow-2xl p-1 flex flex-col gap-0.5"
            }
          >
            {compact && overflow.length === 0 && (
              <p className="px-2.5 py-1.5 text-[13px] text-(--text-muted)">No enabled extensions</p>
            )}
            {overflow.map((ext) => (
              <button
                key={ext.id}
                onClick={() => void handleClick(ext)}
                className={
                  compact
                    ? COMPACT_ROW
                    : "flex items-center gap-2 px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                }
                style={compact ? undefined : { borderRadius: "6px" }}
              >
                {ext.iconUrl ? (
                  <img src={ext.iconUrl} alt="" className="w-3.5 h-3.5 object-contain shrink-0" />
                ) : (
                  <Puzzle size={compact ? 14 : 12} strokeWidth={2} className="shrink-0" />
                )}
                <span className="truncate">{ext.name}</span>
              </button>
            ))}
            <div className={compact ? "mx-2 my-1 h-px bg-(--border-4)" : "my-0.5 border-t border-(--border-4)"} />
            <button
              onClick={() => {
                setOverflowOpen(false);
                if (onOpenManager) onOpenManager();
                else window.__cherriOpenTab?.(SCHEME + "extensions");
              }}
              className={
                compact
                  ? COMPACT_ROW
                  : "px-2 py-1.5 text-left text-[11px] text-(--text-muted) hover:text-(--bright-text) transition-colors"
              }
            >
              {compact && <Settings size={14} className="shrink-0" />}
              Manage extensions
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Portalled out of the address bar. This popup is positioned in viewport
          coordinates (an anchor rect from getBoundingClientRect), and a
          backdrop-filter on any ancestor (the toolbar was a .glass-pane once)
          makes that ancestor the containing block for fixed descendants,
          offsetting the popup by its own origin. The app root is unfiltered,
          so `fixed` resolves against the viewport whatever the bars do;
          targeting it rather than document.body also keeps the popup inside the
          shadow root instead of leaking it into the light DOM. */}
      {createPortal(
        <AnimatePresence>
          {popup && activePopupExt && (
            <motion.div
              ref={popupRef}
            initial={{ opacity: 0, scale: 0.95, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: -6 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.2 }}
            className="fixed z-50 border border-(--border-4) rounded-lg shadow-2xl overflow-hidden"
            style={{
              top: popup.anchor.bottom + 6,
              // Right-anchored to its button, which on a phone is nearer the
              // left edge than the popup is wide.
              right: Math.max(
                8,
                Math.min(
                  window.innerWidth - popup.anchor.right,
                  window.innerWidth - popupSize.width - 8,
                ),
              ),
              maxWidth: "calc(100vw - 16px)",
              
              
              
              
              
              background: "#fff",
            }}
          >
            {/* Keyed by extension. Going straight from one popup to another
                keeps this element, and the mount below runs once per element,
                so the second button showed the first extension's popup. */}
            <iframe
              key={popup.extId}
              title={activePopupExt.name}
              className="block"
              style={{
                width: popupSize.width,
                maxWidth: "100%",
                // Never past the bottom of the window: the frame scrolls there,
                // where the wrapper would only cut it off.
                height: Math.max(
                  MIN_POPUP_SIZE.height,
                  Math.min(popupSize.height, window.innerHeight - popup.anchor.bottom - 16),
                ),
                border: "none",
                background: "#fff",
              }}
              ref={(el) => {
                if (!el || el.dataset.mounted) return;
                el.dataset.mounted = "1";
                // The mount only starts the navigation: the document in the
                // frame when it resolves is still the blank one, and measuring
                // that left the popup at a size its page never asked for. So
                // the page is measured each time one loads.
                const fit = () => {
                  popupResizeObserverRef.current?.disconnect();
                  popupResizeObserverRef.current = null;
                  let doc: Document | null = null;
                  try {
                    doc = el.contentDocument;
                  } catch {
                    // A page on another origin cannot be read; keep the size.
                  }
                  // The blank document has a body with margins and nothing in
                  // it, and would shrink the popup to a dot while its page loads.
                  if (!doc?.documentElement || doc.location.href === "about:blank") return;
                  const page = doc;
                  const measure = () => {
                    const want = preferredPopupSize(page);
                    if (!want) return;
                    const next = {
                      width: clamp(want.width, MIN_POPUP_SIZE.width, MAX_POPUP_SIZE.width),
                      height: clamp(want.height, MIN_POPUP_SIZE.height, MAX_POPUP_SIZE.height),
                    };
                    setPopupSize((prev) =>
                      prev.width === next.width && prev.height === next.height ? prev : next,
                    );
                  };
                  // The body as well as the root: a root with a height of its
                  // own does not change when what is in it does.
                  const observer = new ResizeObserver(measure);
                  observer.observe(page.documentElement);
                  if (page.body) observer.observe(page.body);
                  popupResizeObserverRef.current = observer;
                  measure();
                };
                el.addEventListener("load", fit);
                void sapphire?.mountExtensionPopup(el, popup.extId, activeTabId).then((mounted) => {
                  if (mounted) fit();
                });
              }}
            />
          </motion.div>
          )}
        </AnimatePresence>,
        appRoot(),
      )}
    </div>
  );
}
