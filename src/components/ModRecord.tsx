import { useEffect, useState } from "react";
import { ScrollText, Undo2 } from "lucide-react";
import { confirmDialog } from "../lib/dialog";
import { relTime } from "../lib/duration";
import { type ModAccess, getModAccess } from "../lib/me";
import { PERMISSIONS, can } from "../lib/permissions";
import { type SnapshotLine, reportedLine } from "../lib/reports";
import { ERROR_BANNER } from "../lib/ui";
import ModLogs from "./ModLogs";
import { SeenLine, type Seen } from "./UserActivityLog";

// Only the parts of /api/mod/status that ProfileModPanel does not draw.
interface Status {
  // Only sent to VIEW_ACTIVITY.
  seen?: Seen;
  // Only sent to the risk tiers.
  watch?: { until: string; label: string } | null;
  // The latest automatic ban still in force, which staff can undo.
  autoban?: { eventId: number } | null;
}

interface UserReport {
  id: string;
  reason: string;
  status: string;
  createdAt: string;
  conversationId: string | null;
  snapshot: SnapshotLine[];
  messageDeleted: boolean;
  message: { content: string; username: string; room: string | null } | null;
}

interface Props {
  userId: string;
  username: string;
  authHeaders: Record<string, string>;
  myPerms: number;
  onOpenUser: (username: string) => void;
  /** Bumped by the parent after the staff panel acts, so this reads again. */
  refresh?: number;
  /** After an undo here, so the staff panel beside it reads again. */
  onChanged?: () => void;
}

const SECTION = "mt-2 space-y-1.5 border-t border-rose-500/20 pt-2";
const HEADING = "flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80";

// The third pill beside the profile card and ProfileModPanel: what is on file
// about someone rather than what can be done to them. The parent keys it by
// user, so a remount is what clears the last person's record.
export default function ModRecord({ userId, username, authHeaders, myPerms, onOpenUser, refresh = 0, onChanged }: Props) {
  const canBan = can(myPerms, PERMISSIONS.BAN_MEMBERS);
  const canReports = can(myPerms, PERMISSIONS.MANAGE_REPORTS);
  // Mirrors the server gate on /api/mod/status.
  const readsStatus =
    can(myPerms, PERMISSIONS.MUTE_MEMBERS) ||
    canBan ||
    can(myPerms, PERMISSIONS.MANAGE_PROFILES) ||
    can(myPerms, PERMISSIONS.VIEW_ACTIVITY);

  const [access, setAccess] = useState<ModAccess | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [reports, setReports] = useState<UserReport[] | null>(null);
  const [error, setError] = useState("");
  // Bumped after an undo so the status and the staff log read the server again.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let stale = false;
    getModAccess()
      .then((a) => !stale && setAccess(a))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    let stale = false;
    const read = <T,>(url: string, set: (value: T) => void) =>
      fetch(url, { headers: authHeaders })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!stale && data) set(data);
        })
        .catch(() => {});
    if (readsStatus) void read<Status>(`/api/mod/status/${encodeURIComponent(userId)}`, setStatus);
    if (canReports) void read<UserReport[]>(`/api/mod/reports?userId=${encodeURIComponent(userId)}`, setReports);
    return () => {
      stale = true;
    };
  }, [userId, authHeaders, readsStatus, canReports, version, refresh]);

  const undoAutoban = async () => {
    if (!status?.autoban) return;
    const ok = await confirmDialog({
      title: "Undo automatic ban",
      message: `Unbans ${username}, lifts the device bans it placed and stops watching them. They are never watched or device-banned again.`,
      confirmText: "Undo ban",
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/mod/watch/autobans/${status.autoban.eventId}/undo`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Action failed");
      setError("");
      setVersion((v) => v + 1);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    }
  };

  // ProfileModPanel already shows last seen to MANAGE_PROFILES.
  const seen = !can(myPerms, PERMISSIONS.MANAGE_PROFILES) ? status?.seen : undefined;
  const autoban = canBan ? status?.autoban : null;
  // A pill with only its header in it is clutter: nothing here is theirs to read.
  if (!readsStatus && !canReports && (!access || (!access.audit && !access.chat))) return null;

  return (
    <div
      className="w-80 max-w-full shrink-0 space-y-1.5 overflow-y-auto rounded-2xl border border-rose-500/20 bg-(--bg-1) shadow-2xl p-4"
      style={{ maxHeight: "32rem" }}
    >
      <p className={`mb-1 ${HEADING}`}>
        <ScrollText size={11} /> Record
      </p>
      {error && <div className={ERROR_BANNER}>{error}</div>}

      {(seen || status?.watch || autoban) && (
        <section className="space-y-1.5">
          {seen && <SeenLine seen={seen} />}
          {status?.watch && (
            <p className="rounded-md bg-(--bg-3) px-2 py-1.5 text-xs text-(--text-muted)">
              <span className="text-amber-400">
                Watched until {new Date(status.watch.until).toLocaleDateString()}
              </span>
              {status.watch.label ? ` · ${status.watch.label}` : ""}
            </p>
          )}
          {autoban && (
            <button
              type="button"
              onClick={() => void undoAutoban()}
              className="flex h-8 w-full items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) px-2 text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors"
            >
              <Undo2 size={14} /> Undo automatic ban
            </button>
          )}
        </section>
      )}

      {reports && (
        <section className={SECTION}>
          <p className={HEADING}>Reports against them ({reports.length})</p>
          {reports.length === 0 ? (
            <p className="text-xs text-(--text-muted)">None.</p>
          ) : (
            <ul className="space-y-1.5">
              {reports.slice(0, 10).map((r) => {
                const line = reportedLine(r);
                const room = r.message?.room ?? r.conversationId;
                return (
                  <li key={r.id} className="rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs">
                    <div className="flex items-baseline gap-2">
                      <p className="min-w-0 flex-1 break-words text-(--bright-text)">{r.reason}</p>
                      <span className="shrink-0 text-[11px] text-(--text-muted)">
                        {r.status} · {relTime(r.createdAt)}
                      </span>
                    </div>
                    {line && (
                      <p className="mt-1 truncate text-[11px] text-(--text-muted)">
                        {r.messageDeleted ? "(deleted) " : ""}
                        {room ? `#${room}: ` : ""}
                        {line.content || "[image]"}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {access?.audit && (
        <section className={SECTION}>
          <p className={HEADING}>Staff actions on them</p>
          <ModLogs
            key={`${version}:${refresh}`}
            kind="audit"
            target={userId}
            authHeaders={authHeaders}
            labels={access.labels}
            onOpenUser={onOpenUser}
          />
        </section>
      )}

      {access?.chat && (
        <section className={SECTION}>
          <p className={HEADING}>Deleted and edited messages</p>
          <ModLogs
            kind="chat"
            target={userId}
            authHeaders={authHeaders}
            labels={access.labels}
            onOpenUser={onOpenUser}
          />
        </section>
      )}
    </div>
  );
}
