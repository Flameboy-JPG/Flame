import { useEffect, useState } from "react";
import { Clock, Globe, Trash2 } from "lucide-react";
import {
  clearBrowsingHistory,
  getBrowsingHistory,
  type BrowsingHistoryEntry,
} from "../lib/browsingHistory";

export default function HistoryPage() {
  const [entries, setEntries] = useState<BrowsingHistoryEntry[]>(() => getBrowsingHistory());

  useEffect(() => {
    const refresh = () => setEntries(getBrowsingHistory());
    window.addEventListener("flame:history", refresh);
    return () => window.removeEventListener("flame:history", refresh);
  }, []);

  return (
    <div className="h-full w-full overflow-y-auto bg-(--bg)">
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-(--bright-text)">Browsing history</h1>
            <p className="mt-1 text-xs text-(--text-muted)">Websites you've opened in Flame on this device.</p>
          </div>
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() => {
              clearBrowsingHistory();
              setEntries([]);
            }}
            className="flex items-center gap-2 rounded-lg border border-(--border-4) px-3 py-2 text-xs text-(--text) transition-colors hover:border-rose-500 hover:text-rose-400 disabled:opacity-40"
          >
            <Trash2 size={14} /> Clear history
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-(--border-4) px-5 py-12 text-center">
            <Clock size={24} className="mx-auto mb-3 text-(--text-muted)" />
            <p className="text-sm font-medium text-(--bright-text)">No browsing history yet</p>
            <p className="mt-1 text-xs text-(--text-muted)">Websites you open will appear here.</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-(--border-4)">
            {entries.map((entry) => (
              <button
                key={entry.url}
                type="button"
                onClick={() => window.__flameNavigate?.(entry.url)}
                className="flex w-full items-center gap-3 border-b border-(--border-4) px-4 py-3 text-left last:border-0 hover:bg-(--bg-2)"
              >
                <Globe size={17} className="shrink-0 text-(--text-muted)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-(--bright-text)">{entry.title}</span>
                  <span className="block truncate text-xs text-(--text-muted)">{entry.url}</span>
                </span>
                <span className="shrink-0 text-[11px] text-(--text-muted)">{new Date(entry.visitedAt).toLocaleString()}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
