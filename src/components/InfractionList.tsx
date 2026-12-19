import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Ban, Clock, Trash2, X } from "lucide-react";
import { confirmDialog } from "../lib/dialog";
import { askDisclosure } from "../lib/modPrompts";

interface Infraction {
  id: string;
  kind: "warn" | "mute" | "ban";
  reason: string;
  issuedBy: string;
  createdAt: string;
  // Decided by the server: how long an infraction counts is staff policy,
  // and the barriers it drives are enforced there.
  active: boolean;
  // Excused rows stay on the record and count for nothing. Optional: a
  // server older than this page sends neither.
  excused?: boolean;
  excusedBy?: string | null;
}

interface Props {
  userId: string;
  authHeaders: Record<string, string>;
  // Bumped by the parent after it warns or times the user out, since those
  // happen outside this component and each adds a row.
  version: number;
  // Owners also pick whether the excuse is announced and logged, and may
  // remove an infraction from the record entirely.
  owner: boolean;
  onError: (message: string) => void;
  // Removing an infraction can lift an automatic timeout, which the parent's
  // mute controls would otherwise keep showing.
  onRemoved: () => void;
  // The channel the moderator has open, so "excused" is announced there.
  getRoom?: () => string | null | undefined;
}

export default function InfractionList({ userId, authHeaders, version, owner, onError, onRemoved, getRoom }: Props) {
  const [rows, setRows] = useState<Infraction[] | null>(null);
  // Refetched after an excuse, which only the server can fill in (who did it).
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stale = false;
    fetch(`/api/mod/warnings/${userId}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : []))
      .then((list: Infraction[]) => {
        if (!stale) setRows(list);
      })
      .catch(() => {
        if (!stale) setRows([]);
      });
    return () => {
      stale = true;
    };
  }, [userId, authHeaders, version, reload]);

  // `hide` takes it off the record entirely, which the server allows owners
  // only; otherwise it stays, marked excused.
  const excuse = useCallback(
    async (row: Infraction, hide: boolean) => {
      const lifts = " Any slowmode or automatic timeout it was holding up is lifted.";
      const title = hide ? "Remove from record" : "Excuse infraction";
      const confirmText = hide ? "Remove" : "Excuse";
      const message = hide
        ? `Remove "${row.reason}" from their record entirely? Nobody will see it again, them included.`
        : `Excuse "${row.reason}"? It stays on their record marked excused and stops counting.`;
      // An excused one already lifted its timeouts and was announced, so
      // there is nothing left to show anywhere.
      const show = row.excused
        ? (await confirmDialog({ title, message, confirmText, danger: true })) && { announce: false, audit: false }
        : await askDisclosure({ owner, title, message: message + lifts, confirmText, confirm: true, danger: hide });
      if (!show) return;
      const room = getRoom?.();
      const roomParam = room ? `&room=${encodeURIComponent(room)}` : "";
      const res = await fetch(
        `/api/mod/warnings/${row.id}?announce=${+show.announce}&audit=${+show.audit}${roomParam}${hide ? "&hide=1" : ""}`,
        { method: "DELETE", headers: authHeaders },
      );
      if (res.ok) {
        setReload((n) => n + 1);
        if (!row.excused) onRemoved();
      } else onError((await res.json().catch(() => null))?.error || "Couldn't do that");
    },
    [authHeaders, owner, onError, onRemoved, getRoom],
  );

  const active = rows?.filter((r) => r.active).length ?? 0;

  return (
    <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
      <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-rose-300/80">
        Infractions
        {active > 0 && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-amber-400">
            {active} active
          </span>
        )}
      </p>
      {rows === null ? null : rows.length === 0 ? (
        <p className="text-xs text-(--text-muted)">None on record.</p>
      ) : (
        rows.map((row) => (
          <div
            key={row.id}
            className={`flex items-start gap-2 rounded-md bg-(--bg-3) py-1 pl-2 pr-1 ${row.active ? "" : "opacity-50"}`}
          >
            <span className="mt-1 shrink-0 text-amber-400" title={row.kind === "ban" ? "Ban" : row.kind === "mute" ? "Timeout" : "Warning"}>
              {row.kind === "ban" ? <Ban size={14} /> : row.kind === "mute" ? <Clock size={14} /> : <AlertTriangle size={14} />}
            </span>
            <span className="min-w-0 flex-1 py-0.5">
              <span className="block break-words text-xs text-(--text)">{row.reason}</span>
              <span className="block text-[11px] text-(--text-muted)">
                {row.issuedBy} ·{" "}
                {new Date(row.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                })}
                {row.excused
                  ? ` · excused${row.excusedBy ? ` by ${row.excusedBy}` : ""}`
                  : row.active
                    ? ""
                    : " · expired"}
              </span>
            </span>
            {!row.excused && (
              <button
                onClick={() => excuse(row, false)}
                aria-label="Excuse infraction"
                title="Excuse infraction"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-4) hover:text-(--bright-text) transition-colors"
              >
                <X size={16} />
              </button>
            )}
            {owner && (
              <button
                onClick={() => excuse(row, true)}
                aria-label="Remove from record"
                title="Remove from record"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-4) hover:text-rose-400 transition-colors"
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        ))
      )}
    </div>
  );
}
