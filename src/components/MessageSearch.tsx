import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { AnimatePresence } from "motion/react";
import { AtSign, Hash, Paperclip, Search, SlidersHorizontal, User, X } from "lucide-react";
import { mediaUrl } from "../lib/assetUrl";
import { HAS_KINDS } from "../lib/messageQuery";
import { personLabel } from "../lib/reports";
import SearchFiltersModal from "./SearchFiltersModal";

interface Person {
  username: string;
  display: string;
  pfp: string;
}

interface MenuRow {
  key: string;
  title: string;
  hint: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}

interface Suggestion {
  value: string;
  label: string;
  pfp?: string;
}

const STAFF_MENU: MenuRow[] = [
  { key: "from", title: "From a specific user", hint: "from: user", icon: User },
  { key: "has", title: "Includes a specific type of data", hint: "has: link, image, gif, poll or music", icon: Paperclip },
  { key: "mentions", title: "Mentions a specific user", hint: "mentions: user", icon: AtSign },
  { key: "in", title: "In a specific channel", hint: "in: channel, or all", icon: Hash },
  { key: "more", title: "More filters", hint: "dates, author type, and more", icon: SlidersHorizontal },
];
const MEMBER_MENU: MenuRow[] = [STAFF_MENU[3]];

// The filter being typed at the end of the box, e.g. "from:@al".
const PENDING_RE = /(^|\s)(from|mentions|in|has|author):(\S*)$/i;
const ROW = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)";

