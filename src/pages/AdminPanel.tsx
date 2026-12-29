import { useEffect, useState } from "react";
import { adminFetch, fmtDuration, getAdminMe, type AdminMe } from "../lib/admin";

type Stats = Record<string, number>;
const statRows = (s: Stats) => [
  ["Total Time", fmtDuration(s.totalSeconds ?? 0)],
  ["Messages Chatted", s.messagesChatted ?? 0],
  ["AI Usage", s.aiUsage ?? 0],
  ["Songs Played", s.songs ?? 0],
  ["Websites Opened", s.websitesOpened ?? 0],
  ["Games Played", s.gamesPlayed ?? 0],
  ["Friends", s.friends ?? 0],
  ["Achievements", `${s.achievements ?? 0}/50`],
] as const;
const card = "rounded-2xl border border-(--border-4) bg-(--bg-1) p-4";
const input = "rounded-lg border border-(--border-4) bg-(--bg-2) px-3 py-2 text-sm text-(--text)";
const btn = "rounded-lg bg-(--accent) px-3 py-1.5 text-sm font-semibold text-black disabled:opacity-50";

export default function AdminPanelPage() {
  const [me, setMe] = useState<AdminMe | null>(null);
  const [section, setSection] = useState("Basic");
  const [basic, setBasic] = useState<any>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [security, setSecurity] = useState<any[]>([]);
  const [commands, setCommands] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [cmdText, setCmdText] = useState("");
  const [cmdSecs, setCmdSecs] = useState(3);
  const [roleTab, setRoleTab] = useState("Co-Owner");
  const [cfg, setCfg] = useState<any>(null);
  const [banMins, setBanMins] = useState(60);
  const [reason, setReason] = useState("");

  useEffect(() => { void getAdminMe().then(setMe); }, []);
  useEffect(() => {
    if (!me?.can.panel) return;
    const load = async () => {
      try {
        if (section === "Basic") setBasic(await adminFetch("/api/admin/basic"));
        if (section === "Profiles") setProfiles((await adminFetch<any>("/api/admin/profiles")).profiles);
        if (section === "Security") setSecurity((await adminFetch<any>("/api/admin/security")).online);
        if (section === "Commands") setCommands((await adminFetch<any>("/api/admin/commands")).commands);
        if (section === "Roles") setCfg((await adminFetch<any>("/api/admin/roles")).config);
      } catch (e) { setError(String((e as Error).message)); }
    };
    void load();
    const t = section === "Security" || section === "Commands" ? setInterval(load, 5000) : null;
    return () => { if (t) clearInterval(t); };
  }, [me, section]);

  if (!me) return <div className="p-6 text-(--text)">Loading…</div>;
  if (!me.can.panel) return <div className="p-6 text-(--text)">Admins only.</div>;
  const sections = ["Basic", "Roles", "Profiles", "Security",
    ...(me.can.commands ? ["Commands"] : [])];
  const act = async (path: string, body: any, ok: string, method = "POST") => {
    try { await adminFetch(path, { method, body: JSON.stringify(body) }); setMsg(ok); setError(""); }
    catch (e) { setError(String((e as Error).message)); }
  };

  return (
    <div className="flex h-full text-(--text)">
      <aside className="w-52 shrink-0 border-r border-(--border-4) bg-(--bg-1) p-4">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-bold text-(--bright-text)">Admin Panel</h1>
          <span title={me.role} className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-black"
            style={{ background: me.color }}>{me.role[0]}</span>
        </div>
        <div className="mb-4 text-xs" style={{ color: me.color }}>{me.role}</div>
        {sections.map((s) => {
          const locked = (s === "Roles" && !me.can.roles) || (s === "Security" && !me.can.security);
          return (
            <button key={s} disabled={locked} onClick={() => setSection(s)}
              className={`mb-1 block w-full rounded-lg px-3 py-2 text-left text-sm disabled:opacity-50 ${section === s ? "bg-(--bg-3) font-semibold" : ""}`}>
              {s}{locked ? " 🔒" : ""}
            </button>
          );
        })}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto p-5">
        {msg && <div className="mb-3 text-sm text-emerald-400">{msg}</div>}
        {error && <div className="mb-3 text-sm text-rose-400">{error}</div>}

        {section === "Basic" && basic && (
          <div className={card}>
            <div>Role: <b style={{ color: basic.color }}>{basic.role}</b></div>
            <div>Username: {basic.username}</div>
            <div>Date Joined: {basic.dateJoined ? new Date(basic.dateJoined).toLocaleDateString() : "Unknown"}</div>
            {statRows(basic.stats).map(([k, v]) => <div key={k}>{k}: {v}</div>)}
          </div>
        )}

        {section === "Roles" && cfg && (
          <div>
            <div className="mb-3 flex gap-2">
              {["Co-Owner", "Admins", "Users"].map((t) => (
                <button key={t} onClick={() => setRoleTab(t)} className={btn}>{t}</button>))}
            </div>
            {roleTab !== "Users" && (
              <label className="mb-3 block text-sm">Usernames with this role (comma separated)
                <input className={`${input} mt-1 w-full`} value={(roleTab === "Co-Owner" ? cfg.coOwners : cfg.admins).join(", ")}
                  onChange={(e) => setCfg({ ...cfg, [roleTab === "Co-Owner" ? "coOwners" : "admins"]:
                    e.target.value.split(",").map((x: string) => x.trim()).filter(Boolean) })} />
              </label>
            )}
            <div className="mb-3 flex items-center gap-2 text-sm">Role color
              <input type="color" value={cfg.colors[roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner"]}
                onChange={(e) => setCfg({ ...cfg, colors: { ...cfg.colors,
                  [roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner"]: e.target.value } })} />
            </div>
            <div className="mb-3 text-sm text-(--text-muted)">
              Owner has all permissions. Switches below are off by default for everyone else.
            </div>
            {me.permissions.map((perm) => {
              const r = roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner";
              return (
                <label key={perm} className="flex items-center justify-between border-b border-(--border-4) py-2 text-sm">
                  {perm}
                  <input type="checkbox" checked={!!cfg.permissions[r]?.[perm]}
                    onChange={(e) => setCfg({ ...cfg, permissions: { ...cfg.permissions,
                      [r]: { ...cfg.permissions[r], [perm]: e.target.checked } } })} />
                </label>
              );
            })}
            <button className={`${btn} mt-4`} onClick={async () => {
              try { const r = await adminFetch<any>("/api/admin/roles", { method: "PUT", body: JSON.stringify(cfg) });
                setCfg(r.config); setMsg("Roles saved"); } catch (e) { setError(String((e as Error).message)); }
            }}>Save</button>
          </div>
        )}

        {section === "Profiles" && (
          <div className="flex gap-4">
            <div className="min-w-0 flex-1">
              {profiles.map((p) => (
                <button key={p.username} onClick={() => setSelected(p)}
                  className="mb-1 flex w-full items-center gap-2 rounded-lg bg-(--bg-1) px-3 py-2 text-left text-sm">
                  <span className={`h-2 w-2 rounded-full ${p.online ? "bg-emerald-500" : "bg-(--bg-4)"}`} />
                  {p.username}
                  <span className="rounded-full px-2 text-[10px] font-bold text-black" style={{ background: p.color }}>{p.role}</span>
                  {p.banned && <span className="text-xs text-rose-400">Banned</span>}
                </button>
              ))}
            </div>
            {selected && (
              <div className={`${card} w-80 max-w-full shrink-0`}>
                <div className="font-bold text-(--bright-text)">{selected.username}</div>
                <div className="text-sm">Role: {selected.role}</div>
                <div className="text-sm">Date Joined: {selected.dateJoined ? new Date(selected.dateJoined).toLocaleDateString() : "Unknown"}</div>
                {statRows(selected.stats).map(([k, v]) => <div key={k} className="text-sm">{k}: {v}</div>)}
                {me.can.editProfiles && (
                  <div className="mt-3">
                    <input className={`${input} w-full`} placeholder="Display name" defaultValue={selected.display ?? ""}
                      onBlur={(e) => void act("/api/admin/profile", { username: selected.username, display: e.target.value }, "Profile saved", "PATCH")} />
                    <input className={`${input} mt-2 w-full`} placeholder="Bio" defaultValue={selected.bio ?? ""}
                      onBlur={(e) => void act("/api/admin/profile", { username: selected.username, bio: e.target.value }, "Profile saved", "PATCH")} />
                  </div>
                )}
                {me.can.banWarn && selected.username.toLowerCase() !== "flameboy" && (
                  <div className="mt-4 border-t border-(--border-4) pt-3">
                    <input className={`${input} w-full`} placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div className="mt-2 flex items-center gap-2">
                      <input type="number" className={`${input} w-24`} value={banMins} min={1}
                        onChange={(e) => setBanMins(Number(e.target.value))} />
                      <span className="text-xs">minutes</span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button className={btn} onClick={() => void act("/api/admin/warn", { username: selected.username, reason }, "Warning sent")}>Warn</button>
                      <button className={btn} onClick={() => void act("/api/admin/ban", { username: selected.username, reason, minutes: banMins }, "Banned")}>Ban</button>
                      <button className={btn} onClick={() => void act("/api/admin/ban", { username: selected.username, reason, permanent: true }, "Permanently banned")}>Permanent Ban</button>
                      <button className={btn} onClick={() => void act("/api/admin/unban", { username: selected.username }, "Unbanned")}>Unban</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {section === "Security" && (
          <div>
            <p className="mb-3 text-sm text-(--text-muted)">Real online users and what section/activity they are in. No screen capture.</p>
            {security.map((u) => (
              <div key={u.username} className={`${card} mb-2`}>
                <b>{u.username}</b> · {u.role} · last seen {new Date(u.lastSeen).toLocaleTimeString()}
                <div className="text-sm">{u.activity ? `${u.activity.kind}: ${u.activity.title}` : "No current activity reported"}</div>
                <div className="text-xs text-(--text-muted)">Total time {fmtDuration(u.stats.totalSeconds)} · Messages {u.stats.messagesChatted}</div>
              </div>
            ))}
            {!security.length && <div className="text-sm">No one online right now.</div>}
          </div>
        )}

        {section === "Commands" && (
          <div>
            <div className="flex flex-wrap gap-2">
              <input className={`${input} flex-1`} style={{ minWidth: 208 }} placeholder="Global message" value={cmdText}
                onChange={(e) => setCmdText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void act("/api/admin/commands", { message: cmdText, seconds: cmdSecs }, "Command sent"); }} />
              <input type="number" className={`${input} w-24`} value={cmdSecs} min={1} max={3600}
                onChange={(e) => setCmdSecs(Number(e.target.value))} />
              <span className="self-center text-xs">seconds</span>
              <button className={btn} onClick={() => void act("/api/admin/commands", { message: cmdText, seconds: cmdSecs }, "Command sent")}>Send</button>
            </div>
            {commands.map((c) => (
              <div key={c.id} className={`${card} mt-3`}>
                <b>{c.username}:</b> {c.message}
                <div className="text-xs text-(--text-muted)">Ends {new Date(c.expiresAt).toLocaleTimeString()}</div>
                {me.role === "Owner" && (
                  <div className="mt-2 flex gap-2">
                    <button className={btn} onClick={() => void act("/api/admin/commands/update", { id: c.id, action: "stop" }, "Stopped")}>Stop</button>
                    <button className={btn} onClick={() => void act("/api/admin/commands/update", { id: c.id, action: "extend", seconds: cmdSecs }, "Extended")}>Extend</button>
                    <button className={btn} onClick={() => void act("/api/admin/commands/update", { id: c.id, action: "edit", message: cmdText }, "Edited")}>Edit to typed message</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
