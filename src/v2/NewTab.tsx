import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check, Pencil, Plus, Search, X } from "lucide-react";
import { motion, useReducedMotion, type Variants } from "motion/react";
import WallpaperLayer, { useWallpaperHoisted } from "../components/WallpaperLayer";
import { loadStyle } from "../lib/externals";
import { onSettingsChange, readSettings } from "../lib/settings";
import { navigateShell } from "../lib/shellNavigate";
import { launchQuery } from "../lib/assetUrl";
import { formDialog } from "../lib/dialog";
import { SCHEME, internalPage, internalRest } from "../lib/internalPages";
import {
  PINNED_IDS,
  type Shortcut,
  getFaviconUrl,
  loadShortcuts,
  makeShortcut,
  openShortcut,
  saveShortcuts,
} from "../lib/shortcuts";
import Starfield from "./Starfield";
import Dock from "./Dock";

// text= cuts the download to the four glyphs the wordmark draws. display=block
// keeps a fallback face from standing in for the script while it loads.
const WORDMARK_FONT =
  "https://fonts.googleapis.com/css2?family=Euphoria+Script&text=efnr&display=block";

const COLUMN: Variants = {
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

const ITEM: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

// ITEM plus a blur, so the script settles into focus as it arrives. With
// reduced motion the column starts at "shown" and the blur is never drawn.
// transitionEnd takes the filter off again: even blur(0px) is a filter, and a
// filter is a stacking context and a containing block.
const WORDMARK: Variants = {
  hidden: { opacity: 0, y: -6, filter: "blur(8px)" },
  shown: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { duration: 0.32, ease: [0.2, 0, 0, 1] },
    transitionEnd: { filter: "none" },
  },
};

function ShortcutIcon({ shortcut }: { shortcut: Shortcut }) {
  const [broken, setBroken] = useState(false);
  const rest = internalRest(shortcut.url);
  const Icon = rest !== null ? internalPage(rest)?.icon : undefined;
  const src = rest === null && !broken && (shortcut.favicon || getFaviconUrl(shortcut.url));
  return (
    <span className="flex size-7 items-center justify-center text-base font-semibold text-(--bright-text)">
      {Icon ? (
        <Icon size={20} />
      ) : src ? (
        <img src={src} alt="" className="size-6 object-contain" onError={() => setBroken(true)} />
      ) : (
        shortcut.label[0]?.toUpperCase() || "?"
      )}
    </span>
  );
}

export default function NewTab() {
  const [query, setQuery] = useState("");
  // A boolean, not the background object: every settings save hands over a
  // fresh object, and only this one answer matters here.
  const [hasWallpaper, setHasWallpaper] = useState(
    () => readSettings().background.type === "image",
  );
  const [showShortcuts, setShowShortcuts] = useState(() => readSettings().showShortcuts);
  const [shortcuts, setShortcuts] = useState(loadShortcuts);
  const [editing, setEditing] = useState(false);
  const wallpaperHoisted = useWallpaperHoisted();
  const reduceMotion = useReducedMotion();
  const navigate = useNavigate();

  useEffect(() => {
    void loadStyle(WORDMARK_FONT);
    return onSettingsChange((s) => {
      setHasWallpaper(s.background.type === "image");
      setShowShortcuts(s.showShortcuts);
    });
  }, []);

  const text = query.trim();

  const save = (next: Shortcut[]) => {
    setShortcuts(next);
    saveShortcuts(next);
  };

  const edit = async (shortcut?: Shortcut) => {
    const values = await formDialog({
      title: shortcut ? "Edit shortcut" : "Add shortcut",
      fields: [
        { kind: "text", key: "label", label: "Name", placeholder: "YouTube", defaultValue: shortcut?.label, required: true },
        {
          kind: "text",
          key: "url",
          label: "Address",
          placeholder: `https://youtube.com or ${SCHEME}g`,
          defaultValue: shortcut?.url,
          required: true,
        },
      ],
      confirmText: shortcut ? "Save" : "Add",
    });
    if (!values) return;
    const next = makeShortcut(values.label.trim(), values.url.trim(), shortcut?.id);
    save(shortcut ? shortcuts.map((s) => (s.id === shortcut.id ? next : s)) : [...shortcuts, next]);
  };

  const search = () => {
    if (!text) return;
    navigateShell(text, () => navigate(`/?${launchQuery(text)}`));
  };

  return (
    <>
      {/* As on Home: only where no shell above has painted the wallpaper. */}
      {!wallpaperHoisted && <WallpaperLayer />}
      <div className="relative flex min-h-full flex-col items-center justify-center overflow-hidden p-6">
        {!hasWallpaper && <Starfield />}
        <motion.div
          variants={COLUMN}
          initial={reduceMotion ? false : "hidden"}
          animate="shown"
          className="relative flex w-full flex-col items-center gap-8"
        >
          {/* No text: the name is drawn by CSS so it is not in the DOM. The
              height is fixed so the row cannot move when the script face
              takes over from the fallback. */}
          <motion.h1
            variants={WORDMARK}
            aria-hidden="true"
            className="home-wordmark-script h-[1em] max-w-full select-none px-2 text-6xl font-bold text-(--bright-text)"
          />
          <motion.form
            variants={ITEM}
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              search();
            }}
            className="flex w-full max-w-xl items-center gap-1 rounded-pill bg-(--bg-2)/80 p-2 pl-5 shadow-[0_1px_3px_rgb(0_0_0/0.6)] transition-colors focus-within:bg-(--bg-3)/70"
          >
            <Search size={16} className="mr-2 shrink-0 text-(--text-muted)" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              aria-label="Search"
              // A phone would answer the focus by opening its keyboard over
              // the page before anyone asked for it.
              autoFocus={!window.matchMedia("(hover: none)").matches}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="search"
              className="h-9 min-w-0 flex-1 bg-transparent text-[15px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
            />
            <button
              type="submit"
              disabled={!text}
              aria-label="Search"
              title="Search"
              className="flex size-8 shrink-0 items-center justify-center rounded-chip bg-(--accent) text-black transition-[opacity,transform] hover:opacity-85 active:scale-90 disabled:pointer-events-none disabled:opacity-50"
            >
              <ArrowRight size={16} />
            </button>
          </motion.form>
          {showShortcuts && (
            <motion.div variants={ITEM} className="flex max-w-full justify-center">
              <Dock
                items={[
                  ...shortcuts.map((shortcut) => ({
                    key: shortcut.id,
                    label: shortcut.label,
                    icon: <ShortcutIcon shortcut={shortcut} />,
                    onClick: () => (editing ? void edit(shortcut) : openShortcut(shortcut.url, navigate)),
                    extra: editing && !PINNED_IDS.has(shortcut.id) && (
                      <button
                        type="button"
                        onClick={() => save(shortcuts.filter((s) => s.id !== shortcut.id))}
                        aria-label={`Remove ${shortcut.label}`}
                        title={`Remove ${shortcut.label}`}
                        className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-(--bg-4) text-(--text) transition-colors hover:bg-rose-500 hover:text-white"
                      >
                        <X size={12} />
                      </button>
                    ),
                  })),
                  { key: "end", separator: true as const },
                  ...(editing ? [{ key: "add", label: "Add shortcut", icon: <Plus size={20} />, onClick: () => void edit() }] : []),
                  {
                    key: "edit",
                    label: editing ? "Done" : "Edit shortcuts",
                    icon: editing ? <Check size={20} /> : <Pencil size={18} />,
                    onClick: () => setEditing((v) => !v),
                  },
                ]}
              />
            </motion.div>
          )}
        </motion.div>
      </div>
    </>
  );
}
