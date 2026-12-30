import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  AppWindow,
  Bookmark,
  Copy,
  CornerDownLeft,
  FolderOpen,
  FolderPlus,
  Globe,
  MicVocal,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCw,
  Search,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from "lucide-react";
import { appRoot } from "../lib/app-root";
import { confirmDialog, promptDialog } from "../lib/dialog";
import { patchSettings, readSettings } from "../lib/settings";
import { MAX_WORKSPACES, addressesToSave, saveWorkspace } from "../lib/workspaces";
import { rankCommands, registeredCommands, rememberPick, type Command } from "../lib/commands";
import { INTERNAL_PAGES, SCHEME } from "../lib/internalPages";
import type { MusicCommand } from "../lib/music";
import { MODAL_BACKDROP, MODAL_PANEL } from "../lib/ui";
import type { Shell } from "../v2/Shell";

// Kept for the tab's life only: the empty palette leads with what was picked
// last, which is what a second Ctrl+K is usually for.
let recent: string[] = [];

const MAX_SHOWN = 50;

// One tab per page, as the sidebars do: a page picked twice comes back to the
// tab it opened instead of stacking up copies.
function goTo(s: Shell, id: string) {
  const open = s.tabs.find((t) => t.internalPath === id);
  if (open) {
    s.setActiveId(open.id);
    s.setInputVal(SCHEME + id);
  } else s.openTab(SCHEME + id);
}

function buildCommands(s: Shell, query: string): Command[] {
  const out: Command[] = [];
  for (const tab of s.tabs) {
    if (tab.id === s.activeId) continue;
    out.push({
      id: `tab:${tab.id}`,
      title: tab.title || "New tab",
      hint: tab.isInternal ? `${SCHEME}${tab.internalPath}` : tab.url,
      group: "Open tabs",
      icon: AppWindow,
      run: () => {
        s.setActiveId(tab.id);
        s.setInputVal(addressOf(tab));
      },
    });
  }
  for (const page of INTERNAL_PAGES) {
    if (!page.suggest || page.hidden) continue;
    out.push({
      id: `page:${page.id}`,
      title: page.appLabel ?? page.label,
      hint: SCHEME + page.id,
      group: "Pages",
      icon: page.icon,
      run: () => goTo(s, page.id),
    });
  }
  const music = s.musicState;
  out.push(
    { id: "act:new-tab", title: "New tab", hint: "Ctrl+T", group: "Actions", icon: Plus, run: () => s.openTab() },
    {
      id: "act:close-tab",
      title: "Close tab",
      hint: "Ctrl+W",
      group: "Actions",
      icon: X,
      run: () => s.closeTab(s.activeId),
    },
    { id: "act:reload", title: "Reload", hint: "Ctrl+R", group: "Actions", icon: RotateCw, run: () => s.handleRefresh() },
    {
      id: "act:duplicate",
      title: "Duplicate tab",
      group: "Actions",
      icon: Copy,
      run: () => s.duplicateTab(s.activeId),
    },
  );
  if (music.current) {
    out.push(
      {
        id: "music:toggle",
        title: music.playing ? "Pause music" : "Play music",
        hint: music.current.title,
        group: "Music",
        icon: music.playing ? Pause : Play,
        keywords: ["song", "resume"],
        run: () => s.togglePlay(),
      },
      { id: "music:next", title: "Next song", group: "Music", icon: SkipForward, keywords: ["skip"], run: () => s.playNext() },
      { id: "music:prev", title: "Previous song", group: "Music", icon: SkipBack, run: () => s.playPrev() },
    );
  }
  const radio = readSettings().musicRadio;
  out.push({
    id: "music:radio",
    title: radio ? "Turn radio off" : "Turn radio on",
    hint: "Keep playing similar songs when the queue ends",
    group: "Music",
    icon: Radio,
    keywords: ["autoplay", "endless"],
    run: () => patchSettings({ musicRadio: !radio }),
  });
  // The DJ is for a signed-in listener. The player takes it like the Music
  // page's commands: a message to this window, which is the shell.
  if (s.sessionToken) {
    const on = !!music.dj?.on;
    const cmd: MusicCommand = { type: on ? "flame:music:dj-stop" : "flame:music:dj-start" };
    out.push({
      id: "music:dj",
      title: on ? "Stop DJ" : "Start DJ",
      hint: "Sets picked from your taste, with a word between them",
      group: "Music",
      icon: MicVocal,
      keywords: ["host", "radio", "announcer", "for you"],
      run: () => window.postMessage(cmd, "*"),
    });
  }
  for (const bm of s.bookmarks) {
    out.push({
      id: `bookmark:${bm.url}`,
      title: s.getBookmarkLabel(bm),
      hint: bm.url,
      group: "Bookmarks",
      icon: Bookmark,
      run: () => s.openTab(bm.url),
    });
  }
  out.push(...workspaceCommands(s));
  out.push(...registeredCommands(query));
  return out;
}

