import { useCallback, useEffect, useState } from "react";
import { relTime } from "../lib/duration";
import { ERROR_BANNER } from "../lib/ui";

type Person = { id: string; username: string | null };

interface Entry {
  id: number;
  at: string;
  action: string;
  status: number | null;
  owner: Person;
  user: Person;
}

// VIEW_AS_LOG_PAGE on the server: a full page means there may be more.
const PAGE = 100;

// What owners did through "Sign in as them". The chat and audit logs show
// those actions as the person's own; this tab, owners only, says who it was.
export default function ViewAsLog({
  authHeaders,
  openUser,
}: {
  authHeaders: Record<string, string>;
  openUser: (username: string) => void;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const load = useCallback(
    async (before?: number) => {
      const res = await fetch(`/api/mod/view-as/log${before ? `?before=${before}` : ""}`, { headers: authHeaders });
      if (!res.ok) throw new Error();
      return ((await res.json()) as { entries: Entry[] }).entries;
    },
    [authHeaders],
  );

  useEffect(() => {
    let stale = false;
    load()
      .then((rows) => {
        if (stale) return;
        setEntries(rows);
        setMore(rows.length === PAGE);
        setError("");
      })
      .catch(() => {
        if (!stale) setError("Failed to load the sign-in log");
      });
    return () => {
      stale = true;
    };
  }, [load, reload]);

  const loadMore = async () => {
    const last = entries?.[entries.length - 1];
    if (!last) return;
    try {
      const rows = await load(last.id);
      setEntries((prev) => [...(prev ?? []), ...rows]);
      setMore(rows.length === PAGE);
    } catch {
      setError("Failed to load the sign-in log");
    }
  };

  const name = (p: Person) =>
    p.username ? (
      <button
        type="button"
        onClick={() => openUser(p.username!)}
        className="font-medium text-(--bright-text) hover:underline"
      >
        @{p.username}
      </button>
    ) : (
      <span className="text-(--text-muted)">a deleted account</span>
    );

  return (
    <section className="p-2">
      <div className="flex items-center justify-between px-2 pb-2">
        <span className="text-[10px] uppercase tracking-wide text-(--text-muted)">
          Signed in as someone · owners only
        </span>
        <button
          type="button"
          onClick={() => setReload((n) => n + 1)}
          className="text-xs text-(--text-muted) hover:text-(--bright-text)"
        >
          Refresh
        </button>
      </div>
      {error && <div className={`mx-2 mb-2 ${ERROR_BANNER}`}>{error}</div>}
      {entries === null && !error && <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>}
      {entries?.length === 0 && (
        <p className="p-4 text-center text-xs text-(--text-muted)">Nobody has signed in as anyone yet.</p>
      )}
      {entries?.map((e) => (
        <div key={e.id} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-xs text-(--text) hover:bg-(--bg-2)">
          <span
            className="w-10 shrink-0 pt-px text-[11px] text-(--text-muted)"
            title={new Date(e.at).toLocaleString()}
          >
            {relTime(e.at)}
          </span>
          <div className="min-w-0 flex-1">
            <p>
              {name(e.owner)} {e.action === "signed in" ? "signed in as" : "as"} {name(e.user)}
            </p>
            {e.action !== "signed in" && (
              <p className="truncate font-mono text-[11px] text-(--text-muted)" title={e.action}>
                {e.action}{" "}
                <span className={e.status !== null && e.status >= 400 ? "text-rose-400" : ""}>{e.status}</span>
              </p>
            )}
          </div>
        </div>
      ))}
      {more && (
        <div className="p-2 text-center">
          <button
            type="button"
            onClick={() => void loadMore()}
            className="text-xs text-(--text-muted) hover:text-(--bright-text)"
          >
            Load more
          </button>
        </div>
      )}
    </section>
  );
}
