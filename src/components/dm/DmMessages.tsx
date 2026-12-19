import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { Copy, Flag, MoreHorizontal, Pencil, Reply, SmilePlus, Trash2 } from "lucide-react";
import ContextMenu, { type MenuEntry } from "../ContextMenu";
import DecoratedAvatar from "../DecoratedAvatar";
import { useUsernameStyle } from "../NameTag";
import { mediaUrl } from "../../lib/assetUrl";
import { giphyStillUrl } from "../../lib/giphy";
import StillImg from "../StillImg";
import { dayLabel, startsNewDay } from "../../lib/messageDays";
import { copyText } from "../../lib/clipboard";
import ReactionPill from "../ReactionPill";
import { type DmMessage, type PendingDm } from "../../lib/dms";
import type { DmEmojiKit, DmReactor } from "./emojiKit";

const NO_REACTORS: Record<string, DmReactor> = {};
const NO_PENDING: PendingDm[] = [];

const TIME_FMT = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
const fmtTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : TIME_FMT.format(d);
};
const NEAR_BOTTOM_PX = 120;

/** Same author within 5 minutes groups under the previous row, as in channels. */
function grouped(prev: DmMessage | undefined, m: DmMessage): boolean {
  return !!prev && prev.fromUserId === m.fromUserId && Date.parse(m.sentAt) - Date.parse(prev.sentAt) < 5 * 60_000;
}

export interface DmRowActions {
  openProfile: (username: string) => void;
  reply: (m: DmMessage) => void;
  startEdit: (m: DmMessage) => void;
  cancelEdit: () => void;
  saveEdit: (id: number, text: string) => void;
  remove: (id: number) => void;
  report: (id: number) => void;
  scrollTo: (id: number) => void;
  openMenu: (id: number, x: number, y: number) => void;
  react: (id: number, emoji: string) => void;
  togglePicker: (id: number) => void;
  closePicker: () => void;
}

function AuthorName({ m, onClick }: { m: DmMessage; onClick: () => void }) {
  const style = useUsernameStyle(m.username, { color: true });
  return (
    <button onClick={onClick} style={style} className="text-sm font-semibold text-(--bright-text) hover:underline">
      {m.username === "deleted" ? "Deleted User" : m.username}
    </button>
  );
}

function EditBox({ initial, onSave, onCancel }: { initial: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <div className="mt-0.5">
      <textarea
        value={draft}
        autoFocus
        rows={1}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
            e.preventDefault();
            onSave(draft);
          }
        }}
        className="w-full resize-none [field-sizing:content] rounded-lg border border-(--border-4) bg-(--bg-2) px-2 py-1.5 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
      />
      <p className="mt-1 text-[10px] text-(--text-muted)">
        escape to{" "}
        <button type="button" onClick={onCancel} className="text-(--accent) hover:underline">
          cancel
        </button>
        {" · "}enter to{" "}
        <button type="button" onClick={() => onSave(draft)} className="text-(--accent) hover:underline">
          save
        </button>
      </p>
    </div>
  );
}

const ICON_BTN =
  "rounded p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)";

