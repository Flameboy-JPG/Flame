import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Flag, MoreHorizontal, Send, Trash2, X } from "lucide-react";
import ContextMenu from "../ContextMenu";
import DecoratedAvatar from "../DecoratedAvatar";
import { useUsernameStyle } from "../NameTag";
import { applyStreamFrame, frameKind, type FrameMessage } from "../../lib/chatFrames";
import { choiceDialog, confirmDialog } from "../../lib/dialog";
import { getMe, getMyPermissions } from "../../lib/me";
import { can, PERMISSIONS } from "../../lib/permissions";
import { REPORT_CATEGORY_LABELS, REPORT_CATEGORY_OPTIONS } from "../../lib/reportCategories";
import { authHeaders, getSessionToken } from "../../lib/session";
import { BTN_ICON, ERROR_BANNER } from "../../lib/ui";
import { openLiveSocket } from "../../lib/ws";

type ThreadMessage = FrameMessage & {
  fromUserId: string;
  username: string;
  avatarUrl: string;
  sentAt: string;
};

const NEAR_BOTTOM_PX = 80;

function Author({ username }: { username: string }) {
  const style = useUsernameStyle(username, { color: true });
  return (
    <span style={style} className="block truncate text-xs font-semibold text-(--bright-text)">
      {username === "deleted" ? "Deleted User" : username}
    </span>
  );
}

/** A match's public thread, drawn small enough to sit beside a board. It is an ordinary
 * chat room as far as the server goes, so everything the channels' send route checks
 * applies here too; only the row is smaller. `ensureRoom` opens a code room's thread on
 * the first thing typed. */
