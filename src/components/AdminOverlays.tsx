import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { appRoot } from "../lib/app-root";
import { adminFetch } from "../lib/admin";
import { getSessionToken } from "../lib/session";

type Poll = {
  banned: { reason: string; permanent: boolean; expiresAt: string | null } | null;
  warning: { id: string; reason: string; warnedBy: string } | null;
  command: { id: string; username: string; message: string; expiresAt: string } | null;
};

// Global command banner, center-screen warning, banned banner. Polls the
// backend; nothing here captures screens or controls anyone's device.
export function AdminOverlays() {
  const [poll, setPoll] = useState<Poll | null>(null);
  useEffect(() => {
    let live = true;
    const tick = async () => {
      if (!getSessionToken() || document.hidden) return;
      try {
        const p = await adminFetch<Poll>("/api/admin/poll");
        if (live) setPoll(p);
      } catch { /* signed out or backend not updated yet */ }
    };
    void tick();
    const t = setInterval(tick, 3000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!poll) return null;
  const ack = async () => {
    if (!poll.warning) return;
    await adminFetch("/api/admin/warning/ack", { method: "POST", body: JSON.stringify({ id: poll.warning.id }) }).catch(() => {});
    setPoll({ ...poll, warning: null });
  };
  return createPortal(
    <>
      {poll.command && !poll.banned && (
        <div className="fixed left-0 right-0 top-12 bg-black px-4 py-2 text-center text-sm text-white" style={{ zIndex: 9998 }}>
          <b>{poll.command.username}:</b> {poll.command.message}
        </div>
      )}
      {poll.warning && !poll.banned && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/70 p-4" style={{ zIndex: 9999 }}>
          <div className="w-96 max-w-full rounded-2xl border border-(--border-4) bg-(--bg-1) p-6 text-center">
            <div className="text-lg font-bold text-(--bright-text)">Warning</div>
            <p className="mt-2 text-sm text-(--text)">{poll.warning.reason || "You have received a warning."}</p>
            <p className="mt-1 text-xs text-(--text-muted)">From {poll.warning.warnedBy}</p>
            <button onClick={ack} className="mt-4 rounded-lg bg-(--accent) px-4 py-2 text-sm font-semibold text-black">OK</button>
          </div>
        </div>
      )}
      {poll.banned && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/90 p-4" style={{ zIndex: 10000 }}>
          <div className="w-96 max-w-full rounded-2xl border border-rose-500 bg-(--bg-1) p-6 text-center">
            <div className="text-xl font-bold text-rose-400">You are banned from Flame</div>
            {poll.banned.reason && <p className="mt-2 text-sm text-(--text)">{poll.banned.reason}</p>}
            <p className="mt-2 text-xs text-(--text-muted)">
              {poll.banned.permanent ? "This ban is permanent."
                : `Ban ends ${poll.banned.expiresAt ? new Date(poll.banned.expiresAt).toLocaleString() : ""}`}
            </p>
          </div>
        </div>
      )}
    </>,
    appRoot(),
  );
}
