import { useEffect, useState } from "react";
import {
  BarChart3, CalendarDays, Crown, Flame, Gamepad2, Globe, Lock, Megaphone,
  MessageSquare, Music, ShieldCheck, Sparkles, Trophy,
  Users, UsersRound, type LucideIcon,
} from "lucide-react";
import { adminFetch, fmtDuration, getAdminMe, type AdminMe } from "../lib/admin";
import { ACHIEVEMENTS, badgeUrl } from "../lib/achievements";
import { getServerRoute, saveServerRoute, type ServerRoute } from "../lib/serverRouting";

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
const statIcons: LucideIcon[] = [BarChart3, MessageSquare, Sparkles, Music, Globe, Gamepad2, UsersRound, Trophy];
const sectionIcons: Record<string, LucideIcon> = {
  Basic: BarChart3, People: Users, Roles: Crown, Profiles: Users, Achievements: Trophy, Commands: Megaphone,
};
const card = "rounded-2xl border border-(--border-4) bg-(--bg-1) p-4";
const input = "rounded-lg border border-(--border-4) bg-(--bg-2) px-3 py-2 text-sm text-(--text)";
const btn = "rounded-lg bg-(--accent) px-3 py-1.5 text-sm font-semibold text-black disabled:opacity-50";
const panelStyle = {
  background: "linear-gradient(160deg, var(--bg-2), var(--bg-1) 55%)",
  boxShadow: "0 12px 32px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.06)",
} as const;
const glowBtn = { boxShadow: "0 4px 18px var(--accent-glow)" } as const;