const Row = memo(function Row({
  m,
  group,
  replyName,
  replyText,
  isMine,
  editing,
  highlighted,
  picking,
  pickBelow,
  meId,
  reactors,
  emoji,
  renderBody,
  actions,
}: {
  m: DmMessage;
  group: boolean;
  replyName: string | undefined;
  replyText: string | undefined;
  isMine: boolean;
  editing: boolean;
  highlighted: boolean;
  picking: boolean;
  pickBelow: boolean;
  meId: string | undefined;
  /** Only rows with reactions get the real map, so a name change elsewhere leaves the rest alone. */
  reactors: Record<string, DmReactor>;
  emoji: DmEmojiKit;
  renderBody: (content: string) => ReactNode;
  actions: DmRowActions;
}) {
  const body = useMemo(() => renderBody(m.content), [renderBody, m.content]);
  return (
    <div
      id={`dm-msg-${m.id}`}
      className={`group relative ${group ? "mt-0.5" : "mt-4"} flex gap-3 rounded-md transition-colors ${
        highlighted ? "border-l-2 border-(--accent) bg-(--accent)/5 pl-2" : "hover:bg-(--bg-1)/40"
      }`}
      onContextMenu={(e) => {
        if (e.shiftKey || (e.target as HTMLElement).closest("a, textarea, input")) return;
        e.preventDefault();
        actions.openMenu(m.id, e.clientX, e.clientY);
      }}
    >
      <div className="pointer-events-none absolute -top-3 right-2 z-10 flex items-center gap-0.5 rounded-md border border-(--border-4) bg-(--bg-3) p-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 touch:hidden">
        <button onClick={() => actions.togglePicker(m.id)} title="Add reaction" aria-label="Add reaction" className={ICON_BTN}>
          <SmilePlus size={13} />
        </button>
        <button onClick={() => actions.reply(m)} title="Reply" aria-label="Reply" className={ICON_BTN}>
          <Reply size={13} />
        </button>
        {isMine ? (
          <>
            <button onClick={() => actions.startEdit(m)} title="Edit message" aria-label="Edit message" className={ICON_BTN}>
              <Pencil size={13} />
            </button>
            <button
              onClick={() => actions.remove(m.id)}
              title="Delete message"
              aria-label="Delete message"
              className="rounded p-1 text-(--text-muted) hover:bg-rose-500/20 hover:text-rose-400"
            >
              <Trash2 size={13} />
            </button>
          </>
        ) : (
          <button onClick={() => actions.report(m.id)} title="Report message" aria-label="Report message" className={ICON_BTN}>
            <Flag size={13} />
          </button>
        )}
      </div>

      <AnimatePresence>
        {picking && emoji.renderPicker((e) => actions.react(m.id, e), actions.closePicker, pickBelow)}
      </AnimatePresence>

      <div className="w-10 shrink-0">
        {!group && (
          <DecoratedAvatar
            src={m.avatarUrl}
            size={40}
            username={m.username}
            animateOnHover
            onClick={() => actions.openProfile(m.username)}
            wrapClassName="mt-0.5"
            className="rounded-full object-cover"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {m.replyToId != null && (
          <button
            onClick={() => actions.scrollTo(m.replyToId as number)}
            className="mb-0.5 flex max-w-full items-center gap-1.5 text-[11px] text-(--text-muted) hover:text-(--text)"
          >
            <Reply size={11} className="shrink-0 rotate-180" />
            <span className="font-medium">{replyName ?? "message"}</span>
            <span className="truncate opacity-80">{replyText || "Jump to message"}</span>
          </button>
        )}
        {!group && (
          <div className="flex items-center gap-2">
            <AuthorName m={m} onClick={() => actions.openProfile(m.username)} />
            <span className="text-[10px] text-(--text-muted)">{fmtTime(m.sentAt)}</span>
          </div>
        )}
        {editing ? (
          <EditBox initial={m.content} onSave={(t) => actions.saveEdit(m.id, t)} onCancel={actions.cancelEdit} />
        ) : (
          m.content && (
            <p className="whitespace-pre-wrap break-words text-sm text-(--text)">
              {body}
              {m.editedAt && (
                <span className="ml-1 align-baseline text-[10px] text-(--text-muted)" title={`Edited ${fmtTime(m.editedAt)}`}>
                  (edited)
                </span>
              )}
            </p>
          )
        )}
        {m.imageUrl && (
          <a href={mediaUrl(m.imageUrl)} target="_blank" rel="noreferrer" className="mt-1 block w-fit max-sm:max-w-full">
            <StillImg
              src={mediaUrl(m.imageUrl)}
              still={giphyStillUrl(m.imageUrl)}
              alt="attachment"
              loading="lazy"
              decoding="async"
              className="max-h-80 max-w-sm rounded-lg border border-(--border-4) object-cover max-sm:max-w-full"
            />
          </a>
        )}
        {m.reactions && m.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.reactions.map((g) => (
              <ReactionPill
                key={g.emoji}
                emoji={g.emoji}
                src={emoji.src(g.emoji)}
                mine={!!meId && g.userIds.includes(meId)}
                onToggle={() => actions.react(m.id, g.emoji)}
                reactors={g.userIds.map((id) => ({
                  id,
                  name: reactors[id]?.name || "Unknown user",
                  avatar: reactors[id]?.avatar ?? "",
                }))}
              />
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          actions.openMenu(m.id, r.left, r.bottom);
        }}
        aria-label="Message options"
        title="Message options"
        className="-mx-2 -my-1 hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text) touch:flex"
      >
        <MoreHorizontal size={16} />
      </button>
    </div>
  );
});

/** Messages of one conversation. Draws the same row look as channels, with
 * the channel page's own renderer for the text. */
export default function DmMessages({
  messages,
  hasMore,
  meId,
  onLoadOlder,
  renderBody,
  openProfile,
  onReply,
  onEdit,
  onDelete,
  onReport,
  onReact,
  reactors,
  emoji,
  header,
  pending = NO_PENDING,
  me,
}: {
  messages: DmMessage[];
  hasMore: boolean;
  meId: string | undefined;
  onLoadOlder: () => Promise<void>;
  renderBody: (content: string) => ReactNode;
  openProfile: (username: string) => void;
  onReply: (m: DmMessage) => void;
  onEdit: (id: number, text: string) => Promise<void>;
  onDelete: (id: number) => void;
  onReport: (id: number) => void;
  onReact: (id: number, emoji: string) => void;
  reactors: Record<string, DmReactor>;
  emoji: DmEmojiKit;
  header?: ReactNode;
  /** Your sends still being screened, drawn greyed after the thread. */
  pending?: PendingDm[];
  /** For drawing a pending send before the server has said who sent it. */
  me?: { username: string; avatarUrl: string };
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastId = useRef<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [flash, setFlash] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pickingId, setPickingId] = useState<number | null>(null);
  const [pickBelow, setPickBelow] = useState(false);

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  // The newest message arriving keeps a reader at the bottom in place; one
  // scrolled up into history is left alone.
  const newest = messages.length ? messages[messages.length - 1].id : null;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const first = lastId.current === null;
    if (first || pinned.current) el.scrollTop = el.scrollHeight;
    lastId.current = newest;
  }, [newest]);
  // Your own send always brings the thread to the bottom, scrolled up or not.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pending.length) el.scrollTop = el.scrollHeight;
  }, [pending.length]);

  // Latest handlers behind one stable object, so a row re-renders for its own
  // message only.
  const latest = useRef({ onReply, onEdit, onDelete, onReport, onReact, openProfile, byId });
  useEffect(() => {
    latest.current = { onReply, onEdit, onDelete, onReport, onReact, openProfile, byId };
  });
  const actions = useMemo<DmRowActions>(
    () => ({
      openProfile: (u) => latest.current.openProfile(u),
      reply: (m) => latest.current.onReply(m),
      startEdit: (m) => setEditingId(m.id),
      cancelEdit: () => setEditingId(null),
      saveEdit: (id, text) => {
        const t = text.trim();
        const old = latest.current.byId.get(id);
        if (!t || t === old?.content) {
          setEditingId(null);
          return;
        }
        latest.current.onEdit(id, t).then(() => setEditingId(null), () => {});
      },
      remove: (id) => latest.current.onDelete(id),
      report: (id) => latest.current.onReport(id),
      scrollTo: (id) => {
        const el = scroller.current?.querySelector(`#dm-msg-${id}`);
        if (!el) return;
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        setFlash(id);
        setTimeout(() => setFlash((f) => (f === id ? null : f)), 1500);
      },
      openMenu: (id, x, y) => setMenu({ id, x, y }),
      react: (id, e) => {
        setPickingId(null);
        latest.current.onReact(id, e);
      },
      togglePicker: (id) => {
        // The picker is about 260px tall and the scroller clips it, so a row
        // near the top of a short thread opens it underneath instead.
        const row = scroller.current?.querySelector(`#dm-msg-${id}`);
        const top = scroller.current?.getBoundingClientRect().top ?? 0;
        setPickBelow(!!row && row.getBoundingClientRect().top - top < 280);
        setPickingId((p) => (p === id ? null : id));
      },
      closePicker: () => setPickingId(null),
    }),
    [],
  );

  const menuMsg = menu ? byId.get(menu.id) : undefined;
  const items: (MenuEntry | false)[] = menuMsg
    ? [
        { label: "Add reaction", icon: <SmilePlus size={14} />, onSelect: () => setPickingId(menuMsg.id) },
        { label: "Reply", icon: <Reply size={14} />, onSelect: () => onReply(menuMsg) },
        { label: "Copy text", icon: <Copy size={14} />, onSelect: () => void copyText(menuMsg.content) },
        menuMsg.fromUserId === meId && {
          label: "Edit message",
          icon: <Pencil size={14} />,
          onSelect: () => setEditingId(menuMsg.id),
        },
        menuMsg.fromUserId === meId && {
          label: "Delete message",
          icon: <Trash2 size={14} />,
          danger: true,
          onSelect: () => onDelete(menuMsg.id),
        },
        menuMsg.fromUserId !== meId && {
          label: "Report message",
          icon: <Flag size={14} />,
          danger: true,
          onSelect: () => onReport(menuMsg.id),
        },
      ]
    : [];

  const loadOlder = useCallback(async () => {
    const el = scroller.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    setLoadingOlder(true);
    try {
      await onLoadOlder();
    } finally {
      setLoadingOlder(false);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before;
      });
    }
  }, [onLoadOlder]);

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 sm:px-4"
    >
      {header}
      {hasMore && (
        <button
          onClick={loadOlder}
          disabled={loadingOlder}
          className="mx-auto mt-3 block rounded-lg px-3 py-1 text-xs text-(--text-muted) transition-colors hover:bg-(--bg-2) hover:text-(--text) disabled:opacity-50 disabled:pointer-events-none"
        >
          {loadingOlder ? "Loading…" : "Load earlier messages"}
        </button>
      )}
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = startsNewDay(prev?.sentAt, m.sentAt);
        const reply = m.replyToId != null ? byId.get(m.replyToId) : undefined;
        return (
          <div key={m.id}>
            {newDay && (
              <div className="mt-4 flex items-center gap-3 text-[10px] uppercase tracking-wide text-(--text-muted)">
                <span className="h-px flex-1 bg-(--border-4)" />
                {dayLabel(m.sentAt)}
                <span className="h-px flex-1 bg-(--border-4)" />
              </div>
            )}
            <Row
              m={m}
              group={!newDay && grouped(prev, m)}
              replyName={reply?.username}
              replyText={reply?.content}
              isMine={m.fromUserId === meId}
              editing={editingId === m.id && byId.has(m.id)}
              highlighted={flash === m.id}
              picking={pickingId === m.id}
              pickBelow={pickingId === m.id && pickBelow}
              meId={meId}
              reactors={m.reactions?.length ? reactors : NO_REACTORS}
              emoji={emoji}
              renderBody={renderBody}
              actions={actions}
            />
          </div>
        );
      })}
      {pending.map((p, i) => {
        const last = i > 0 ? null : messages[messages.length - 1];
        const group = i > 0 || (last?.fromUserId === meId && !!last);
        return (
          <div key={p.key} className={`${group ? "mt-0.5" : "mt-4"} flex gap-3 opacity-50`} aria-busy="true">
            <div className="w-10 shrink-0">
              {!group && me && (
                <DecoratedAvatar src={me.avatarUrl} size={40} username={me.username} wrapClassName="mt-0.5" className="rounded-full object-cover" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              {!group && me && <div className="text-sm font-semibold text-(--bright-text)">{me.username}</div>}
              <div className="break-words text-sm text-(--text)">{renderBody(p.content)}</div>
              <div className="text-[10px] text-(--text-muted)">Sending…</div>
            </div>
          </div>
        );
      })}
      {pickingId != null && <div className="fixed inset-0 z-20" onClick={() => setPickingId(null)} />}
      {menu && menuMsg && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </div>
  );
}
