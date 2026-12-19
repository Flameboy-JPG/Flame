import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { motion } from "motion/react";
import { Search, Bookmark, Globe, ArrowUpLeft, type LucideIcon } from "lucide-react";
import { searchUrl, searchEngineLabel } from "../lib/searchEngines";
import { INTERNAL_PAGES, SCHEME } from "../lib/internalPages";
import { FERN } from "../lib/brand";
import type { Tab, BookmarkEntry } from "../types";

const INTERNAL_MANIFEST = INTERNAL_PAGES.filter((page) => page.suggest).map(
  (page) => ({
    id: page.id,
    label: page.appLabel ?? page.label,
    icon: page.suggestIcon ?? page.icon,
  }),
);

interface Suggestion {
  type: "bookmark" | "tab" | "search" | "internal";
  label: string;
  sublabel?: string;
  url: string;
  icon?: any;
}

const DDG_SHORTCUT = "!";

function buildSuggestions(
  query: string,
  bookmarks: BookmarkEntry[],
  tabs: Tab[],
  remote: string[],
): Suggestion[] {
  const q = query.trim().toLowerCase();
  const results: Suggestion[] = [];
  const seen = new Set<string>();

  const add = (s: Suggestion) => {
    if (seen.has(s.url)) return;
    seen.add(s.url);
    results.push(s);
  };

  INTERNAL_MANIFEST.forEach(({ id, ...route }) => {
    if (id.includes(q) || route.label.toLowerCase().includes(q)) {
      add({
        type: "internal",
        label: route.label,
        sublabel: `Internal URL (${SCHEME}${id})`,
        url: `${SCHEME}${id}`,
        icon: route.icon,
      });
    }
  });

  tabs.forEach((t) => {
    if (t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q)) {
      add({
        type: "tab",
        label: t.title,
        sublabel: t.url,
        url: t.url,
      });
    }
  });

  bookmarks.forEach((bm) => {
    const label = bm.name || bm.url;
    if (label.toLowerCase().includes(q) || bm.url.toLowerCase().includes(q)) {
      add({
        type: "bookmark",
        label,
        sublabel: bm.url,
        url: bm.url,
      });
    }
  });

  remote.forEach((s) => {
    add({
      type: "search",
      label: s,
      url: searchUrl(s),
    });
  });

  return results.slice(0, 8);
}

// Fern's dropdown: a borderless popover of one-line pill rows. Its own markup
// rather than a second set of classes on the list below, so that one is left
// exactly as it was.
const FERN_LIST_MOTION = {
  hidden: { opacity: 0, scaleY: 0.96, y: -4 },
  shown: { opacity: 1, scaleY: 1, y: 0, transition: { duration: 0.18, staggerChildren: 0.022 } },
};
const FERN_ROW_MOTION = {
  hidden: { opacity: 0, y: -4 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.18 } },
};

function FernList({ listRef, children }: { listRef?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <motion.div
      ref={listRef}
      // The same two guards as the lists below.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      variants={FERN_LIST_MOTION}
      initial="hidden"
      animate="shown"
      className="absolute inset-x-0 top-full z-50 mt-2 origin-top overflow-hidden rounded-3xl bg-(--bg-base)/90 p-1.5 shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl max-sm:mx-2"
    >
      {children}
    </motion.div>
  );
}

function FernRow({
  icon: Icon,
  label,
  sub,
  on,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  sub?: string;
  on?: boolean;
  onClick: () => void;
}) {
  return (
    <motion.button
      type="button"
      variants={FERN_ROW_MOTION}
      onClick={onClick}
      // The text colour is in the two halves, not the shared part: text-black
      // beside text-(--bright-text) on one element is decided by stylesheet
      // order. The icon and the second label dim the row's own colour, so
      // they turn black with it on the accent fill.
      className={`flex w-full items-center gap-2.5 rounded-chip px-3 py-1.5 text-left text-[13px] outline-none transition-[background-color,color,scale] active:scale-[0.98] ${
        on ? "bg-(--accent) text-black" : "text-(--bright-text) hover:bg-(--accent) hover:text-black"
      }`}
    >
      <Icon size={14} strokeWidth={2} className="shrink-0 opacity-60" />
      <span className="min-w-0 truncate">{label}</span>
      {sub && <span className="min-w-0 flex-1 truncate text-xs opacity-60">{sub}</span>}
    </motion.button>
  );
}

const fernIcon = (s: Suggestion): LucideIcon =>
  s.type === "internal" ? s.icon || Globe : s.type === "bookmark" ? Bookmark : s.type === "tab" ? Globe : Search;