export default function MatchThread({
  room,
  ensureRoom,
  closed,
  onClose,
}: {
  room: string | null;
  ensureRoom?: () => Promise<string | null>;
  closed: boolean;
  onClose?: () => void;
}) {
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [blocked, setBlocked] = useState<Set<string>>(() => new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  useEffect(() => {
    let live = true;
    void getMe().then((me) => live && setMeId(me?.id ?? null));
    void getMyPermissions().then((p) => live && setCanManage(!!p && can(p.permissions, PERMISSIONS.MANAGE_MESSAGES)));
    void fetch("/api/blocks", { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : { blocked: [] }))
      .then((data: { blocked?: { user: { id: string } }[] }) => {
        if (live) setBlocked(new Set((data.blocked ?? []).map((b) => b.user.id)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const token = getSessionToken();
    if (!room || !token) return;
    let live = true;
    const load = async (after: number | null) => {
      const res = await fetch(
        `/api/chat/channels/${room}/messages?limit=50${after === null ? "" : `&after=${after}`}`,
        { headers: authHeaders() },
      );
      if (!res.ok) return;
      const rows = (await res.json()) as ThreadMessage[];
      if (!live) return;
      setMessages((prev) => rows.reduce((list, row) => applyStreamFrame(list, row), prev));
    };
    void load(null).catch(() => {});
    const sock = openLiveSocket(`/api/chat/channels/${room}/stream?token=${encodeURIComponent(token)}`, {
      // A reconnect catches up on what it missed.
      onOpen: () => {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last) void load(last.id).catch(() => {});
          return prev;
        });
      },
      onMessage: (frame) => {
        if (frame && typeof frame === "object" && frameKind(frame) === "list")
          setMessages((prev) => applyStreamFrame(prev, frame));
      },
    });
    return () => {
      live = false;
      sock.close();
    };
  }, [room]);

  const shown = useMemo(() => messages.filter((m) => !blocked.has(m.fromUserId)), [messages, blocked]);
  const newest = shown.length ? shown[shown.length - 1].id : null;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [newest]);

  const send = useCallback(async () => {
    const content = draft.trim();
    if (!content || sending) return;
    setSending(true);
    setError("");
    try {
      const target = room ?? (await ensureRoom?.()) ?? null;
      if (!target) throw new Error("Couldn't open the thread. Try again.");
      const res = await fetch(`/api/chat/channels/${target}/messages`, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ content }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
      if (!res.ok) throw new Error(data.error || "That didn't send. Try again.");
      setDraft("");
      pinned.current = true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't send. Try again.");
    } finally {
      setSending(false);
    }
  }, [draft, ensureRoom, room, sending]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends on a keyboard; on touch it is the newline, and the button sends.
    if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
      e.preventDefault();
      void send();
    }
  };

  const report = async (messageId: number) => {
    const picked = await choiceDialog({
      title: "Report message",
      message: "What's wrong with it? Moderators see the surrounding messages too.",
      options: REPORT_CATEGORY_OPTIONS,
      confirmText: "Report",
    });
    if (!picked) return;
    const res = await fetch("/api/mod/report", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({
        messageId,
        category: picked.value,
        reason: picked.text || REPORT_CATEGORY_LABELS[picked.value] || "Reported",
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setError(res.ok ? "" : data.error || "Couldn't send that report.");
  };

  const remove = async (id: number) => {
    if (!(await confirmDialog({ message: "Delete this message?", danger: true }))) return;
    await fetch(`/api/chat/messages/${id}`, { method: "DELETE", headers: authHeaders() }).catch(() => {});
  };

  const menuFor = menu ? shown.find((m) => m.id === menu.id) : undefined;

  return (
    <section aria-label="Match thread" className="flex min-h-0 flex-1 flex-col">
      {onClose && (
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-(--border-4) px-3">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-(--bright-text)">Match thread</h2>
          <button type="button" onClick={onClose} aria-label="Close thread" title="Close thread" className={BTN_ICON}>
            <X size={16} />
          </button>
        </header>
      )}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-1 py-2"
      >
        {!shown.length && <p className="px-2 py-4 text-center text-[11px] text-(--text-muted)">Nothing here yet.</p>}
        {shown.map((m) => (
          <div
            key={m.id}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ id: m.id, x: e.clientX, y: e.clientY });
            }}
            className="group relative flex gap-2 rounded-md px-2 py-1 hover:bg-(--bg-2)"
          >
            <DecoratedAvatar src={m.avatarUrl} size={24} username={m.username} animateOnHover />
            <div className="min-w-0 flex-1">
              <Author username={m.username} />
              <p className="break-words whitespace-pre-wrap text-xs text-(--text)">{m.content}</p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ id: m.id, x: r.left, y: r.bottom });
              }}
              aria-label="More actions"
              title="More actions"
              className="absolute top-1 right-1 hidden rounded p-1 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) group-hover:flex touch:flex"
            >
              <MoreHorizontal size={12} />
            </button>
          </div>
        ))}
      </div>
      {menu && menuFor && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            menuFor.fromUserId !== meId && {
              label: "Report",
              icon: <Flag size={14} />,
              onSelect: () => void report(menuFor.id),
            },
            (menuFor.fromUserId === meId || canManage) && {
              label: "Delete",
              icon: <Trash2 size={14} />,
              danger: true,
              onSelect: () => void remove(menuFor.id),
            },
          ]}
        />
      )}
      {error && <div className={`${ERROR_BANNER} mx-2 mb-2`}>{error}</div>}
      {closed ? (
        <p className="shrink-0 border-t border-(--border-4) p-3 text-[11px] text-(--text-muted)">
          This match is over, so its thread is closed.
        </p>
      ) : (
        <div className="shrink-0 border-t border-(--border-4) p-2">
          <p className="mb-1 px-1 text-[10px] text-(--text-muted)">Public thread in #playables. Anyone can read this.</p>
          <div className="flex items-end gap-1">
            <textarea
              value={draft}
              rows={1}
              maxLength={2000}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Say something"
              aria-label="Message the thread"
              className="max-h-24 min-h-8 w-full resize-none [field-sizing:content] rounded-lg border border-(--border-4) bg-(--bg-2) px-2 py-1.5 text-xs text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
            />
            <button
              type="button"
              disabled={sending || !draft.trim()}
              onClick={() => void send()}
              aria-label="Send"
              title="Send"
              className={`${BTN_ICON} shrink-0 disabled:opacity-50 disabled:pointer-events-none`}
            >
              <Send size={16} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
