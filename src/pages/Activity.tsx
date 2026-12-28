import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Copy, ExternalLink, Pause, Play, RefreshCw, Search, ShieldAlert, X } from "lucide-react";
import ActivityFeed from "../components/activity/ActivityFeed";
import ActivityVisits from "../components/activity/ActivityVisits";
import OnlineRail from "../components/activity/OnlineRail";
import AltAccounts from "../components/AltAccounts";
import { SeenLine, type Seen } from "../components/UserActivityLog";
import { mediaUrl } from "../lib/assetUrl";
import { copyText } from "../lib/clipboard";
import { describeBanUntil, relTime } from "../lib/duration";
import { SCHEME } from "../lib/internalPages";
import { ME_REFRESHED, getModAccess } from "../lib/me";
import { getSessionToken } from "../lib/session";
import { CATEGORIES, FILTER_CATS, isoDay, openInShell, type ActivityCat } from "../lib/staffActivity";

// flame://activity: managers and up trace what someone has been doing, or
// watch everyone live. Every filter lives in the URL, so a view can be
// linked (flame://activity?u=kai&cat=sites) and survives a reload.

const SECONDARY =
  "flex h-8 items-center gap-1.5 rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:pointer-events-none disabled:opacity-50";
const ICON_BUTTON =
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)";
const FIELD =
  "h-8 min-w-0 rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-xs text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)";
const chip = (on: boolean) =>
  `flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors ${
    on ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
  }`;

const RETENTION_DAYS = 30;
const SEARCH_DEBOUNCE_MS = 250;

export default function Activity() {
  const token = useMemo(() => getSessionToken(), []);
  const authHeaders = useMemo(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );
  const [allowed, setAllowed] = useState<boolean | null>(token ? null : false);

  useEffect(() => {
    if (!token) return;
    let stale = false;
    const load = () => {
      getModAccess()
        .catch(() => null)
        .then((access) => {
          if (!stale) { void access; setAllowed(false); }
        });
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
  }, [token]);

  if (allowed === null) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-(--border-2) border-t-(--accent)" />
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="flex h-full w-full items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-xl border border-(--border-4) bg-(--bg-2) p-3 text-center">
          <ShieldAlert size={16} className="mx-auto mb-2 text-(--text-muted)" />
          <p className="text-sm font-semibold text-(--bright-text)">Staff only</p>
          <p className="mt-1 text-xs text-(--text-muted)">The activity console is for managers, admins and owners.</p>
        </div>
      </div>
    );
  }

  return <Console authHeaders={authHeaders} />;
}

