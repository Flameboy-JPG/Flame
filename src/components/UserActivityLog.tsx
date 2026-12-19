import { History, MousePointerClick } from "lucide-react";
import type { ActivityKind } from "../lib/activity";
import { relTime } from "../lib/duration";
import { describe, openActivity, parseDetail } from "../lib/staffActivity";
import { KindIcon } from "./ActivityBadge";

export interface ActivityEntry {
  id: number;
  action: string;
  detail: string | null;
  at: string;
}

export interface Seen {
  online: boolean;
  idle: boolean;
  lastSeenAt: string | null;
  last: ActivityEntry | null;
}

function EntryIcon({ entry }: { entry: ActivityEntry }) {
  if (entry.action === "status")
    return <KindIcon kind={parseDetail(entry.detail).kind as ActivityKind} />;
  return <MousePointerClick size={12} className="shrink-0 text-(--text-muted)" />;
}

export function SeenLine({ seen }: { seen: Seen }) {
  const dot = seen.online ? (seen.idle ? "bg-amber-500" : "bg-emerald-500") : "bg-(--text-muted)";
  return (
    <div className="min-w-0 space-y-0.5 text-[11px] text-(--text-muted)">
      <p className="flex items-center gap-1.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        {seen.online
          ? seen.idle
            ? "Online, idle"
            : "Online now"
          : seen.lastSeenAt
            ? `Last seen ${relTime(seen.lastSeenAt)} ago`
            : "Last seen: not recorded yet"}
      </p>
      {seen.last && (
        <p className="flex min-w-0 items-center gap-1.5" title={new Date(seen.last.at).toLocaleString()}>
          <EntryIcon entry={seen.last} />
          <span className="min-w-0 truncate">
            {describe(seen.last)} · {relTime(seen.last.at)} ago
          </span>
        </p>
      )}
    </div>
  );
}

/** Opens cherri://activity on this account in a new tab. */
export function ActivityButton({ username, className }: { username: string; className: string }) {
  return (
    <button type="button" onClick={() => openActivity(username)} className={className}>
      <History size={12} className="shrink-0" /> Activity log
    </button>
  );
}
