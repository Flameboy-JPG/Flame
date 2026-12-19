import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Search, User, Users } from "lucide-react";
import { mediaUrl } from "../../lib/assetUrl";
import { relTime } from "../../lib/duration";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { BTN_SECONDARY, COUNT_BADGE, ERROR_BANNER, INPUT } from "../../lib/ui";

interface Member {
  id: string;
  username: string;
}

interface Conversation {
  id: string;
  kind: string;
  name: string | null;
  members: Member[];
  messageCount: number;
  lastMessageAt: string | null;
  openFlags: number;
}

interface Msg {
  id: number;
  fromUserId: string;
  username: string;
  content: string;
  sentAt: string;
  imageUrl?: string | null;
}

interface Thread {
  conversation: { id: string; kind: string; name: string | null; members: Member[] };
  messages: Msg[];
  hasMore: boolean;
}

const label = (c: { name: string | null; members: Member[] }) =>
  c.name || c.members.map((m) => m.username).join(", ") || "Empty conversation";

// Staff reading private conversations. The server logs every open, and the
// notice says so before anyone clicks.
export default function ConversationsTab({ authHeaders }: { authHeaders: Record<string, string> }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Conversation[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [thread, setThread] = useState<Thread | null>(null);
  const [threadErr, setThreadErr] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const url = useCallback(
    (after?: string) => {
      const p = new URLSearchParams();
      if (all) p.set("all", "1");
      if (query) p.set("q", query);
      if (after) p.set("cursor", after);
      return `/api/mod/conversations?${p}`;
    },
    [all, query],
  );

  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stale = false;
    fetch(url(), { headers: authHeaders })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json() as Promise<{ conversations: Conversation[]; nextCursor: string | null }>;
      })
      .then((body) => {
        if (stale) return;
        setRows(body.conversations);
        setCursor(body.nextCursor);
        setError("");
      })
      .catch(() => {
        if (!stale) setError("Failed to load conversations");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders, url, reload]);

  useVisiblePoll(() => setReload((n) => n + 1), thread ? null : 30_000, root);

  const more = async () => {
    if (!cursor) return;
    try {
      const res = await fetch(url(cursor), { headers: authHeaders });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { conversations: Conversation[]; nextCursor: string | null };
      setRows((prev) => {
        const seen = new Set((prev ?? []).map((c) => c.id));
        return [...(prev ?? []), ...body.conversations.filter((c) => !seen.has(c.id))];
      });
      setCursor(body.nextCursor);
    } catch {
      setError("Failed to load more conversations");
    }
  };

  const openThread = async (id: string) => {
    setThreadErr("");
    try {
      const res = await fetch(`/api/mod/conversations/${id}/messages?limit=50`, { headers: authHeaders });
      if (!res.ok) throw new Error();
      setThread((await res.json()) as Thread);
    } catch {
      setError("Failed to open the conversation");
    }
  };

  const older = async () => {
    if (!thread || loadingOlder || thread.messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const before = Math.min(...thread.messages.map((m) => m.id));
      const res = await fetch(
        `/api/mod/conversations/${thread.conversation.id}/messages?before=${before}&limit=50`,
        { headers: authHeaders },
      );
      if (!res.ok) throw new Error();
      const body = (await res.json()) as Thread;
      setThread((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.messages.map((m) => m.id));
        const add = body.messages.filter((m) => !seen.has(m.id));
        return { ...prev, messages: [...add, ...prev.messages], hasMore: body.hasMore };
      });
    } catch {
      setThreadErr("Failed to load older messages");
    } finally {
      setLoadingOlder(false);
    }
  };

  if (thread) {
    const ordered = [...thread.messages].sort((a, b) => a.id - b.id);
    return (
      <div ref={root} className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-(--border-4) px-4 py-2">
          <button
            type="button"
            onClick={() => setThread(null)}
            aria-label="Back to conversations"
            title="Back"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
          >
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-(--bright-text)">{label(thread.conversation)}</p>
            <p className="truncate text-[11px] text-(--text-muted)">
              {thread.conversation.members.map((m) => m.username).join(", ")} · read only
            </p>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {threadErr && <div className={`${ERROR_BANNER} mb-3`}>{threadErr}</div>}
          {thread.hasMore && (
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void older()}
              className={`${BTN_SECONDARY} mx-auto mb-3 block`}
            >
              Load older
            </button>
          )}
          {ordered.length === 0 && (
            <p className="py-8 text-center text-xs text-(--text-muted)">No messages.</p>
          )}
          <div className="flex flex-col gap-2">
            {ordered.map((m) => (
              <div key={m.id} className="text-xs">
                <span className="font-medium text-(--bright-text)">{m.username}</span>
                <span className="ml-2 text-[10px] text-(--text-muted)">{new Date(m.sentAt).toLocaleString()}</span>
                {m.content && (
                  <p className="whitespace-pre-wrap break-words text-(--text)">{m.content}</p>
                )}
                {m.imageUrl && (
                  <img
                    src={mediaUrl(m.imageUrl)}
                    alt="Attachment"
                    loading="lazy"
                    className="mt-1 max-h-56 max-w-full rounded-lg border border-(--border-4) object-contain"
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={root} className="flex-1 min-h-0 overflow-y-auto p-4">
      <p className="mb-3 text-xs text-(--text-muted)">Every conversation you open is logged.</p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 max-sm:basis-full">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-muted)" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by username"
            className={`${INPUT} pl-9`}
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-(--text)">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Show all (default: active in the last 10 days)
        </label>
      </div>
      {error && <div className={`${ERROR_BANNER} mb-3`}>{error}</div>}
      {rows === null && !error && <p className="py-8 text-center text-xs text-(--text-muted)">Loading…</p>}
      {rows?.length === 0 && (
        <p className="py-8 text-center text-xs text-(--text-muted)">No conversations.</p>
      )}
      <div className="flex flex-col gap-1">
        {rows?.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => void openThread(c.id)}
            className="flex w-full items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-left hover:bg-(--bg-3) transition-colors"
          >
            <span className="text-(--text-muted)">
              {c.kind === "dm" ? <User size={14} /> : <Users size={14} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-(--bright-text)">{label(c)}</span>
              {c.name && (
                <span className="block truncate text-[11px] text-(--text-muted)">
                  {c.members.map((m) => m.username).join(", ")}
                </span>
              )}
            </span>
            {c.openFlags > 0 && (
              <span className={COUNT_BADGE} title={`${c.openFlags} open flag${c.openFlags === 1 ? "" : "s"}`}>
                {c.openFlags}
              </span>
            )}
            <span className="shrink-0 text-right text-[11px] text-(--text-muted)">
              <span className="block">{c.messageCount} msgs</span>
              <span className="block">{c.lastMessageAt ? relTime(c.lastMessageAt) : "never"}</span>
            </span>
          </button>
        ))}
      </div>
      {cursor && (
        <button type="button" onClick={() => void more()} className={`${BTN_SECONDARY} mx-auto mt-3 block`}>
          Load more
        </button>
      )}
    </div>
  );
}