function Console({ authHeaders }: { authHeaders: Record<string, string> }) {
  const [params, setParams] = useSearchParams();
  const user = (params.get("u") ?? "").trim();
  const view = params.get("view") === "timeline" ? "timeline" : "visits";
  const rawCat = params.get("cat") ?? "";
  const cat = FILTER_CATS.includes(rawCat as ActivityCat) ? rawCat : "";
  const q = params.get("q") ?? "";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get("day") ?? "") ? params.get("day")! : "";

  const [qInput, setQInput] = useState(q);
  const [paused, setPaused] = useState(false);
  const [refresh, setRefresh] = useState(0);
  // Below the two-column width only one pane fits; picking someone shows their activity.
  const [pane, setPane] = useState<"online" | "activity">("activity");

  const setParam = useCallback(
    (changes: Record<string, string>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  useEffect(() => {
    if (qInput.trim() === q) return;
    const timer = setTimeout(() => setParam({ q: qInput.trim() }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [qInput, q, setParam]);

  const selectUser = useCallback(
    (username: string) => {
      setParam({ u: username, day: "" });
      setPane("activity");
    },
    [setParam],
  );

  // The end of the chosen day in the viewer's own calendar.
  const until = useMemo(() => {
    if (!day) return "";
    const [y, m, d] = day.split("-").map(Number);
    return new Date(y, m - 1, d + 1).toISOString();
  }, [day]);
  const query = useMemo(() => ({ user, cat, q, until }), [user, cat, q, until]);

  const oldest = new Date();
  oldest.setDate(oldest.getDate() - RETENTION_DAYS);
  const live = !day && (!user || view === "timeline");

  return (
    <div className="@container flex h-full w-full flex-col overflow-hidden bg-(--bg-1)">
      <div className="flex flex-wrap items-center gap-2 border-b border-(--border-4) px-3 py-2">
        <div className="flex shrink-0 gap-1 @3xl:hidden">
          <button type="button" onClick={() => setPane("online")} className={chip(pane === "online")}>
            Online
          </button>
          <button type="button" onClick={() => setPane("activity")} className={chip(pane === "activity")}>
            Activity
          </button>
        </div>
        {user ? (
          <span className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-(--bg-3) pl-2.5 text-xs font-semibold text-(--bright-text)">
            @{user}
            <button
              type="button"
              onClick={() => setParam({ u: "", view: "", day: "" })}
              aria-label="Back to everyone"
              title="Back to everyone"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:text-(--bright-text)"
            >
              <X size={14} />
            </button>
          </span>
        ) : (
          <span className="flex h-8 shrink-0 items-center gap-1.5 px-1 text-xs font-semibold text-(--bright-text)">
            <span className={`h-2 w-2 rounded-full ${paused || day ? "bg-(--text-muted)" : "animate-pulse bg-emerald-500"}`} />
            Everyone
          </span>
        )}
        {user && (
          <div className="flex shrink-0 rounded-lg bg-(--bg-2) p-0.5">
            {(["visits", "timeline"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setParam({ view: v === "visits" ? "" : v })}
                className={`h-7 rounded-md px-2.5 text-xs transition-colors ${
                  view === v ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text-muted) hover:text-(--text)"
                }`}
              >
                {v === "visits" ? "Visits" : "Timeline"}
              </button>
            ))}
          </div>
        )}
        <div className="flex min-w-0 flex-1 basis-full gap-1 overflow-x-auto @5xl:basis-auto">
          <button type="button" onClick={() => setParam({ cat: "" })} className={chip(!cat)}>
            All
          </button>
          {FILTER_CATS.map((c) => {
            const Icon = CATEGORIES[c].icon;
            return (
              <button key={c} type="button" onClick={() => setParam({ cat: cat === c ? "" : c })} className={chip(cat === c)}>
                <Icon size={14} /> {CATEGORIES[c].label}
              </button>
            );
          })}
        </div>
        <label className="relative flex min-w-0 flex-1 basis-48 items-center">
          <Search size={14} className="pointer-events-none absolute left-2 text-(--text-muted)" />
          <input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            maxLength={100}
            placeholder="Search sites, songs, channels, @users…"
            aria-label="Search activity"
            className={`${FIELD} w-full pl-7`}
          />
        </label>
        <input
          type="date"
          value={day}
          min={isoDay(oldest)}
          max={isoDay(new Date())}
          onChange={(e) => setParam({ day: e.target.value })}
          aria-label="Jump to a day"
          title="Jump to a day"
          className={`${FIELD} w-36 shrink-0`}
        />
        {day && (
          <button type="button" onClick={() => setParam({ day: "" })} className={chip(false)}>
            Back to now
          </button>
        )}
        {live && (
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? "Resume live updates" : "Pause live updates"}
            title={paused ? "Resume live updates" : "Pause live updates"}
            className={ICON_BUTTON}
          >
            {paused ? <Play size={16} /> : <Pause size={16} />}
          </button>
        )}
        <button
          type="button"
          onClick={() => setRefresh((r) => r + 1)}
          aria-label="Refresh"
          title="Refresh"
          className={ICON_BUTTON}
        >
          <RefreshCw size={16} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside
          className={`${pane === "online" ? "flex" : "hidden"} min-h-0 w-full flex-col border-r border-(--border-4) @3xl:flex @3xl:w-64 @3xl:shrink-0`}
        >
          <OnlineRail authHeaders={authHeaders} selected={user} onSelect={selectUser} />
        </aside>
        <main
          className={`${pane === "activity" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col @3xl:flex @5xl:flex-row-reverse`}
        >
          {user && <Dossier key={user} authHeaders={authHeaders} username={user} onSelectUser={selectUser} />}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {user && view === "visits" ? (
              <ActivityVisits
                key={`${user}|${refresh}`}
                authHeaders={authHeaders}
                query={query}
                onJumpDay={(d) => setParam({ day: d })}
              />
            ) : (
              <ActivityFeed
                key={`${user}|${cat}|${q}|${until}|${refresh}`}
                authHeaders={authHeaders}
                query={query}
                paused={paused}
                onSelectUser={selectUser}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

interface Profile {
  id: string;
  username: string;
  display: string;
  pfp: string;
  createdAt: string;
  messageCount: number;
}

interface ModStatus {
  muted: boolean;
  mutedUntil: string | null;
  banned: boolean;
  bannedUntil: string | null;
  banReason: string | null;
  mediaRevoked: boolean;
  deletionDueAt: string | null;
  seen?: Seen;
}

/** Who they are and where they stand, beside the trace. */
function Dossier({
  authHeaders,
  username,
  onSelectUser,
}: {
  authHeaders: Record<string, string>;
  username: string;
  onSelectUser: (username: string) => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [status, setStatus] = useState<ModStatus | null>(null);
  const [coins, setCoins] = useState<{ coins: number; earnedToday: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stale = false;
    const get = (url: string) =>
      fetch(url, { headers: authHeaders }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't load this account");
        return data;
      });
    get(`/api/users/profile/${encodeURIComponent(username)}`)
      .then((p: Profile) => {
        if (stale) return;
        setProfile(p);
        void get(`/api/mod/status/${p.id}`).then((s) => !stale && setStatus(s)).catch(() => {});
        void get(`/api/mod/coins/${p.id}`).then((c) => !stale && setCoins(c)).catch(() => {});
      })
      .catch((e) => {
        if (!stale) setError(e instanceof Error ? e.message : "Couldn't load this account");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders, username]);

  const copyLink = async () => {
    if (await copyText(`${SCHEME}activity?u=${encodeURIComponent(username)}`)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <aside className="max-h-72 shrink-0 space-y-3 overflow-y-auto border-b border-(--border-4) p-3 @5xl:max-h-none @5xl:w-72 @5xl:border-b-0 @5xl:border-l">
      {error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>
      ) : (
        <div className="flex items-center gap-3">
          {profile ? (
            <img src={mediaUrl(profile.pfp)} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
          ) : (
            <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-(--bg-3)" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-(--bright-text)">{profile?.display || username}</p>
            <p className="truncate text-[11px] text-(--text-muted)">
              @{username}
              {profile && ` · joined ${relTime(profile.createdAt)} ago · ${profile.messageCount.toLocaleString()} messages`}
            </p>
          </div>
        </div>
      )}
      {status?.seen && <SeenLine seen={status.seen} />}
      {status && (status.banned || status.muted || status.deletionDueAt || status.mediaRevoked) && (
        <div className="space-y-0.5 text-[11px]">
          {status.banned && (
            <p className="text-rose-400">
              {describeBanUntil(status.bannedUntil)}
              {status.banReason ? ` · ${status.banReason}` : ""}
            </p>
          )}
          {status.muted && status.mutedUntil && (
            <p className="text-amber-400">Timed out until {new Date(status.mutedUntil).toLocaleString()}</p>
          )}
          {status.deletionDueAt && <p className="text-amber-400">Deleting their account</p>}
          {status.mediaRevoked && <p className="text-(--text-muted)">Images and GIFs revoked</p>}
        </div>
      )}
      {coins && (
        <p className="text-[11px] text-(--text-muted)">
          <span className="font-semibold text-(--bright-text)">{coins.coins.toLocaleString()}</span> coins
          {coins.earnedToday ? ` · +${coins.earnedToday.toLocaleString()} today` : ""}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => openInShell(`mod?u=${encodeURIComponent(username)}`)} className={SECONDARY}>
          <ExternalLink size={14} /> Open in mod panel
        </button>
        <button type="button" onClick={() => void copyLink()} className={SECONDARY}>
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      {profile && (
        <AltAccounts
          userId={profile.id}
          authHeaders={authHeaders}
          onOpenUser={onSelectUser}
          buttonClassName={SECONDARY}
        />
      )}
    </aside>
  );
}
