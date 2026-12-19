import { Check, Loader2, Plus, Puzzle, Search, Star, Trash2, Upload, X } from "lucide-react";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { NAME } from "../lib/brand";
import {
  ACCENT_TAG,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  ERROR_BANNER,
  FERN_PAGE_TITLE,
  FERN_PAGE_WIDE,
  FERN_SEARCH,
  btnDense,
} from "../lib/ui";
import { useSpotlight } from "./Fx";

// The look's arrangement of the extensions page: a title, a search pill, then
// the store and what is installed as two grids of cards.
// src/pages/Extensions.tsx keeps Sapphire, the store requests and every
// handler; this file only draws what it is handed.

const PAGE: Variants = {
  hidden: { opacity: 0, y: -10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.45,
      ease: [0.2, 0, 0, 1],
      staggerChildren: 0.065,
      delayChildren: 0.03,
    },
  },
};

const BLOCK: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

// Fern lights a card under the pointer. Cherri outlines its cards instead, as
// it does everywhere: the glow was not wanted there, and a card of --bg-2 with
// neither is hard to tell from the page.
const CARD_EDGE = __FERN_BRAND__ ? "spot" : "border border-(--border-4)";

const GRID = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3";
const TILE = `${CARD_EDGE} flex items-center gap-3 rounded-3xl bg-(--bg-2) p-3`;
const TILE_ICON =
  "flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[18px] bg-(--bg-3) text-2xl";
const HEADING = "px-1 text-sm font-semibold text-(--bright-text)";
const EMPTY = "rounded-3xl bg-(--bg-2) px-4 py-10 text-center text-[13px] text-(--text-muted)";
// On a card a control sits one step up the ladder and is filled, not outlined.
const ON_CARD =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-pill px-3 text-[13px] font-medium transition-[background-color,scale] active:scale-95 disabled:pointer-events-none disabled:opacity-50";
const ON_CARD_REST = `${ON_CARD} bg-(--bg-3) text-(--bright-text) hover:bg-(--bg-4)`;
const ON_CARD_GOOD = `${ON_CARD} bg-emerald-500/15 text-emerald-400`;

export interface StoreItem {
  id: string;
  name: string;
  icon: string;
  subtitle: string;
  rating?: string | null;
}

export interface InstalledItem {
  id: string;
  name: string;
  /** "v1.2 · MV3" */
  detail: string;
  enabled: boolean;
}

interface Props {
  error: string | null;
  /** Why nothing can be installed yet, or null once Sapphire is there. */
  waiting: "loading" | "outside" | null;
  signedIn: boolean;
  onSignIn: () => void;
  query: string;
  onQuery: (q: string) => void;
  searching: boolean;
  searchMode: boolean;
  searchError: string | null;
  items: StoreItem[];
  installedIds: Set<string>;
  /** The id (or file name) being installed. Everything else waits for it. */
  installing: string | null;
  onAdd: (item: StoreItem) => void;
  installed: InstalledItem[];
  onToggle: (id: string, enabled: boolean) => void;
  onRemove: (id: string) => void;
  onLoadFile: () => void;
}