export default function AdminPanelPage() {
  const [me, setMe] = useState<AdminMe | null>(null);
  const [section, setSection] = useState("Basic");
  const [basic, setBasic] = useState<any>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [commands, setCommands] = useState<any[]>([]); const [range, setRange] = useState<[string,string]>(() => { try { const r=JSON.parse(localStorage.getItem("flame_online_range")||"[233,233]"); return [String(r[0]),String(r[1])]; } catch { return ["233","233"]; } });
  const [selected, setSelected] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [cmdText, setCmdText] = useState("");
  const [cmdSecs, setCmdSecs] = useState(3);
  const [roleTab, setRoleTab] = useState("Co-Owner");
  const [cfg, setCfg] = useState<any>(null);
  const [banMins, setBanMins] = useState(60);
  const [achUsers, setAchUsers] = useState<any[]>([]);
  const [achSearch, setAchSearch] = useState("");
  const [giveUsers, setGiveUsers] = useState<string[]>([]);
  const [giveIds, setGiveIds] = useState<string[]>([]);
  const [giving, setGiving] = useState(false);
  const [reason, setReason] = useState("");
  const [serverRoute, setServerRoute] = useState<ServerRoute>("migrate");
  const [serverSaving, setServerSaving] = useState(false);

  useEffect(() => { void getAdminMe().then(setMe); }, []);
  useEffect(() => {
    if (!me?.can.panel) return;
    if (me.role === "User" && section !== "Achievements") { setSection("Achievements"); return; }
    const load = async () => {
      try {
        if (section === "Basic") setBasic(await adminFetch("/api/admin/basic"));
        if (section === "People" && me.role === "Owner") setServerRoute(await getServerRoute());
        if (section === "Profiles") setProfiles(((await adminFetch<any>("/api/admin/profiles")).profiles as any[]).filter((p) => !/^guest\d*$/i.test(p.username) && !/^musecheck/i.test(p.username)));
        if (section === "Commands") setCommands((await adminFetch<any>("/api/admin/commands")).commands);
        if (section === "Roles") setCfg((await adminFetch<any>("/api/admin/roles")).config);
        if (section === "Achievements") setAchUsers(((await adminFetch<any>("/api/admin/give-achievements")).users as any[])
          .filter((u) => !/^guest\d*$/i.test(u.username) && !/^musecheck/i.test(u.username)));
      } catch (e) { setError(String((e as Error).message)); }
    };
    void load();
    const t = section === "Commands" ? setInterval(load, 5000) : null;
    return () => { if (t) clearInterval(t); };
  }, [me, section]);

  if (!me) return <div className="p-6 text-(--text)">Loading…</div>;
  if (!me.can.panel) return <div className="p-6 text-(--text)">Admins only.</div>;
  // A regular User granted giveAchievements sees only that section.
  const sections = me.role === "User" ? ["Achievements"]
    : ["Basic", ...(me.role === "Owner" ? ["People"] : []), "Roles", "Profiles",
      ...(me.can.giveAchievements ? ["Achievements"] : []),
      ...(me.can.commands ? ["Commands"] : [])];
  const shownSection = sections.includes(section) ? section : sections[0];
  const act = async (path: string, body: any, ok: string, method = "POST") => {
    try { await adminFetch(path, { method, body: JSON.stringify(body) }); setMsg(ok); setError(""); }
    catch (e) { setError(String((e as Error).message)); }
  };
  const SectionIcon = sectionIcons[shownSection] ?? ShieldCheck;

  return (
    <div className="flex h-full text-(--text)" style={{
      background: "radial-gradient(900px 500px at 85% -10%, var(--accent-glow), transparent 60%), radial-gradient(700px 500px at -10% 110%, var(--accent-2), transparent 55%), var(--bg)",
    }}>
      <aside className="w-52 shrink-0 border-r border-(--border-4) p-4" style={{
        background: "linear-gradient(180deg, var(--bg-2), var(--bg-1) 60%, var(--bg))",
        boxShadow: "8px 0 32px rgba(0,0,0,.35)",
      }}>
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl text-black" style={{
            background: "linear-gradient(135deg, #ff6a00, var(--accent))", boxShadow: "0 4px 18px var(--accent-glow)",
          }}><Flame size={18} /></span>
          <h1 className="text-lg font-bold text-(--bright-text)">Admin Panel</h1>
          <span title={me.role} className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-black"
            style={{ background: me.color, boxShadow: `0 0 14px ${me.color}, 0 0 4px ${me.color}` }}>{me.role[0]}</span>
        </div>
        <div className="mb-4 mt-1 text-xs font-semibold" style={{ color: me.color }}>{me.role}</div>
        {sections.map((s) => {
          const locked = s === "Roles" && !me.can.roles;
          const Icon = sectionIcons[s] ?? ShieldCheck;
          const active = shownSection === s;
          return (
            <button key={s} disabled={locked} onClick={() => setSection(s)}
              className="mb-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors disabled:opacity-50"
              style={active ? {
                background: "linear-gradient(90deg, var(--accent), var(--accent-2))", color: "#fff",
                fontWeight: 600, boxShadow: "0 4px 16px var(--accent-glow)",
              } : undefined}>
              <Icon size={16} />{s}{locked && <Lock size={12} className="ml-auto" />}
            </button>
          );
        })}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto p-5">
        <div className="mb-4 flex items-center gap-2">
          <SectionIcon size={20} style={{ color: "var(--accent)" }} />
          <h2 className="text-xl font-bold text-(--bright-text)">{shownSection}</h2>
        </div>
        {msg && <div className="mb-3 rounded-xl border px-3 py-2 text-sm text-emerald-400" style={{ background: "rgba(16,185,129,.08)", borderColor: "#10b981" }}>{msg}</div>}
        {error && <div className="mb-3 rounded-xl border px-3 py-2 text-sm text-rose-400" style={{ background: "rgba(244,63,94,.08)", borderColor: "#f43f5e" }}>{error}</div>}

        {shownSection === "People" && me.role === "Owner" && (
          <>
            <div className={`${card} mb-4`} style={panelStyle}>
              <div className="mb-2 font-bold text-(--bright-text)">Homepage online count</div>
              <div className="flex items-center gap-2">
                <input type="number" value={range[0]} onChange={e=>setRange([e.target.value,range[1]])} style={{width:90,padding:8,borderRadius:8}} />
                <span>-</span>
                <input type="number" value={range[1]} onChange={e=>setRange([range[0],e.target.value])} style={{width:90,padding:8,borderRadius:8}} />
                <button onClick={()=>{const a=Math.min(+range[0]||0,+range[1]||0),b=Math.max(+range[0]||0,+range[1]||0);localStorage.setItem("flame_online_range",JSON.stringify([a,b])); void act("/api/online-range",{min:a,max:b},`Online count adds a random number from ${a} - ${b} for everyone`);setMsg(`Online count adds a random number from ${a} - ${b}`);}} className="rounded-xl px-4 py-2 font-bold text-white" style={{background:"var(--accent)"}}>Save</button>
              </div>
              <div className="mt-2 text-sm text-(--text-muted)">Randomly picks a number in this range and adds it to the real online count on Home.</div>
            </div>
            <div className={`${card} mb-4`} style={panelStyle}>
              <div className="mb-2 font-bold text-(--bright-text)">Server</div>
              <label className="mb-3 block text-sm">
                Default routing service
                <select className={`${input} mt-1 block w-full max-w-sm`} value={serverRoute} onChange={e=>setServerRoute(e.target.value as ServerRoute)}>
                  <option value="migrate">Migrate</option>
                  <option value="routex">Routex</option>
                </select>
              </label>
              <div className="mb-3 text-sm text-(--text-muted)">
                Applies to new page loads for everyone using Flame. The address bar continues to show the original website URL.
              </div>
              <button className={`${btn} px-5 py-2`} style={glowBtn} disabled={serverSaving} onClick={async()=>{
                setServerSaving(true);
                try { await saveServerRoute(serverRoute); setMsg(`Server routing saved for everyone: ${serverRoute === "migrate" ? "Migrate" : "Routex"}`); setError(""); }
                catch(e) { setError(String((e as Error).message)); }
                finally { setServerSaving(false); }
              }}>{serverSaving ? "Saving…" : "Save"}</button>
            </div>
          </>
        )}
        {shownSection === "Basic" && basic && (
          <div>
            <div className={`${card} mb-4 flex flex-wrap items-center gap-4`} style={panelStyle}>
              <span className="flex h-14 w-14 items-center justify-center rounded-full text-lg font-bold text-black"
                style={{ background: basic.color, boxShadow: `0 0 24px ${basic.color}` }}>{basic.username[0]?.toUpperCase()}</span>
              <div>
                <div className="text-lg font-bold text-(--bright-text)">{basic.username}</div>
                <div className="flex items-center gap-2 text-sm">
                  <span className="rounded-full px-2 py-0.5 text-[11px] font-bold text-black" style={{ background: basic.color }}>{basic.role}</span>
                  <span className="flex items-center gap-1 text-(--text-muted)"><CalendarDays size={14} />
                    Joined {basic.dateJoined ? new Date(basic.dateJoined).toLocaleDateString() : "Unknown"}</span>
                </div>
              </div>
            </div>
            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
              {statRows(basic.stats).map(([k, v], i) => {
                const Icon = statIcons[i];
                return (
                  <div key={k} className={card} style={panelStyle}>
                    <div className="flex items-center gap-2 text-xs font-semibold text-(--text-muted)">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg text-black"
                        style={{ background: "linear-gradient(135deg, #ff6a00, var(--accent))" }}><Icon size={14} /></span>{k}
                    </div>
                    <div className="mt-2 text-2xl font-bold text-(--bright-text)">{v}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {shownSection === "Roles" && cfg && (
          <div className={`${card} max-w-2xl`} style={panelStyle}>
            <div className="mb-4 flex gap-1 rounded-xl border border-(--border-4) bg-(--bg-2) p-1">
              {["Co-Owner", "Admins", "Users"].map((t) => (
                <button key={t} onClick={() => setRoleTab(t)}
                  className="flex-1 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors"
                  style={roleTab === t ? {
                    background: "linear-gradient(90deg, var(--accent), var(--accent-2))", color: "#fff",
                    boxShadow: "0 4px 14px var(--accent-glow)",
                  } : { color: "var(--text-muted)" }}>{t}</button>))}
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
              <span className="rounded-full px-2 py-0.5 text-[11px] font-bold text-black"
                style={{ background: cfg.colors[roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner"] }}>
                {roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner"}</span>
            </div>
            <div className="mb-3 text-sm text-(--text-muted)">
              Owner has all permissions. Switches below are off by default for everyone else.
            </div>
            {me.permissions.map((perm) => {
              const r = roleTab === "Admins" ? "Admin" : roleTab === "Users" ? "User" : "Co-Owner";
              const on = !!cfg.permissions[r]?.[perm];
              const toggle = (checked: boolean) => setCfg({ ...cfg, permissions: { ...cfg.permissions,
                [r]: { ...cfg.permissions[r], [perm]: checked } } });
              return (
                <div key={perm} className="flex items-center justify-between border-b border-(--border-4) py-2.5 text-sm">
                  <span className="flex items-center gap-2"><ShieldCheck size={14} style={{ color: on ? "var(--accent)" : "var(--text-muted)" }} />{perm}</span>
                  <button role="switch" aria-checked={on} aria-label={perm} onClick={() => toggle(!on)}
                    className="relative h-6 w-11 shrink-0 rounded-full transition-colors"
                    style={{ background: on ? "linear-gradient(90deg, #ff6a00, var(--accent))" : "var(--bg-4)",
                      boxShadow: on ? "0 2px 10px var(--accent-glow)" : undefined }}>
                    <span className="absolute top-0.5 h-5 w-5 rounded-full bg-white" style={{
                      left: on ? 22 : 2, transition: "left .15s ease", boxShadow: "0 1px 4px rgba(0,0,0,.5)" }} />
                  </button>
                </div>
              );
            })}
            <button className={`${btn} mt-4 px-5 py-2`} style={glowBtn} onClick={async () => {
              try { const r = await adminFetch<any>("/api/admin/roles", { method: "PUT", body: JSON.stringify(cfg) });
                setCfg(r.config); setMsg("Roles saved"); } catch (e) { setError(String((e as Error).message)); }
            }}>Save</button>
          </div>
        )}

        {shownSection === "Profiles" && (
          <div className="flex gap-4">
            <div className="min-w-0 flex-1">
              <div className="mb-2 text-xs font-semibold text-(--text-muted)">Showing currently active accounts · {profiles.length} accounts</div>
              {profiles.map((p) => (
                <button key={p.username} onClick={() => setSelected(p)}
                  className="mb-1.5 flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors"
                  style={{
                    ...panelStyle,
                    borderColor: selected?.username === p.username ? "var(--accent)" : "var(--border-4)",
                    boxShadow: selected?.username === p.username ? "0 0 0 1px var(--accent), 0 6px 20px var(--accent-glow)" : panelStyle.boxShadow,
                  }}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-black"
                    style={{ background: p.color }}>{p.username[0]?.toUpperCase()}</span>
                  <span className="font-semibold text-(--bright-text)">{p.username}</span>
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-black" style={{ background: p.color }}>{p.role}</span>
                  {p.banned && <span className="rounded-full border px-2 py-0.5 text-[10px] font-bold text-rose-400" style={{ borderColor: "#f43f5e" }}>Banned</span>}
                  <span className="ml-auto flex items-center gap-1.5 text-xs text-(--text-muted)">
                    <span className={`h-2 w-2 rounded-full ${p.online ? "bg-emerald-500" : "bg-(--bg-4)"}`}
                      style={p.online ? { boxShadow: "0 0 8px #10b981" } : undefined} />
                    {p.online ? "Online" : "Offline"}
                  </span>
                </button>
              ))}
            </div>
            {selected && (
              <div className={`${card} w-80 max-w-full shrink-0 self-start`} style={panelStyle}>
                <div className="flex items-center gap-3">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full text-base font-bold text-black"
                    style={{ background: selected.color, boxShadow: `0 0 18px ${selected.color}` }}>{selected.username[0]?.toUpperCase()}</span>
                  <div>
                    <div className="font-bold text-(--bright-text)">{selected.username}</div>
                    <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-black" style={{ background: selected.color }}>{selected.role}</span>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-1 text-sm text-(--text-muted)"><CalendarDays size={14} />
                  Joined {selected.dateJoined ? new Date(selected.dateJoined).toLocaleDateString() : "Unknown"}</div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {statRows(selected.stats).map(([k, v]) => (
                    <div key={k} className="rounded-xl border border-(--border-4) bg-(--bg-2) px-2.5 py-2">
                      <div className="text-[10px] font-semibold text-(--text-muted)">{k}</div>
                      <div className="text-base font-bold text-(--bright-text)">{v}</div>
                    </div>
                  ))}
                </div>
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


        {shownSection === "Achievements" && (
          <div className="max-w-3xl">
            <div className={`${card} mb-4`} style={panelStyle}>
              <div className="mb-2 text-sm font-semibold text-(--bright-text)">1. Choose people
                <span className="ml-2 text-xs font-normal text-(--text-muted)">{giveUsers.length} selected — you can include yourself</span></div>
              <input className={`${input} w-full`} placeholder="Search usernames…" value={achSearch}
                onChange={(e) => setAchSearch(e.target.value)} />
              <div className="mt-2 flex flex-wrap gap-1.5" style={{ maxHeight: 180, overflowY: "auto" }}>
                {achUsers.filter((u) => u.username.toLowerCase().includes(achSearch.trim().toLowerCase())).map((u) => {
                  const on = giveUsers.includes(u.username);
                  return (
                    <button key={u.username} onClick={() => setGiveUsers(on
                      ? giveUsers.filter((x) => x !== u.username) : [...giveUsers, u.username])}
                      className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold"
                      style={on ? { background: "linear-gradient(90deg, var(--accent), var(--accent-2))", color: "#fff",
                        borderColor: "transparent", boxShadow: "0 2px 10px var(--accent-glow)" }
                        : { borderColor: "var(--border-4)", color: "var(--text)" }}>
                      <span className="h-2 w-2 rounded-full" style={{ background: u.color }} />
                      {u.username}{u.username === me.username ? " (you)" : ""}
                    </button>
                  );
                })}
                {!achUsers.length && <span className="text-xs text-(--text-muted)">Loading accounts…</span>}
              </div>
            </div>
            <div className={`${card} mb-4`} style={panelStyle}>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-(--bright-text)">2. Choose achievements</span>
                <span className="text-xs text-(--text-muted)">{giveIds.length}/50 selected</span>
                <span className="ml-auto flex gap-2">
                  <button className={btn} onClick={() => setGiveIds(ACHIEVEMENTS.map((a) => a.id))}>Select All</button>
                  <button className={btn} onClick={() => setGiveIds([])}>Clear</button>
                </span>
              </div>
              <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", maxHeight: 360, overflowY: "auto" }}>
                {ACHIEVEMENTS.map((a) => {
                  const on = giveIds.includes(a.id);
                  return (
                    <button key={a.id} onClick={() => setGiveIds(on
                      ? giveIds.filter((x) => x !== a.id) : [...giveIds, a.id])}
                      className="flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-xs"
                      style={on ? { borderColor: "var(--accent)", background: "var(--bg-3)",
                        boxShadow: "0 0 0 1px var(--accent), 0 4px 14px var(--accent-glow)" }
                        : { borderColor: "var(--border-4)" }}>
                      <img src={badgeUrl(a.id)} alt="" className="h-7 w-7 shrink-0 rounded-full" />
                      <span><span className="block font-semibold text-(--bright-text)">{a.title}</span>
                        <span className="text-(--text-muted)">{a.description}</span></span>
                    </button>
                  );
                })}
              </div>
            </div>
            <button className={`${btn} flex items-center gap-1.5 px-5 py-2.5`} style={glowBtn}
              disabled={giving || !giveUsers.length || !giveIds.length}
              onClick={async () => {
                setGiving(true);
                try {
                  const r = await adminFetch<any>("/api/admin/give-achievements", {
                    method: "POST",
                    body: JSON.stringify({ usernames: giveUsers, achievementIds: giveIds }),
                  });
                  const added = (r.given as any[]).reduce((n, g) => n + g.added.length, 0);
                  setMsg(`Gave ${giveIds.length} achievement${giveIds.length === 1 ? "" : "s"} to ${giveUsers.join(", ")}`
                    + (added ? " — they get the popup live" : " — they already had them"));
                  setError(""); setGiveIds([]);
                } catch (e) { setError(String((e as Error).message)); }
                finally { setGiving(false); }
              }}>
              <Trophy size={14} />{giving ? "Giving…" : `Give ${giveIds.length || ""} achievement${giveIds.length === 1 ? "" : "s"}`}
            </button>
          </div>
        )}

        {shownSection === "Commands" && (
          <div className="max-w-2xl">
            <div className={`${card} mb-4`} style={panelStyle}>
              <div className="mb-2 text-xs font-semibold text-(--text-muted)">Preview — this is what everyone online sees</div>
              <div className="rounded-lg bg-black px-4 py-2 text-center text-sm text-white" style={{ boxShadow: "0 4px 18px rgba(0,0,0,.6)" }}>
                <b>{me.username ?? "Flameboy"}:</b> {cmdText || "Your global message"}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <input className={`${input} flex-1`} style={{ minWidth: 208 }} placeholder="Global message" value={cmdText}
                  onChange={(e) => setCmdText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") void act("/api/admin/commands", { message: cmdText, seconds: cmdSecs }, "Command sent"); }} />
                <input type="number" className={`${input} w-24`} value={cmdSecs} min={1} max={3600}
                  onChange={(e) => setCmdSecs(Number(e.target.value))} />
                <span className="self-center text-xs">seconds</span>
                <button className={`${btn} flex items-center gap-1.5 px-4`} style={glowBtn}
                  onClick={() => void act("/api/admin/commands", { message: cmdText, seconds: cmdSecs }, "Command sent")}>
                  <Megaphone size={14} />Send</button>
              </div>
            </div>
            {commands.map((c) => (
              <div key={c.id} className={`${card} mb-3`} style={panelStyle}>
                <div className="rounded-lg bg-black px-4 py-2 text-center text-sm text-white">
                  <b>{c.username}:</b> {c.message}
                </div>
                <div className="mt-2 text-xs text-(--text-muted)">Ends {new Date(c.expiresAt).toLocaleTimeString()}</div>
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
