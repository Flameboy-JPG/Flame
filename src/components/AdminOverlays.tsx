import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { appRoot } from "../lib/app-root";
import { adminFetch } from "../lib/admin";
import { getSessionToken } from "../lib/session";
import { applyAchievementGrants } from "../lib/achievements";

type Poll = {
  banned: { reason: string; permanent: boolean; expiresAt: string | null } | null;
  warning: { id: string; reason: string; warnedBy: string } | null;
  command: { id: string; username: string; message: string; expiresAt: string } | null;
  achievementGrants?: { id: string; achievementId: string; grantedBy: string }[];
};

// Global command banner, center-screen warning, banned banner. Polls the
// backend; nothing here captures screens or controls anyone's device.
export function AdminOverlays() {
  const [poll, setPoll] = useState<Poll | null>(null);
  const ackedGrants = useRef(new Set<string>());
  useEffect(() => {
    let live = true;
    const tick = async () => {
      if (!getSessionToken() || document.hidden) return;
      try {
        const p = await adminFetch<Poll>("/api/admin/poll");
        if (live) setPoll(p);
        // Admin-granted achievements: unlock + popup once, then ack so the
        // grant never re-delivers. Unacked grants survive until next join.
        const grants = (p.achievementGrants ?? []).filter((g) => !ackedGrants.current.has(g.id));
        if (grants.length) {
          for (const g of grants) ackedGrants.current.add(g.id);
          applyAchievementGrants(grants.map((g) => g.achievementId));
          void adminFetch("/api/admin/achievement-grants/ack", {
            method: "POST", body: JSON.stringify({ ids: grants.map((g) => g.id) }),
          }).catch(() => {});
        }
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
        <div className="fixed left-0 right-0 top-12 bg-black px-4 py-2 text-center text-sm text-white" style={{ zIndex: 9998, boxShadow: "0 6px 24px rgba(0,0,0,.6), inset 0 -1px 0 var(--accent)" }}>
          <b>{poll.command.username}:</b> {poll.command.message}
        </div>
      )}
      {poll.warning && !poll.banned && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/70 p-4" style={{ zIndex: 9999 }}>
          <div className="w-96 max-w-full rounded-2xl border border-(--border-4) p-6 text-center" style={{ background: "linear-gradient(160deg, var(--bg-2), var(--bg-1))", boxShadow: "0 24px 64px rgba(0,0,0,.7), 0 0 32px var(--accent-glow)" }}>
            <div className="text-lg font-bold text-(--bright-text)">⚠ Warning</div>
            <p className="mt-2 text-sm text-(--text)">{poll.warning.reason || "You have received a warning."}</p>
            <p className="mt-1 text-xs text-(--text-muted)">From {poll.warning.warnedBy}</p>
            <button onClick={ack} className="mt-4 rounded-lg bg-(--accent) px-5 py-2 text-sm font-semibold text-black" style={{ boxShadow: "0 4px 18px var(--accent-glow)" }}>OK</button>
          </div>
        </div>
      )}
      {poll.banned && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/90 p-4" style={{ zIndex: 10000 }}>
          <div className="w-96 max-w-full rounded-2xl border p-6 text-center" style={{ borderColor: "#f43f5e", background: "linear-gradient(160deg, var(--bg-2), var(--bg-1))", boxShadow: "0 24px 64px rgba(0,0,0,.8), 0 0 40px rgba(244,63,94,.45)" }}>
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