export default function ExtensionsLayout({
  error,
  waiting,
  signedIn,
  onSignIn,
  query,
  onQuery,
  searching,
  searchMode,
  searchError,
  items,
  installedIds,
  installing,
  onAdd,
  installed,
  onToggle,
  onRemove,
  onLoadFile,
}: Props) {
  const still = useReducedMotion();
  const store = useSpotlight<HTMLDivElement>();
  const mine = useSpotlight<HTMLDivElement>();
  const blocked = waiting !== null || installing !== null;

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-(--bg) text-(--text)">
      <motion.div
        variants={PAGE}
        initial={still ? false : "hidden"}
        animate="shown"
        className={FERN_PAGE_WIDE}
      >
        <motion.header variants={BLOCK}>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className={FERN_PAGE_TITLE}>Extensions</h1>
            <span className={ACCENT_TAG}>Experimental</span>
          </div>
          <p className="mt-1 text-[13px] text-(--text-muted)">
            {`Install Chrome Web Store extensions into ${NAME}. Sapphire supports a subset of the extension APIs, so not everything will run perfectly.`}
          </p>
        </motion.header>

        {error && (
          <div role="alert" className={ERROR_BANNER}>
            {error}
          </div>
        )}
        {waiting && (
          <p className="px-1 text-[13px] text-(--text-muted)">
            {waiting === "loading" ? (
              <span className="shimmer">Loading extensions…</span>
            ) : (
              `Sapphire hasn't initialized yet. Open this page inside ${NAME}.`
            )}
          </p>
        )}

        {signedIn ? (
          <>
            <motion.label variants={BLOCK} className={FERN_SEARCH}>
              <Search size={16} className="shrink-0" />
              <input
                type="text"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
                placeholder="Search the Chrome Web Store"
                aria-label="Search the Chrome Web Store"
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
              />
              {searching ? (
                <Loader2 size={16} className="shrink-0 animate-spin" />
              ) : query ? (
                <button
                  type="button"
                  onClick={() => onQuery("")}
                  aria-label="Clear search"
                  title="Clear search"
                  className="-mr-2 flex size-8 shrink-0 items-center justify-center rounded-chip transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
                >
                  <X size={16} />
                </button>
              ) : null}
            </motion.label>

            <motion.section variants={BLOCK} className="flex flex-col gap-3">
              <h2 className={HEADING}>{searchMode ? "Web Store results" : "Featured"}</h2>
              {searchMode && searchError ? (
                <p className={`${EMPTY} text-rose-400`}>{searchError}</p>
              ) : searchMode && !searching && items.length === 0 ? (
                <p className={EMPTY}>{`No extensions found for “${query.trim()}”.`}</p>
              ) : (
                <div ref={store} className={GRID}>
                  {items.map((item) => {
                    const added = installedIds.has(item.id);
                    return (
                      <div key={item.id} className={TILE}>
                        <div className={TILE_ICON}>
                          {item.icon.startsWith("http") ? (
                            <img src={item.icon} alt="" loading="lazy" className="size-full object-cover" />
                          ) : (
                            item.icon
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-[13px] font-semibold text-(--bright-text)">
                              {item.name}
                            </p>
                            {item.rating && (
                              <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-(--text-muted)">
                                <Star size={12} fill="currentColor" strokeWidth={0} />
                                {item.rating}
                              </span>
                            )}
                          </div>
                          <p className="truncate text-xs text-(--text-muted)" title={item.subtitle}>
                            {item.subtitle}
                          </p>
                        </div>
                        {added ? (
                          // Not a disabled button: dimmed, the green would
                          // read as something that went wrong.
                          <span className={ON_CARD_GOOD}>
                            <Check size={14} /> Added
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onAdd(item)}
                            disabled={blocked}
                            className={ON_CARD_REST}
                          >
                            {installing === item.id ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : (
                              <Plus size={14} />
                            )}
                            Add
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.section>
          </>
        ) : (
          <motion.div
            variants={BLOCK}
            className={`${CARD} flex flex-wrap items-center justify-between gap-3`}
          >
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-semibold text-(--bright-text)">
                Sign in to browse the Chrome Web Store
              </p>
              <p className="mt-0.5 text-xs text-(--text-muted)">
                Extensions you have installed, and loading one from a file, work without an account.
              </p>
            </div>
            <button type="button" onClick={onSignIn} className={`${BTN_PRIMARY} shrink-0`}>
              Sign in
            </button>
          </motion.div>
        )}

        <motion.section variants={BLOCK} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={`${HEADING} flex items-center gap-2`}>
              Installed
              {installed.length > 0 && (
                <span className="text-xs font-normal text-(--text-muted)">{installed.length}</span>
              )}
            </h2>
            <button
              type="button"
              onClick={onLoadFile}
              disabled={blocked}
              className={`${btnDense(BTN_SECONDARY)} flex shrink-0 items-center gap-1.5`}
            >
              <Upload size={14} />
              Load .crx / .zip
            </button>
          </div>

          {installed.length === 0 ? (
            <p className={EMPTY}>
              {signedIn
                ? "Nothing installed yet. Add something from Featured or search above."
                : "Nothing installed yet. Sign in to browse the store, or load a .crx or .zip file."}
            </p>
          ) : (
            <div ref={mine} className={GRID}>
              {installed.map((ext) => (
                <div key={ext.id} className={TILE}>
                  <div className={`${TILE_ICON} text-(--text-muted)`}>
                    <Puzzle size={16} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold text-(--bright-text)">{ext.name}</p>
                    <p className="text-xs text-(--text-muted)">{ext.detail}</p>
                  </div>
                  <button
                    type="button"
                    aria-pressed={ext.enabled}
                    aria-label={`${ext.name}: ${ext.enabled ? "on" : "off"}`}
                    onClick={() => onToggle(ext.id, !ext.enabled)}
                    className={ext.enabled ? ON_CARD_GOOD : `${ON_CARD_REST} text-(--text-muted)`}
                  >
                    {ext.enabled ? "On" : "Off"}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(ext.id)}
                    aria-label={`Remove ${ext.name}`}
                    title={`Remove ${ext.name}`}
                    className="flex size-8 shrink-0 items-center justify-center rounded-chip text-(--text-muted) transition-[background-color,color,scale] hover:bg-rose-500/15 hover:text-rose-400 active:scale-90"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </motion.section>
      </motion.div>
    </div>
  );
}