const addressOf = (t: Shell["tabs"][number]) => (t.isInternal ? `${SCHEME}${t.internalPath}` : t.url);

async function saveOpenTabs(s: Shell) {
  // Blank tabs are Home (the launch page) and Browser (a new tab).
  const tabs = addressesToSave(s.tabs.map(addressOf), [
    `${SCHEME}home`,
    `${SCHEME}browser`,
  ]);
  if (tabs.length === 0) {
    await confirmDialog({ title: "Nothing to save", message: "Open the pages you want in the workspace first.", cancelText: null });
    return;
  }
  const name = await promptDialog({
    title: "Save workspace",
    message: `Saves your ${tabs.length} open ${tabs.length === 1 ? "tab" : "tabs"} so you can open them again from Ctrl+K. A name you already used is updated.`,
    placeholder: "Study",
    confirmText: "Save",
    required: true,
  });
  if (!name) return;
  const list = readSettings().workspaces;
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const next = saveWorkspace(list, name, tabs, id);
  if (!next) {
    await confirmDialog({
      title: "No room",
      message: `You can keep ${MAX_WORKSPACES} workspaces. Delete one from Ctrl+K first.`,
      cancelText: null,
    });
    return;
  }
  patchSettings({ workspaces: next });
}

function workspaceCommands(s: Shell): Command[] {
  const list = readSettings().workspaces;
  const out: Command[] = [
    {
      id: "ws:save",
      title: "Save tabs as workspace…",
      group: "Workspaces",
      icon: FolderPlus,
      keywords: ["workspace", "session"],
      run: () => void saveOpenTabs(s),
    },
  ];
  for (const w of list) {
    out.push({
      id: `ws:open:${w.id}`,
      title: `Open workspace: ${w.name}`,
      hint: `${w.tabs.length} ${w.tabs.length === 1 ? "tab" : "tabs"}`,
      group: "Workspaces",
      icon: FolderOpen,
      keywords: [w.name],
      run: () => {
        for (const address of w.tabs) s.openTab(address);
      },
    });
  }
  for (const w of list) {
    out.push({
      id: `ws:delete:${w.id}`,
      title: `Delete workspace: ${w.name}`,
      group: "Workspaces",
      icon: Trash2,
      keywords: ["remove"],
      run: () =>
        void confirmDialog({ message: `Delete the ${w.name} workspace? Your open tabs stay open.`, danger: true }).then(
          (ok) => ok && patchSettings({ workspaces: readSettings().workspaces.filter((x) => x.id !== w.id) }),
        ),
    });
  }
  return out;
}

export default function CommandPalette({ s, open, onClose }: { s: Shell; open: boolean; onClose: () => void }) {
  return createPortal(
    <AnimatePresence>{open && <Palette s={s} onClose={onClose} />}</AnimatePresence>,
    appRoot(),
  );
}

