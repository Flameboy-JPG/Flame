import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { mediaUrl } from "../lib/assetUrl";
import { relTime } from "../lib/duration";

export type LogKind = "audit" | "chat";

interface LogUser {
  id: string | null;
  username: string | null;
}

interface LogItem {
  id: number;
  type: string;
  at: string;
  actor: LogUser | null;
  target: LogUser | null;
  data: Record<string, unknown>;
}

interface Props {
  kind: LogKind;
  authHeaders: Record<string, string>;
  labels: Record<string, string>;
  onOpenUser: (username: string) => void;
  /** Locks the list to one user and drops the filter bar, for the user sheet. */
  target?: string;
}

// Audit fields worth a line under the entry, in reading order.
const DETAIL_FIELDS: [string, string][] = [
  ["duration", "Duration"],
  ["reason", "Reason"],
  ["role", "Role"],
  ["category", "Category"],
  ["changes", "Changes"],
  ["count", "Count"],
  ["failedCount", "Failed"],
  ["amount", "Amount"],
  ["note", "Note"],
  ["room", "Channel"],
  ["previous", "Previous"],
];

const FIELD =
  "h-8 min-w-0 flex-1 rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-xs text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)";

export default function ModLogs({ kind, authHeaders, labels, onOpenUser, target }: Props) {
  const [type, setType] = useState("");
  const [actor, setActor] = useState("");
  const [targetInput, setTargetInput] = useState("");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<LogItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Typing fires overlapping requests; only the newest may land.
  const requestRef = useRef(0);

  const load = useCallback(
    async (before?: number) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError("");
      try {
        const qs = new URLSearchParams({ kind });
        if (type) qs.set("type", type);
        if (actor.trim()) qs.set("actor", actor.trim());
        const who = target ?? targetInput.trim();
        if (who) qs.set("target", who);
        if (q.trim()) qs.set("q", q.trim());
        if (target) qs.set("limit", "10");
        if (before) qs.set("before", String(before));
        const res = await fetch(`/api/mod/logs?${qs}`, { headers: authHeaders });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed to load the log");
        if (request !== requestRef.current) return;
        setItems((prev) => (before ? [...prev, ...data.items] : data.items));
        setNext(data.next);
      } catch (e) {
        if (request === requestRef.current) {
          setError(e instanceof Error ? e.message : "Failed to load the log");
        }
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [kind, authHeaders, type, actor, targetInput, q, target],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  const userButton = (user: LogUser | null) =>
    user?.username ? (
      <button
        type="button"
        onClick={() => onOpenUser(user.username!)}
        className="font-semibold text-(--bright-text) hover:underline"
      >
        @{user.username}
      </button>
    ) : (
      <span className="font-semibold text-(--text-muted)">someone</span>
    );

  const text = (value: unknown) => (value == null ? "" : String(value));

  // The server only stores the one value it accepts; anything else is ignored.
  const viaTag = (item: LogItem) =>
    item.data.via === "report_assistant" ? (
      <>
        {" "}
        <span className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">
          via Report assistant
        </span>
      </>
    ) : null;

  const renderAudit = (item: LogItem) => {
    const details = DETAIL_FIELDS.filter(([key]) => text(item.data[key]) !== "");
    return (
      <>
        <div className="flex items-baseline gap-2 text-xs text-(--text)">
          <p className="min-w-0 flex-1 break-words">
            {userButton(item.actor)} {labels[item.type] ?? item.type}{" "}
            {item.target?.username
              ? userButton(item.target)
              : text(item.data.targetLabel)}
            {viaTag(item)}
          </p>
          <time className="shrink-0 text-[11px] text-(--text-muted)" title={item.at}>
            {relTime(item.at)}
          </time>
        </div>
        {details.length > 0 && (
          <dl className="mt-1 space-y-0.5 text-[11px] text-(--text-muted)">
            {details.map(([key, label]) => (
              <div key={key} className="flex gap-1.5">
                <dt className="shrink-0">{label}:</dt>
                <dd className="min-w-0 break-words text-(--text)">{text(item.data[key])}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    );
  };

  const renderChat = (item: LogItem) => {
    const edited = item.type === "message.edited";
    const self = item.actor?.id != null && item.actor.id === item.target?.id;
    const imageUrl = text(item.data.imageUrl);
    return (
      <>
        <div className="flex items-baseline gap-2 text-xs text-(--text)">
          <p className="min-w-0 flex-1 break-words">
            <span className="text-(--text-muted)">#{text(item.data.room)}</span>{" "}
            {userButton(item.target)}
            {edited
              ? " edited a message"
              : self
                ? " deleted their message"
                : <>’s message was deleted by {userButton(item.actor)}</>}
            {viaTag(item)}
          </p>
          <time className="shrink-0 text-[11px] text-(--text-muted)" title={item.at}>
            {relTime(item.at)}
          </time>
        </div>
        {edited && (
          <p className="mt-1.5 whitespace-pre-wrap break-words rounded-lg bg-(--bg-1) px-2 py-1.5 text-sm text-(--text-muted) line-through">
            {text(item.data.previousContent) || "(no text)"}
          </p>
        )}
        <p className="mt-1.5 whitespace-pre-wrap break-words rounded-lg bg-(--bg-1) px-2 py-1.5 text-sm text-(--bright-text)">
          {text(item.data.content) || "(no text)"}
        </p>
        {imageUrl && (
          <a href={mediaUrl(imageUrl)} target="_blank" rel="noreferrer">
            <img
              src={mediaUrl(imageUrl)}
              loading="lazy"
              decoding="async"
              alt="Attached to the message"
              className="mt-1.5 max-h-40 rounded-lg border border-(--border-4)"
            />
          </a>
        )}
      </>
    );
  };

  const list = (
    <>
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}
      <ul className="space-y-1.5">
        {items.map((item) => (
          <li key={item.id} className="rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2">
            {kind === "audit" ? renderAudit(item) : renderChat(item)}
          </li>
        ))}
      </ul>
      {!loading && !error && items.length === 0 && (
        <p className="p-4 text-center text-xs text-(--text-muted)">
          {kind === "audit" ? "No staff actions logged" : "No deleted or edited messages logged"}
          {target ? " for this user." : " yet. Older history is in the log channel."}
        </p>
      )}
      {next && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(next)}
          className="h-8 w-full rounded-lg border border-(--border-4) bg-(--bg-2) text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:pointer-events-none disabled:opacity-50"
        >
          {loading ? "Loading…" : "Load older"}
        </button>
      )}
    </>
  );

  if (target) return <div className="space-y-1.5">{list}</div>;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-(--border-4) px-4 py-2">
        {kind === "audit" && (
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            aria-label="Action"
            className={`${FIELD} max-w-48`}
          >
            <option value="">All actions</option>
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
        <input
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          placeholder={kind === "audit" ? "By @user" : "Deleted by @user"}
          aria-label="Actor"
          className={FIELD}
        />
        <input
          value={targetInput}
          onChange={(e) => setTargetInput(e.target.value)}
          placeholder={kind === "audit" ? "On @user" : "Author @user"}
          aria-label="Target"
          className={FIELD}
        />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={kind === "audit" ? "Search reasons" : "Search messages"}
          aria-label="Search"
          className={FIELD}
        />
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh"
          title="Refresh"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="flex-1 space-y-1.5 overflow-y-auto p-4">{list}</div>
    </div>
  );
}
