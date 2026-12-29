import { useEffect, useState } from "react";
import { adminFetch, getAdminMe } from "../lib/admin";

// Owner-only ban/warn on a chat profile card. No IP ban, no password access.
export function AdminProfileActions({ username }: { username: string }) {
  const [owner, setOwner] = useState(false);
  const [reason, setReason] = useState("");
  const [mins, setMins] = useState(60);
  const [msg, setMsg] = useState("");
  useEffect(() => { void getAdminMe().then((m) => setOwner(!!m?.can.banWarn)); }, []);
  if (!owner || username.toLowerCase() === "flameboy") return null;
  const act = async (path: string, body: object, ok: string) => {
    try { await adminFetch(path, { method: "POST", body: JSON.stringify(body) }); setMsg(ok); }
    catch (e) { setMsg(String((e as Error).message)); }
  };
  const btn = "rounded-lg bg-(--accent) px-2 py-1 text-xs font-semibold text-black";
  const btnStyle = { boxShadow: "0 3px 12px var(--accent-glow)" } as const;
  const input = "rounded-lg border border-(--border-4) bg-(--bg-2) px-2 py-1 text-xs text-(--text)";
  return (
    <div className="mt-3 border-t border-(--border-4) pt-3">
      <div className="mb-2 text-[10px] uppercase tracking-wide text-(--text-muted)">🛡 Admin</div>
      <input className={`${input} w-full`} placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="mt-2 flex items-center gap-2">
        <input type="number" className={`${input} w-20`} value={mins} min={1} onChange={(e) => setMins(Number(e.target.value))} />
        <span className="text-xs text-(--text-muted)">minutes</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className={btn} style={btnStyle} onClick={() => void act("/api/admin/warn", { username, reason }, "Warning sent")}>Warn</button>
        <button className={btn} style={btnStyle} onClick={() => void act("/api/admin/ban", { username, reason, minutes: mins }, "Banned")}>Ban</button>
        <button className={btn} style={btnStyle} onClick={() => void act("/api/admin/ban", { username, reason, permanent: true }, "Permanently banned")}>Permanent</button>
        <button className={btn} style={btnStyle} onClick={() => void act("/api/admin/unban", { username }, "Unbanned")}>Unban</button>
      </div>
      {msg && <div className="mt-1 text-xs text-(--text-muted)">{msg}</div>}
    </div>
  );
}