function Palette({ s, onClose }: { s: Shell; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const touch = typeof window !== "undefined" && window.matchMedia("(hover: none)").matches;

  const results = useMemo(() => {
    const ranked = rankCommands(query, buildCommands(s, query), recent).slice(0, MAX_SHOWN);
    const q = query.trim();
    if (!q) return ranked;
    // Whatever was typed can always be opened as an address or a search, so
    // Enter never does nothing.
    return [
      ...ranked,
      {
        id: "go",
        title: q,
        hint: /^[\w-]+(\.[\w-]+)+/.test(q) || q.includes("://") ? "Open" : "Search the web",
        group: "Go",
        icon: /\s/.test(q) ? Search : Globe,
        run: () => s.openTab(q),
      } satisfies Command,
    ];
    // `s` is new on every App render; the palette reads it when the query
    // changes, which is when the list has to be rebuilt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const selected = Math.min(index, results.length - 1);

  const pick = (c: Command) => {
    if (c.id !== "go") recent = rememberPick(recent, c.id);
    onClose();
    c.run();
  };

  // autoFocus alone lost to whatever page had focus when Ctrl+K was pressed
  // (a search field in the page behind kept it), so it is asked for again
  // once the dialog is on screen.
  useEffect(() => {
    if (touch) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [touch]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${selected}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const c = results[selected];
      if (c) pick(c);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  // Group headings only while browsing; a typed query is one list, best first.
  const browsing = !query.trim();
  const headings = results.map((c, i) => {
    if (!browsing) return null;
    const label = recent.includes(c.id) ? "Recent" : c.group;
    const before = results[i - 1];
    const prev = before ? (recent.includes(before.id) ? "Recent" : before.group) : null;
    return label === prev ? null : label;
  });

  return (
    <motion.div
      className={`${MODAL_BACKDROP.replace("items-center", "items-start")} pt-[12vh]`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.12 }}
      onClick={onClose}
    >
      <motion.div
        role="dialog"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
        className={`${MODAL_PANEL.replace("max-w-md", "max-w-xl")} flex max-h-[70vh] flex-col overflow-hidden`}
      >
        <div className="flex items-center gap-2 border-b border-(--border-4) px-3">
          <Search size={16} className="shrink-0 text-(--text-muted)" />
          <input
            ref={inputRef}
            autoFocus={!touch}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search tabs, pages and actions, or type an address"
            aria-label="Search commands"
            role="combobox"
            aria-expanded
            aria-controls="command-results"
            aria-activedescendant={results[selected] ? `cmd-${selected}` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="h-12 min-w-0 flex-1 bg-transparent text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted)"
          />
          <kbd className="shrink-0 rounded-md border border-(--border-4) px-1.5 py-0.5 text-[10px] text-(--text-muted)">
            Esc
          </kbd>
        </div>
        <div ref={listRef} id="command-results" role="listbox" className="flex-1 overflow-y-auto p-1.5">
          {results.length === 0 && (
            <p className="px-2 py-6 text-center text-xs text-(--text-muted)">Nothing matches.</p>
          )}
          {results.map((c, i) => {
            const Icon = c.icon;
            return (
              <div key={c.id}>
                {headings[i] && (
                  <p className="px-2 pt-2 pb-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                    {headings[i]}
                  </p>
                )}
                <button
                  type="button"
                  id={`cmd-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  data-index={i}
                  onMouseMove={() => i !== selected && setIndex(i)}
                  onClick={() => pick(c)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                    i === selected ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text)"
                  }`}
                >
                  {Icon && <Icon size={14} className="shrink-0 text-(--text-muted)" />}
                  <span className="min-w-0 shrink truncate">{c.title}</span>
                  {c.hint && (
                    <span className="min-w-0 flex-1 truncate text-[11px] text-(--text-muted)">{c.hint}</span>
                  )}
                  {i === selected && (
                    <CornerDownLeft size={12} className="ml-auto shrink-0 text-(--text-muted)" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </motion.div>
    </motion.div>
  );
}
