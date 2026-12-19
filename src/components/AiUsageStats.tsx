import { useEffect, useState } from "react";
import { mediaUrl } from "../lib/assetUrl";
import { relTime } from "../lib/duration";
import { ERROR_BANNER } from "../lib/ui";

interface StaffUsage {
  id: string;
  username: string;
  display: string;
  pfp: string;
  today: number;
  week: number;
  month: number;
  inputChars: number;
  images: number;
  lastAt: string;
}

// How much each staff member uses the assistant, now that they have no daily
// limit. Counts only: the server never stores what was asked or answered.
export default function AiUsageStats({
  authHeaders,
  openUser,
}: {
  authHeaders: Record<string, string>;
  openUser: (username: string) => void;
}) {
  const [rows, setRows] = useState<StaffUsage[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    fetch("/api/mod/ai-usage", { headers: authHeaders })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json() as Promise<{ items: StaffUsage[] }>;
      })
      .then((data) => {
        if (!stale) setRows(data.items);
      })
      .catch(() => {
        if (!stale) setError("Failed to load AI usage");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders]);

  return (
    <div className="flex-1 overflow-y-auto p-2">
      <p className="px-2 pb-2 text-[11px] text-(--text-muted)">
        Assistant requests by staff over the last 30 days. Message content is never stored.
      </p>
      {error ? (
        <div className={`mx-2 ${ERROR_BANNER}`}>{error}</div>
      ) : rows === null ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">
          No staff have used the assistant yet.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-(--border-4)">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-2 py-2">
              <button
                type="button"
                onClick={() => openUser(r.username)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <img src={mediaUrl(r.pfp)} decoding="async" loading="lazy" alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-(--bright-text)">{r.display || r.username}</span>
                  <span className="truncate text-[11px] font-mono text-(--text-muted)">@{r.username}</span>
                </span>
              </button>
              <span className="flex shrink-0 flex-col items-end tabular-nums">
                <span className="text-sm text-(--bright-text)">
                  <span className="font-semibold">{r.today.toLocaleString()}</span> today ·{" "}
                  {r.week.toLocaleString()} in 7d · {r.month.toLocaleString()} in 30d
                </span>
                <span className="text-[11px] text-(--text-muted)">
                  {r.inputChars.toLocaleString()} chars · {r.images.toLocaleString()} images · last used{" "}
                  {relTime(r.lastAt)} ago
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