export default function Suggest({
  query,
  bookmarks,
  tabs,
  onSelect,
}: {
  query: string;
  bookmarks: BookmarkEntry[];
  tabs: Tab[];
  onSelect: (url: string) => void;
}) {
  const [remote, setRemote] = useState<string[]>([]);
  const [active, setActive] = useState(-1);
  const activeRef = useRef(-1);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim();
  const isDDG = q.startsWith(DDG_SHORTCUT);

  useEffect(() => {
    setActive(-1);
    activeRef.current = -1;

    if (!q || isDDG || q.length < 2) {
      setRemote([]);
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/suggest?q=${encodeURIComponent(q)}`, {
          signal: ctrl.signal,
        });
        // An error body is an object, and the rows below map over this: a
        // suggest outage took the whole shell down on the first keystroke.
        const data: unknown = await res.json();
        setRemote(Array.isArray(data) ? data : []);
      } catch {
        setRemote([]);
      }
    }, 150);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, isDDG]);

  const suggestions = isDDG ? [] : buildSuggestions(q, bookmarks, tabs, remote);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!suggestions.length && !isDDG) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = Math.min(activeRef.current + 1, suggestions.length - 1);
        activeRef.current = next;
        setActive(next);
        listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const next = Math.max(activeRef.current - 1, -1);
        activeRef.current = next;
        setActive(next);
        if (next >= 0)
          listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && activeRef.current >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const s = suggestions[activeRef.current];
        if (s) onSelect(s.url);
      }
    };

    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [suggestions, onSelect, isDDG]);

  if (isDDG) {
    if (FERN)
      return (
        <FernList>
          <FernRow
            icon={Search}
            label={`Search ${searchEngineLabel()}`}
            sub={q.slice(1) || "…"}
            onClick={() => onSelect(searchUrl(q.slice(1)))}
          />
        </FernList>
      );
    return (
      <div
        // The address field renders this only while its input has focus. A
        // press would blur the input and unmount the row before its click
        // lands, and a click that reaches the field focuses it again, which
        // reopens the list after a pick.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => e.stopPropagation()}
        className="absolute top-full left-0 right-0 mt-1 z-50 rounded-xl border border-(--border-4) bg-(--bg-1) shadow-[0_16px_40px_rgba(0,0,0,0.32)] overflow-hidden"
      >
        <button
          onClick={() =>
            onSelect(
              searchUrl(q.slice(1)),
            )
          }
          className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-(--bg-2) transition-colors"
        >
          <div className="w-6 h-6 shrink-0 flex items-center justify-center rounded-xl bg-(--bg-2) border border-(--border-4) text-(--text)">
            <Search size={11} strokeWidth={2.5} />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-(--bright-text) truncate">
              Search {searchEngineLabel()}
            </p>
            <p className="text-[11px] text-(--text-muted) truncate">
              {q.slice(1) || "…"}
            </p>
          </div>
        </button>
      </div>
    );
  }

  if (!q || !suggestions.length) return null;

  if (FERN)
    return (
      <FernList listRef={listRef}>
        {suggestions.map((s, i) => (
          <FernRow
            key={i}
            icon={fernIcon(s)}
            label={s.label}
            sub={s.sublabel}
            on={i === active}
            onClick={() => onSelect(s.url)}
          />
        ))}
      </FernList>
    );

  const iconFor = (type: Suggestion["type"], CustomIcon?: any) => {
    const Icon =
      type === "internal"
        ? CustomIcon || Globe
        : type === "bookmark"
          ? Bookmark
          : type === "tab"
            ? Globe
            : Search;
    return (
      <div className="w-6 h-6 shrink-0 flex items-center justify-center rounded-xl bg-(--bg-2) border border-(--border-4) text-(--text)">
        <Icon size={11} strokeWidth={2.5} />
      </div>
    );
  };

  return (
    <div
      ref={listRef}
      // Same two guards as the search row above.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      className="absolute w-full top-[calc(100%+10px)] left-0 right-0 mt-1 z-50 rounded-xl border border-(--border-4) bg-(--bg-1) shadow-[0_16px_40px_rgba(0,0,0,0.32)] overflow-hidden"
    >
      {suggestions.map((s, i) => (
        <button
          key={i}
          onClick={() => onSelect(s.url)}
          className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
            i === active ? "bg-(--bg-3)" : "hover:bg-(--bg-2)"
          }`}
        >
          {iconFor(s.type, s.icon)}
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-(--bright-text) truncate">
              {s.label}
            </p>
            {s.sublabel && (
              <p className="text-[11px] text-(--text-muted) truncate">
                {s.sublabel}
              </p>
            )}
          </div>
          {i === active && (
            <ArrowUpLeft
              size={12}
              strokeWidth={2}
              className="shrink-0 text-(--text-muted)"
            />
          )}
        </button>
      ))}
    </div>
  );
}