// The chat search box with Discord's filter menu. Members get the channel
// picker; staff also get From / Has / Mentions and the More filters form.
export default function MessageSearch({
  value,
  onChange,
  onSubmit,
  onClear,
  showClear,
  currentRoom,
  channels,
  members,
  staff,
  authHeaders,
  className,
  inputClassName,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onClear: () => void;
  showClear: boolean;
  currentRoom: string | null;
  channels: string[];
  members: Person[];
  staff: boolean;
  authHeaders: Record<string, string>;
  className: string;
  inputClassName: string;
  autoFocus?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // -1 until the arrow keys are used, so Enter searches instead of picking.
  const [highlight, setHighlight] = useState(-1);
  const [remote, setRemote] = useState<Person[]>([]);
  const [showModal, setShowModal] = useState(false);

  const pending = PENDING_RE.exec(value);
  const pendingKey = pending?.[2].toLowerCase() ?? null;
  const prefix = (pending?.[3] ?? "").replace(/^[@#]/, "").toLowerCase();
  const wantsPeople = staff && (pendingKey === "from" || pendingKey === "mentions");

  // The member list only holds who's around, so staff also ask the server.
  useEffect(() => {
    if (!wantsPeople || prefix.length < 2) return;
    let stale = false;
    const t = setTimeout(() => {
      fetch(`/api/mod/members?q=${encodeURIComponent(prefix)}&limit=10`, { headers: authHeaders })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { items?: Person[] } | null) => {
          if (!stale && data?.items) setRemote(data.items);
        })
        .catch(() => {});
    }, 200);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [wantsPeople, prefix, authHeaders]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (pendingKey === "in")
      return ["all", ...channels]
        .filter((c) => c.startsWith(prefix))
        .slice(0, 8)
        .map((c) => ({ value: c === "all" ? "all" : c, label: c === "all" ? "All channels" : c.charAt(0).toUpperCase() + c.slice(1) }));
    if (!staff) return [];
    if (pendingKey === "has")
      return HAS_KINDS.filter((h) => h.startsWith(prefix)).map((h) => ({ value: h, label: h }));
    if (pendingKey === "author")
      return ["user", "bot"].filter((a) => a.startsWith(prefix)).map((a) => ({ value: a, label: a }));
    if (!wantsPeople) return [];
    const seen = new Set<string>();
    const out: Suggestion[] = [];
    for (const p of [...members, ...remote]) {
      const handle = p.username.toLowerCase();
      if (seen.has(handle)) continue;
      if (!handle.startsWith(prefix) && !p.display.toLowerCase().includes(prefix)) continue;
      seen.add(handle);
      out.push({ value: `@${p.username}`, label: personLabel(p), pfp: p.pfp });
      if (out.length === 8) break;
    }
    return out;
  }, [pendingKey, prefix, channels, staff, wantsPeople, members, remote]);

  const menu = staff ? STAFF_MENU : MEMBER_MENU;
  const showSuggestions = open && suggestions.length > 0;
  const showMenu = open && !pendingKey && (value === "" || /\s$/.test(value));

  const edit = (next: string) => {
    onChange(next);
    setHighlight(-1);
    inputRef.current?.focus();
  };
  const pickMenu = (row: MenuRow) => {
    if (row.key === "more") {
      setOpen(false);
      setShowModal(true);
      return;
    }
    edit(`${value}${value && !/\s$/.test(value) ? " " : ""}${row.key}:`);
  };
  const pickSuggestion = (s: Suggestion) =>
    edit(value.replace(PENDING_RE, (_m, lead: string, key: string) => `${lead}${key}:${s.value} `));

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const count = showSuggestions ? suggestions.length : showMenu ? menu.length : 0;
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!count) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlight((h) => (h < 0 ? (step > 0 ? 0 : count - 1) : (h + step + count) % count));
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      // A suggestion list completes on Enter even untouched, as in Discord;
      // the plain menu only picks once the arrows chose a row.
      if (showSuggestions) {
        e.preventDefault();
        pickSuggestion(suggestions[Math.max(highlight, 0)]);
      } else if (highlight >= 0) {
        e.preventDefault();
        pickMenu(menu[highlight]);
      }
    }
  };

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(false);
          onSubmit(value);
        }}
        className={`relative ${className}`}
      >
        <Search size={14} className="shrink-0 text-(--text-muted)" />
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setHighlight(-1);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          placeholder={currentRoom ? `Search ${currentRoom.charAt(0).toUpperCase() + currentRoom.slice(1)}` : "Search messages"}
          aria-label="Search messages"
          autoFocus={autoFocus}
          className={inputClassName}
        />
        {showClear && (
          <button
            type="button"
            onClick={onClear}
            aria-label="Clear search"
            title="Clear search"
            className="shrink-0 text-(--text-muted) hover:text-(--text)"
          >
            <X size={12} />
          </button>
        )}
        {(showSuggestions || showMenu) && (
          // Clicks land before the input blurs, or the list would close first.
          <div
            onMouseDown={(e) => e.preventDefault()}
            className="absolute right-0 top-full z-40 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-2xl"
          >
            {showSuggestions ? (
              suggestions.map((s, i) => (
                <button
                  key={s.value}
                  type="button"
                  onClick={() => pickSuggestion(s)}
                  className={`${ROW} ${i === Math.max(highlight, 0) ? "bg-(--bg-3) text-(--bright-text)" : ""}`}
                >
                  {s.pfp && (
                    <img src={mediaUrl(s.pfp)} decoding="async" loading="lazy" alt="" className="h-5 w-5 shrink-0 rounded-full object-cover" />
                  )}
                  <span className="truncate">{s.label}</span>
                </button>
              ))
            ) : (
              <>
                <p className="px-2 pb-1 pt-1.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Filters
                </p>
                {menu.map((row, i) => (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => pickMenu(row)}
                    className={`${ROW} ${i === highlight ? "bg-(--bg-3) text-(--bright-text)" : ""}`}
                  >
                    <row.icon size={14} className="shrink-0 text-(--text-muted)" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-(--bright-text)">{row.title}</span>
                      <span className="block truncate text-[11px] text-(--text-muted)">{row.hint}</span>
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </form>
      <AnimatePresence>
        {showModal && (
          <SearchFiltersModal
            value={value}
            channels={channels}
            onClose={() => setShowModal(false)}
            onApply={(text) => {
              setShowModal(false);
              onChange(text);
              onSubmit(text);
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}
