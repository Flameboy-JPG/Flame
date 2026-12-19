import { AnimatePresence } from "motion/react";
import ImageCropper, { type ImageCrop } from "../components/ImageCropper";
import ElasticSlider from "../components/ElasticSlider";
import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import {
  Gamepad2,
  Bookmark,
  Clock,
  ArrowUpRight,
  Sparkles,
  ExternalLink,
  MessagesSquare,
  Crown,
  Coins,
  ShoppingBag,
  Trophy,
  Eye,
  CloudUpload,
  CloudDownload,
} from "lucide-react";
import type { BadgeEntry } from "../components/Badges";
import ActivityBadge from "../components/ActivityBadge";
import AccountStandingRow from "../components/AccountStanding";
import TrustProgressRow from "../components/TrustProgress";
import InlineEditRow from "../components/InlineEditRow";
import ProfileCardFace from "../components/ProfileCardFace";
import PlayStats from "../components/play/PlayStats";
import Wearing from "../components/Wearing";
import { hasPlusPerks } from "../lib/permissions";
import { confirmDialog } from "../lib/dialog";
import {
  loadEquipped,
  usernameStyleCss,
  type UsernameStylePayload,
} from "../lib/equipped";
import { parseCardGradient } from "../lib/cardSurface";
import { createCardDraftStore, withCardDraft, type CardDraftStore } from "../lib/cardDraft";
import { loadFont } from "../components/NameTag";
import {
  getBillingStatus,
  openBillingPortal,
  type BillingStatus,
} from "../lib/billing";
import { lastCloudSaveAt, pullCloudSave, pushCloudSave } from "../lib/cloudSave";
import { getMe, refreshMe } from "../lib/me";
import EmailVerifyRow from "../components/EmailVerifyRow";
import { authHeaders, clearSessionToken, getSessionToken } from "../lib/session";
import { syncPushSubscription, unsubscribePush } from "../lib/notifications";
import { readJson } from "../lib/storage";
import { isRemovedLaunch } from "../lib/favorites";
import { navigateShell } from "../lib/shellNavigate";
import { launchQuery } from "../lib/assetUrl";
import type { RecentGame } from "./Games";
import { NAME } from "../lib/brand";

const RECENT_ROW_LIMIT = 7;

function gameHref(game: RecentGame): string {
  const { launch, name, img } = game;
  if (launch.startsWith("idb:")) {
    return `/emu?idb=${encodeURIComponent(launch.slice(4))}&system=${encodeURIComponent(game.system ?? "")}&name=${encodeURIComponent(name)}`;
  }
  if (launch.startsWith("emu:")) {
    return `/emu?id=${encodeURIComponent(launch.slice(4))}`;
  }
  if (launch.startsWith("arcade:")) {
    const parts = launch.split(":");
    const arcadeId = parts[1] ?? "";
    const arcadeSys = parts[2] ?? "nes";
    return `/emu?arcade=1&id=${encodeURIComponent(arcadeId)}&system=${arcadeSys}&name=${encodeURIComponent(name)}`;
  }
  return `/l?g=${encodeURIComponent(launch)}&name=${encodeURIComponent(name)}&img=${encodeURIComponent(img)}`;
}

const PRESET_BANNER_COLORS = [
  "#ff4d6d",
  "#ffb86c",
  "#f1fa8c",
  "#8be9fd",
  "#50fa7b",
  "#bd93f9",
  "#ff79c6",
  "#6272a4",
];

const STORAGE_KEYS = {
  gameFavs: "cherri_favorites",
  gameRecent: "cherri_recent",
  bookmarks: "cherri_bookmarks",
  shortcuts: "cherri_shortcuts",
};

interface BookmarkRow {
  url: string;
  name: string;
}

/** Mirrors MAX_BIO_LENGTH in server/config/constants.ts, which is the one that
 * actually enforces it — server/ isn't importable from the client bundle, so
 * the value is duplicated the same way permissions.ts is. Update both. */
const MAX_BIO_LENGTH = 350;
/** Mirrors MAX_PRONOUNS_LENGTH in server/config/constants.ts. */
const MAX_PRONOUNS_LENGTH = 24;
/** Mirrors MAX_DISPLAY_NAME_LENGTH in server/config/constants.ts, which is the
 * one that actually enforces it. */
const MAX_DISPLAY_NAME_LENGTH = 32;

interface UserProfile {
  id: string;
  username: string;
  display: string;
  pfp: string;
  banner?: string;
  bio?: string;
  pronouns?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  badges: BadgeEntry[];
  accountNumber?: number | null;
  profileViews?: number;
  plusUntil?: string | null;
  cardGradient?: string | null;
  usernameStyle?: string | null;
  createdAt?: string;
}

// Plus perks are free for everyone -- see hasPlusPerks in lib/permissions.
const hasPlus = hasPlusPerks;

function readArray<T = unknown>(key: string): T[] {
  const parsed = readJson<unknown>(key, []);
  return Array.isArray(parsed) ? parsed : [];
}

function navigate(navigateFn: (p: string) => void, target: string) {
  if (target.startsWith("cherri://")) {
    const path = target.slice("cherri://".length);
    navigateShell(target, () => navigateFn(`/${path === "home" ? "h" : path}`));
    return;
  }
  navigateShell(target, () => navigateFn(`/?${launchQuery(target)}`));
}

function StatCard({
  label,
  value,
  icon,
  onClick,
}: {
  label: string;
  value: number | string;
  icon: React.ReactNode;
  onClick?: () => void;
}) {
  const content = (
    <>
      <div className="flex items-center justify-between mb-3">
        <span className="text-(--text-muted)">{icon}</span>
        {onClick && (
          <ArrowUpRight
            size={14}
            className="text-(--text-muted) opacity-0 group-hover:opacity-100 touch:opacity-100 transition-opacity"
          />
        )}
      </div>
      <p className="text-2xl font-semibold text-(--bright-text) tracking-tight">
        {value}
      </p>
      <p className="text-xs text-(--text-muted) mt-1">{label}</p>
    </>
  );

  if (onClick) {
    return (
      <button
        onClick={onClick}
        className="group text-left p-4 rounded-xl bg-(--bg-1) border border-(--border-4) hover:border-(--border-2) hover:bg-(--bg-2) transition-colors"
      >
        {content}
      </button>
    );
  }
  return (
    <div className="p-4 rounded-xl bg-(--bg-1) border border-(--border-4)">
      {content}
    </div>
  );
}

type ActivityScope = "everyone" | "friends" | "nobody";

const SCOPE_LABELS: Record<ActivityScope, string> = {
  everyone: "Everyone",
  friends: "Friends only",
  nobody: "Nobody",
};
const SCOPE_OPTIONS = (Object.keys(SCOPE_LABELS) as ActivityScope[]).map((id) => ({
  id,
  label: SCOPE_LABELS[id],
}));

// Manual controls over the cloud save that Games/Launcher/Emulator already
// sync in the background. Same endpoint, same blob — this just gives you a
// button when you don't want to wait for the 2-minute autosave, or when
// you're setting up a new device and want your saves pulled down now.
// When the cloud save was last written: null for "never", undefined when the
// server could not be asked. A push or pull in this document has usually
// reported it already; failing that only the timestamp is asked for (meta=1).
// This used to download the whole save, megabytes of it, to read one field.
async function cloudSaveUpdatedAt(): Promise<string | null | undefined> {
  const seen = lastCloudSaveAt();
  if (seen) return seen;
  if (!getSessionToken()) return undefined;
  try {
    const res = await fetch(`/api/saves?meta=1&origin=${encodeURIComponent(location.origin)}`, {
      headers: authHeaders(),
    });
    if (!res.ok) return undefined;
    return (await res.json())?.updatedAt ?? null;
  } catch {
    return undefined;
  }
}

function CloudSavesRow() {
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<"" | "push" | "pull">("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    let cancelled = false;
    void cloudSaveUpdatedAt().then((at) => {
      if (cancelled) return;
      if (at !== undefined) setUpdatedAt(at);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const backUp = async () => {
    setBusy("push");
    setStatus("");
    // `ok` is the server holding what this browser has now, whether this
    // call uploaded it or an earlier one did. Signed out, offline, refused as
    // too large and a server error are all `!ok`.
    const { ok, updatedAt: at } = await pushCloudSave();
    setBusy("");
    if (!ok) {
      setStatus("Backup failed. Try again.");
      return;
    }
    // Absent when the reply could not be read; the save still landed.
    if (at) setUpdatedAt(at);
    setStatus("Backed up");
  };

  const restore = async () => {
    const ok = await confirmDialog({
      title: "Restore saves from cloud?",
      message:
        "This replaces the game saves and settings stored in this browser with your last backup. Anything newer here that hasn't been backed up will be lost. The page will reload.",
      confirmText: "Restore",
      danger: true,
    });
    if (!ok) return;
    setBusy("pull");
    setStatus("");
    // Forced: the shell has already pulled once in this document, and an
    // unforced call just returns that earlier pull. Nothing would be written
    // back, and the push on unload would then replace the backup being asked
    // for with the local copy.
    await pullCloudSave(true);
    // Restored data lands in localStorage/IndexedDB, which the already
    // mounted pages read once on load. Reloading is the honest way to get
    // everything showing the restored state.
    location.reload();
  };

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-(--bright-text)">Game saves</p>
          <p className="mt-1 text-[11px] text-(--text-muted)">
            {!loaded
              ? "Checking…"
              : status
                ? status
                : updatedAt
                  ? `Last backed up ${new Date(updatedAt).toLocaleString()}`
                  : "No backup yet. Saves back up automatically while you play."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={backUp}
            disabled={!!busy}
            className="flex h-8 items-center gap-1.5 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:opacity-50"
          >
            <CloudUpload size={13} />
            {busy === "push" ? "Saving…" : "Back up"}
          </button>
          <button
            onClick={restore}
            disabled={!!busy || !updatedAt}
            title={updatedAt ? undefined : "Nothing backed up yet"}
            className="flex h-8 items-center gap-1.5 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:opacity-50"
          >
            <CloudDownload size={13} />
            {busy === "pull" ? "Restoring…" : "Restore"}
          </button>
        </div>
      </div>
    </div>
  );
}

// Turns new friend requests to this account on or off. Requests already
// waiting are untouched.
function FriendRequestsRow() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/friends/settings", { headers: authHeaders(true) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && typeof data?.acceptRequests === "boolean") setOpen(data.acceptRequests);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async () => {
    if (saving || open === null) return;
    const prev = open;
    setOpen(!prev);
    setSaving(true);
    setErr("");
    try {
      const res = await fetch("/api/friends/settings", {
        method: "PATCH",
        headers: authHeaders(true),
        body: JSON.stringify({ acceptRequests: !prev }),
      });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setOpen(prev);
      setErr("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-(--bright-text)">Friend requests</p>
          <p className="text-xs text-(--text-muted) mt-0.5">
            {open === false
              ? "Closed: nobody can send you a new request."
              : "Open: anyone can send you a request."}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={open === true}
          aria-label="Accept friend requests"
          title="Accept friend requests"
          disabled={open === null || saving}
          onClick={() => void toggle()}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 disabled:pointer-events-none ${open ? "bg-(--accent)" : "bg-(--bg-4)"}`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all ${open ? "left-[1.125rem]" : "left-0.5"}`}
          />
        </button>
      </div>
      {err && <p className="mt-2 text-xs text-rose-400">{err}</p>}
    </div>
  );
}

function ActivityScopeRow() {
  const [scope, setScope] = useState<ActivityScope | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/presence/scope", { headers: authHeaders(true) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.scope) setScope(data.scope);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const choose = async (next: ActivityScope) => {
    if (saving || next === scope) return;
    const prev = scope;
    setScope(next);
    setSaving(true);
    setErr("");
    try {
      const res = await fetch("/api/presence/scope", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ scope: next }),
      });
      if (!res.ok) throw new Error("Failed");
    } catch {
      setScope(prev);
      setErr("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-xs font-medium text-(--bright-text)">
            Activity visibility
          </p>
          <p className="text-xs text-(--text-muted) mt-0.5">
            Who sees your current music, game, or page in real time.
          </p>
        </div>
      </div>
      <ElasticSlider
        options={SCOPE_OPTIONS}
        value={scope}
        onChange={choose}
        locked={saving}
        label="Activity visibility"
      />
      {err && <p className="text-xs text-rose-400 mt-2">{err}</p>}
    </div>
  );
}

function CardGradientRow({
  user,
  drafts,
  onSaved,
}: {
  user: UserProfile | null;
  /** Told the colours once a picker has moved, and null when they are saved. */
  drafts: CardDraftStore;
  onSaved: (cardGradient: string | null) => void;
}) {
  const initial = parseCardGradient(user?.cardGradient);
  const [top, setTop] = useState(initial?.[0] ?? "#ff4d97");
  const [bottom, setBottom] = useState(initial?.[1] ?? "#8be9fd");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const save = async (colors: [string, string] | null) => {
    setSaving(true);
    setMsg("");
    setErr("");
    try {
      const res = await fetch("/api/users/card-gradient", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ colors }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Failed");
      }
      refreshMe();
      onSaved(colors ? JSON.stringify(colors) : null);
      drafts.set({ cardGradient: null });
      setMsg(colors ? "Saved. Others will see it next time they open your profile." : "Cleared.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4">
      <p className="text-xs font-medium text-(--bright-text)">
        Profile card gradient
      </p>
      <p className="text-xs text-(--text-muted) mt-0.5 mb-3">
        Two colors, top to bottom. Shown behind your profile card.
      </p>
      <div className="flex items-center gap-3">
        <div
          className="h-14 w-10 rounded-lg border border-(--border-4)"
          style={{
            backgroundImage: `linear-gradient(to bottom, ${top} -1%, ${bottom} 101%)`,
            backgroundRepeat: "no-repeat",
            backgroundSize: "100% 100%",
          }}
        />
        <div className="flex flex-1 flex-col gap-2">
          <label className="flex items-center gap-2 text-xs text-(--text-muted)">
            <input
              type="color"
              value={top}
              onChange={(e) => {
                setTop(e.target.value);
                drafts.set({ cardGradient: [e.target.value, bottom] });
              }}
              className="h-7 w-9 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
            />
            Top
          </label>
          <label className="flex items-center gap-2 text-xs text-(--text-muted)">
            <input
              type="color"
              value={bottom}
              onChange={(e) => {
                setBottom(e.target.value);
                drafts.set({ cardGradient: [top, e.target.value] });
              }}
              className="h-7 w-9 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
            />
            Bottom
          </label>
        </div>
        <div className="flex flex-col gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => save([top, bottom])}
            disabled={saving}
            className="h-7 px-3 rounded-lg bg-(--accent) text-xs font-semibold text-black hover:brightness-110 disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => save(null)}
            disabled={saving}
            className="h-7 px-3 rounded-lg bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50"
          >
            Clear
          </button>
        </div>
      </div>
      {err && (
        <div role="alert" className="mt-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {err}
        </div>
      )}
      {msg && (
        <p role="status" className="mt-2 text-xs text-emerald-400">
          {msg}
        </p>
      )}
    </div>
  );
}

// Curated font list — has to stay in sync with what Google Fonts serves.
// Sanitized server-side too so garbage names get rejected on save.
// A face that renders visibly bigger or smaller than the default at the same
// font-size also needs an entry in NAME_FONT_ASPECTS (src/lib/equipped.ts).
const USERNAME_FONTS: { value: string; label: string }[] = [
  { value: "", label: "Default" },
  { value: "Bungee", label: "Bungee" },
  { value: "Caveat", label: "Caveat" },
  { value: "Silkscreen", label: "Silkscreen" },
  { value: "Pacifico", label: "Pacifico" },
  { value: "Gochi Hand", label: "Gochi Hand" },
  { value: "Playfair Display", label: "Playfair Display" },
  { value: "Press Start 2P", label: "Press Start 2P" },
  { value: "Space Mono", label: "Space Mono" },
];

function parseUsernameStyle(raw?: string | null): UsernameStylePayload {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function UsernameStyleRow({
  user,
  drafts,
}: {
  user: UserProfile | null;
  /** Told the style while it differs from what the row last had in step with
   * the server, for the live card. */
  drafts: CardDraftStore;
}) {
  const initial = parseUsernameStyle(user?.usernameStyle);

  const [mode, setMode] = useState<"solid" | "gradient">(
    initial.gradient ? "gradient" : "solid",
  );
  const [color, setColor] = useState(initial.color ?? "#ff4d97");
  const [useGlow, setUseGlow] = useState(!!initial.glow);
  const [glow, setGlow] = useState(initial.glow ?? initial.color ?? "#ff4d97");
  const [gradTop, setGradTop] = useState(initial.gradient?.[0] ?? "#ff9d5c");
  const [gradBottom, setGradBottom] = useState(initial.gradient?.[1] ?? "#ff4d97");
  const [font, setFont] = useState(initial.font ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  // Live-load the currently-picked font so the preview reflects reality.
  useEffect(() => {
    if (font) loadFont(font);
  }, [font]);

  // Built once: the preview draws exactly the payload that Save sends.
  const style = useMemo(() => {
    const s: UsernameStylePayload = {};
    if (mode === "gradient") s.gradient = [gradTop, gradBottom];
    else s.color = color;
    if (useGlow) s.glow = glow;
    if (font) s.font = font;
    return s;
  }, [mode, color, useGlow, glow, gradTop, gradBottom, font]);
  const preview = usernameStyleCss(style);

  // Seven controls feed the style, so the draft is told apart by value rather
  // than by a flag in every handler: it is whatever differs from the style
  // the row held when it mounted or last saved.
  const styleKey = JSON.stringify(style);
  const [syncedKey, setSyncedKey] = useState(styleKey);
  useEffect(() => {
    drafts.set({ nameStyle: styleKey === syncedKey ? null : JSON.parse(styleKey) });
  }, [styleKey, syncedKey, drafts]);

  const save = async () => {
    setSaving(true);
    setMsg("");
    setErr("");
    try {
      const res = await fetch("/api/users/username-style", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ style }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Failed");
      }
      // Waited for: the card reads the saved style from the equipped store,
      // and letting go of the draft before the store had the new one showed
      // the old style for a moment.
      if (user) await loadEquipped(user.username, true);
      refreshMe();
      setSyncedKey(styleKey);
      setMsg("Saved.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    setSaving(true);
    setMsg("");
    setErr("");
    try {
      const res = await fetch("/api/users/username-style", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ style: null }),
      });
      if (!res.ok) throw new Error("Failed");
      if (user) await loadEquipped(user.username, true);
      refreshMe();
      setSyncedKey(styleKey);
      setMsg("Cleared.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4 space-y-3">
      <div>
        <p className="text-xs font-medium text-(--bright-text)">
          Username style
        </p>
        <p className="text-xs text-(--text-muted) mt-0.5">
          Applied to your display name in chat and profile cards.
        </p>
      </div>

      <div className="rounded-xl bg-(--bg-1) border border-(--border-4) px-4 py-6 text-center overflow-hidden">
        <span className="text-2xl font-semibold" style={preview}>
          {user?.display || user?.username || "preview"}
        </span>
      </div>

      {__FERN__ ? (
        // The same control as the activity row above it: one of two, so a
        // thumb that slides, not two buttons of which one is filled.
        <ElasticSlider
          options={[
            { id: "solid", label: "Solid color" },
            { id: "gradient", label: "Gradient" },
          ]}
          value={mode}
          onChange={setMode}
          label="Username style"
        />
      ) : (
        <div className="flex gap-1.5">
          {(["solid", "gradient"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`h-7 flex-1 rounded-lg text-xs font-medium ${
                mode === m
                  ? "bg-(--accent) text-black"
                  : "bg-(--bg-1) border border-(--border-4) text-(--text-muted) hover:text-(--bright-text)"
              }`}
            >
              {m === "solid" ? "Solid color" : "Gradient"}
            </button>
          ))}
        </div>
      )}

      {mode === "solid" ? (
        <label className="flex items-center gap-2 text-xs text-(--text-muted)">
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
          />
          Color
        </label>
      ) : (
        <div className="flex gap-3">
          <label className="flex flex-1 items-center gap-2 text-xs text-(--text-muted)">
            <input
              type="color"
              value={gradTop}
              onChange={(e) => setGradTop(e.target.value)}
              className="h-8 w-10 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
            />
            Left
          </label>
          <label className="flex flex-1 items-center gap-2 text-xs text-(--text-muted)">
            <input
              type="color"
              value={gradBottom}
              onChange={(e) => setGradBottom(e.target.value)}
              className="h-8 w-10 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
            />
            Right
          </label>
        </div>
      )}

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="username-glow-toggle"
          checked={useGlow}
          onChange={(e) => setUseGlow(e.target.checked)}
          className="h-4 w-4 accent-(--accent)"
        />
        <label
          htmlFor="username-glow-toggle"
          className="text-xs text-(--text)"
        >
          Add glow
        </label>
        {useGlow && (
          <input
            type="color"
            value={glow}
            onChange={(e) => setGlow(e.target.value)}
            className="ml-2 h-7 w-9 cursor-pointer rounded-md border border-(--border-4) bg-transparent"
          />
        )}
      </div>

      <label className="block text-xs text-(--text-muted)">
        Font
        <select
          value={font}
          onChange={(e) => setFont(e.target.value)}
          className="mt-1 h-9 w-full rounded-xl bg-(--bg-1) border border-(--border-4) px-3 text-xs text-(--bright-text) outline-none focus:border-(--border-2)"
        >
          {USERNAME_FONTS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </label>

      {err && (
        <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {err}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        {msg && (
          <span role="status" className="text-xs text-emerald-400">
            {msg}
          </span>
        )}
        <div className="ml-auto flex gap-1.5">
          <button
            type="button"
            onClick={clear}
            disabled={saving}
            className="h-8 px-3 rounded-lg bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="h-8 px-4 rounded-lg bg-(--accent) text-xs font-semibold text-black hover:brightness-110 disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// The card beside the editor, and the only reader of the drafts: dragging a
// colour picker re-renders this and the row being edited, not the whole page.
function LiveCard({ user, drafts }: { user: UserProfile; drafts: CardDraftStore }) {
  const draft = useSyncExternalStore(drafts.subscribe, drafts.get);
  return <ProfileCardFace profile={withCardDraft(user, draft)} nameStyle={draft.nameStyle} />;
}

function ProfileStats({ user }: { user: UserProfile }) {
  const [coins, setCoins] = useState<number | null>(null);
  useEffect(() => {
    if (!getSessionToken()) return;
    fetch("/api/me/wallet", { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.coins === "number") setCoins(d.coins);
      })
      .catch(() => {});
  }, []);

  const joined = user.createdAt ? new Date(user.createdAt) : null;
  const joinedLabel = joined
    ? joined.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

  const plusActive =
    user.plusUntil && new Date(user.plusUntil).getTime() > Date.now();
  const plusExpiry = plusActive
    ? new Date(user.plusUntil!).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
      })
    : null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-(--text-muted)">
      {user.accountNumber != null && (
        <span className="flex items-center gap-1">
          <Sparkles size={11} /> account #{user.accountNumber}
        </span>
      )}
      {joinedLabel && (
        <span className="flex items-center gap-1">
          <Clock size={11} /> joined {joinedLabel}
        </span>
      )}
      {typeof user.profileViews === "number" && (
        <span className="flex items-center gap-1">
          <Eye size={11} /> {user.profileViews.toLocaleString()} views
        </span>
      )}
      {coins != null && (
        <button
          type="button"
          onClick={() => {
            window.__cherriNavigate?.("cherri://shop");
          }}
          className="flex items-center gap-1 rounded-md bg-(--bg-2) px-2 py-0.5 text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3)"
        >
          <Coins size={11} className="text-(--accent)" />
          {coins.toLocaleString()}
          <ShoppingBag size={10} className="ml-1 opacity-60" />
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          window.__cherriNavigate?.("cherri://achievements");
        }}
        className="flex items-center gap-1 rounded-md bg-(--bg-2) px-2 py-0.5 text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3)"
      >
        <Trophy size={11} className="text-(--accent)" />
        Achievements
      </button>
      {plusActive && (
        <span className="flex items-center gap-1 text-(--accent)">
          <Crown size={11} /> Plus until {plusExpiry}
        </span>
      )}
    </div>
  );
}

export default function Profile() {
  const navigateFn = useNavigate();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [billingBusy, setBillingBusy] = useState(false);
  const [billingError, setBillingError] = useState("");
  const [counts, setCounts] = useState({
    games: 0,
    bookmarks: 0,
    recents: 0,
  });
  const [bookmarks, setBookmarks] = useState<BookmarkRow[]>([]);
  const [recentGames, setRecentGames] = useState<RecentGame[]>([]);
  const [showAllRecent, setShowAllRecent] = useState(false);

  const [pfpUploading, setPfpUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const pfpInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);

  /** The picked file waiting on the crop dialog, and which surface it's for. */
  const [cropTarget, setCropTarget] = useState<{
    file: File;
    kind: "pfp" | "banner";
  } | null>(null);

  const [bannerUploading, setBannerUploading] = useState(false);

  // What the banner and Appearance rows hold that is not saved yet. The card
  // draws these over the saved values, so a colour can be judged on the card
  // before Save.
  const [drafts] = useState(createCardDraftStore);

  const authHeader = () => ({
    Authorization: `Bearer ${getSessionToken()}`,
  });

  const patchProfile = async (fields: Record<string, string>) => {
    const res = await fetch("/api/users/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeader() },
      body: JSON.stringify(fields),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to save changes");
    // This page reads the shared copy of the account on its next open, and
    // the shell and the email banner hold one too.
    refreshMe();
  };

  // An InlineEditRow's onSave: send the fields, mirror them into `user` once
  // the server has taken them, and hand back its message when it has not.
  const saveProfile = async (
    fields: Record<string, string>,
    applied: Partial<UserProfile> = fields,
  ) => {
    try {
      await patchProfile(fields);
      setUser((u) => (u ? { ...u, ...applied } : u));
    } catch (err) {
      return err instanceof Error ? err.message : "Failed to save changes";
    }
  };

  // Picking a file only opens the cropper; the upload happens on Apply, with
  // the chosen framing attached. The input is cleared straight away because
  // the File is held in state from here on — and without the reset, picking
  // the same file twice fires no change event at all.
  const pickForCrop = (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: "pfp" | "banner",
  ) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !user) return;
    setUploadError("");
    setCropTarget({ file, kind });
  };

  const uploadBanner = async (file: File, crop: ImageCrop) => {
    if (!user) return;
    setBannerUploading(true);
    setUploadError("");
    try {
      const formData = new FormData();
      formData.append("userId", user.id);
      formData.append("file", file);
      formData.append("focusX", String(crop.focusX));
      formData.append("focusY", String(crop.focusY));
      formData.append("zoom", String(crop.zoom));
      const res = await fetch("/api/users/upload-banner", {
        method: "POST",
        headers: authHeader(),
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      // The server has already stored this banner and deleted the previous
      // file, so it is the saved banner from here on. Holding it as a draft
      // left the page showing (and later re-saving) a dead URL.
      setUser((u) => (u ? { ...u, banner: data.bannerUrl } : u));
      refreshMe();
      setCropTarget(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
      setCropTarget(null);
    } finally {
      setBannerUploading(false);
    }
  };

  const uploadPfp = async (file: File, crop: ImageCrop) => {
    if (!user) return;
    setPfpUploading(true);
    setUploadError("");
    try {
      const formData = new FormData();
      formData.append("userId", user.id);
      formData.append("file", file);
      formData.append("focusX", String(crop.focusX));
      formData.append("focusY", String(crop.focusY));
      formData.append("zoom", String(crop.zoom));
      const res = await fetch("/api/users/upload-pfp", {
        method: "POST",
        headers: authHeader(),
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      setUser((u) => (u ? { ...u, pfp: data.pfpUrl } : u));
      refreshMe();
      setCropTarget(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
      setCropTarget(null);
    } finally {
      setPfpUploading(false);
    }
  };

  const saveEmail = async ({ email, password }: Record<string, string>) => {
    try {
      const res = await fetch("/api/auth/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader() },
        body: JSON.stringify({ email: email.toLowerCase() || null, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed");
      setUser((u) => (u ? { ...u, email: data.email ?? null, emailVerified: false } : u));
      // Takes the shell's "Add a recovery email" banner down without a reload.
      refreshMe();
    } catch (err) {
      return err instanceof Error ? err.message : "Failed";
    }
  };

  // The event is for the shell, which read the token once when it mounted:
  // without it the sidebar's staff entries, the party socket and cloud save
  // stayed signed in as the old account until a manual reload.
  const signedOut = () => {
    clearSessionToken();
    refreshMe();
    window.dispatchEvent(new Event("cherri:session"));
    navigateFn("/login", { replace: true });
  };

  const handleLogout = async () => {
    // While the token is still here: left subscribed, this browser kept
    // getting the account's mention pushes after someone else signed in.
    await unsubscribePush();
    try {
      await fetch("/api/auth/logout", { method: "POST", headers: authHeader() });
    } catch {
      // best-effort; the client-side token removal below is what matters
    }
    signedOut();
  };

  const deleteAccount = async ({ password }: Record<string, string>) => {
    // Ahead of the request: a successful one revokes the token this needs.
    await unsubscribePush();
    try {
      const res = await fetch("/api/auth/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader() },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to delete account.");
      signedOut();
    } catch (err) {
      // Still signed in (a wrong password, say), so pushes go back on.
      void syncPushSubscription();
      return err instanceof Error ? err.message : "Failed to delete account.";
    }
  };

  useEffect(() => {
    let stale = false;
    // Null is "not signed in" (no token, or the server refused it). A request
    // that failed leaves the page as it is instead of signing the user out.
    getMe()
      .then((me) => {
        if (stale) return;
        if (!me) {
          navigateFn("/login", { replace: true });
          return;
        }
        setUser({
          ...(me as unknown as UserProfile),
          badges: Array.isArray(me.badges)
            ? me.badges
            : JSON.parse(String(me.badges || "[]")),
        });
      })
      .catch((err) => {
        console.error("Failed to load user session profile profile", err);
      });

    getBillingStatus()
      .then(setBilling)
      .catch(() => {});

    const refresh = () => {
      const gameFavs = readArray<string>(STORAGE_KEYS.gameFavs).filter(
        (f) => !isRemovedLaunch(f),
      );
      // Older clients stored bare launch strings; migrate those to cardless entries.
      const recents = readArray<RecentGame | string>(
        STORAGE_KEYS.gameRecent,
      )
        .map((r) =>
          typeof r === "string" ? { launch: r, name: r, img: "" } : r,
        )
        .filter((r) => !isRemovedLaunch(r.launch));
      const bms = readArray<BookmarkRow>(STORAGE_KEYS.bookmarks);

      setCounts({
        games: gameFavs.length,
        bookmarks: bms.length,
        recents: recents.length,
      });
      setBookmarks(bms.slice(0, 6));
      setRecentGames(recents);
    };

    refresh();
    const onStorage = () => refresh();
    window.addEventListener("storage", onStorage);
    return () => {
      stale = true;
      window.removeEventListener("storage", onStorage);
    };
  }, [navigateFn]);

  const totalSaves = counts.games + counts.bookmarks;

  return (
    <div className="min-h-full bg-(--bg) text-(--bright-text)">
      <div className="max-w-5xl mx-auto px-5 sm:px-8 pt-10 pb-16">
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
            {user && <ProfileStats user={user} />}
            {user && <PlayStats username={user.username} />}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {billing?.hasBillingAccount && (
              <button
                onClick={() => {
                  setBillingBusy(true);
                  setBillingError("");
                  openBillingPortal().catch((e) => {
                    setBillingBusy(false);
                    setBillingError(
                      e instanceof Error ? e.message : "Could not open the billing portal",
                    );
                  });
                }}
                disabled={billingBusy}
                className="flex items-center gap-1.5 h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
              >
                <Crown size={14} />
                Manage Plus
              </button>
            )}
            {user && (
              <>
                <button
                  onClick={() => navigateFn(`/profile/view/@${user.username}`)}
                  className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                >
                  View public profile
                </button>
                <button
                  onClick={() => navigateFn(`/members`)}
                  className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                >
                  Browse members
                </button>
              </>
            )}
          </div>
        </header>

        {billingError && (
          <div
            role="alert"
            className="mb-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            {billingError}
          </div>
        )}

        {/* Everything that decides how you look, beside the card it produces.
            A container query, not a viewport one: in a split tab the page is
            half as wide as the window says. Nothing in here may open a
            `fixed` modal of its own: a query container can anchor one to
            itself, the way backdrop-blur does. The cropper is mounted at the
            page root for that reason. */}
        <div className="@container mb-10">
          <div className="flex flex-col gap-8 @4xl:flex-row @4xl:items-start">
            <div className="mx-auto w-96 max-w-full shrink-0 space-y-3 @4xl:sticky @4xl:top-6 @4xl:mx-0">
              {user && <LiveCard user={user} drafts={drafts} />}
              {user?.id ? (
                <ActivityBadge
                  userId={user.id}
                  sessionToken={getSessionToken()}
                />
              ) : null}
            </div>

            <div className="w-full min-w-0 flex-1 space-y-8">
              <section>
                <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
                  Profile
                </h2>
                {uploadError && (
                  <div
                    role="alert"
                    className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
                  >
                    {uploadError}
                  </div>
                )}
                <div className="rounded-xl border border-(--border-4) divide-y divide-(--border-4) overflow-hidden">
                  <div className="p-4">
                    <InlineEditRow
                      label="Display name"
                      value={user?.display || "Not set"}
                      fields={[
                        {
                          key: "display",
                          label: "Display name",
                          initial: user?.display ?? "",
                          maxLength: MAX_DISPLAY_NAME_LENGTH,
                          required: "Display name can't be empty.",
                        },
                      ]}
                      onSave={({ display }) => saveProfile({ display })}
                    />
                  </div>

                  <div className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-(--bright-text)">Avatar</p>
                      <p className="mt-0.5 text-xs text-(--text-muted)">
                        Applies as soon as you pick a picture.
                      </p>
                    </div>
                    <input
                      ref={pfpInputRef}
                      type="file"
                      accept="image/png, image/jpeg, image/jpg, image/webp, image/gif, image/avif"
                      onChange={(e) => pickForCrop(e, "pfp")}
                      className="hidden"
                    />
                    <button
                      onClick={() => pfpInputRef.current?.click()}
                      disabled={pfpUploading}
                      className="h-8 shrink-0 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                    >
                      {pfpUploading ? "Uploading…" : "Change"}
                    </button>
                  </div>

                  <div className="p-4">
                    <input
                      ref={bannerInputRef}
                      type="file"
                      accept="image/png, image/jpeg, image/jpg, image/webp, image/gif, image/avif"
                      onChange={(e) => pickForCrop(e, "banner")}
                      className="hidden"
                    />
                    <InlineEditRow
                      fields={[
                        {
                          key: "banner",
                          label: hasPlus(user?.badges)
                            ? "Color, gradient or image URL"
                            : "Color or gradient",
                          initial: user?.banner ?? "",
                          placeholder: "#6272a4 or a CSS gradient",
                          swatches: PRESET_BANNER_COLORS,
                        },
                      ]}
                      onDraft={(draft) => drafts.set({ banner: draft ? draft.banner : null })}
                      onSave={({ banner }) => saveProfile({ banner })}
                      closed={(open) => (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-40 flex-1">
                            <p className="text-xs font-medium text-(--bright-text)">Banner</p>
                            <p className="mt-0.5 text-xs text-(--text-muted)">
                              {hasPlus(user?.badges)
                                ? "A color is saved when you press Save. An uploaded image applies as soon as you pick it."
                                : "A solid color or a gradient."}
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-2">
                            {hasPlus(user?.badges) && (
                              <button
                                onClick={() => bannerInputRef.current?.click()}
                                disabled={bannerUploading}
                                className="h-8 shrink-0 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                              >
                                {bannerUploading ? "Uploading…" : "Upload image"}
                              </button>
                            )}
                            <button
                              onClick={open}
                              className="h-8 shrink-0 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                            >
                              Set color
                            </button>
                          </div>
                        </div>
                      )}
                    />
                  </div>

                  <div className="p-4">
                    <InlineEditRow
                      label="Bio"
                      value={
                        user?.bio ? <span className="line-clamp-2">{user.bio}</span> : "Not set"
                      }
                      action={user?.bio ? "Change" : "Add"}
                      fields={[
                        {
                          key: "bio",
                          label: "Bio",
                          type: "textarea",
                          initial: user?.bio ?? "",
                          maxLength: MAX_BIO_LENGTH,
                          placeholder: "Tell us about yourself...",
                        },
                      ]}
                      onSave={({ bio }) => saveProfile({ bio })}
                    />
                  </div>

                  <div className="p-4">
                    <InlineEditRow
                      label="Pronouns"
                      value={user?.pronouns || "Not set"}
                      action={user?.pronouns ? "Change" : "Add"}
                      fields={[
                        {
                          key: "pronouns",
                          label: "Pronouns",
                          initial: user?.pronouns ?? "",
                          maxLength: MAX_PRONOUNS_LENGTH,
                          placeholder: "e.g. she/her",
                        },
                      ]}
                      onSave={({ pronouns }) =>
                        saveProfile({ pronouns }, { pronouns: pronouns || null })
                      }
                    />
                  </div>
                </div>
              </section>

              <section>
                <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
                  Appearance
                </h2>
                <div className="rounded-xl border border-(--border-4) divide-y divide-(--border-4) overflow-hidden">
                  {/* `user` is null on the first render (it's fetched async), so
                      these rows would seed their pickers from nothing and sit on
                      the defaults forever. Keying by the persisted value remounts
                      each editor once the real data lands — and again if it
                      changes — so the controls always show what's actually saved.
                      The gradient row is keyed on the account instead: its saved
                      value now changes under it on every Save, when the pickers
                      already hold it and a remount would only wipe "Saved". */}
                  <CardGradientRow
                    key={`grad:${user?.id ?? ""}`}
                    user={user}
                    drafts={drafts}
                    onSaved={(cardGradient) =>
                      setUser((u) => (u ? { ...u, cardGradient } : u))
                    }
                  />

                  <UsernameStyleRow
                    key={`ustyle:${user?.usernameStyle ?? ""}`}
                    user={user}
                    drafts={drafts}
                  />
                </div>
              </section>

              <section>
                <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
                  Wearing
                </h2>
                <div className="rounded-xl border border-(--border-4) overflow-hidden">
                  {user && (
                    <Wearing
                      me={{ username: user.username, display: user.display, pfp: user.pfp }}
                      onOpenShop={() => navigate(navigateFn, "cherri://shop")}
                    />
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>

        <section className="mb-10">
          <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
            Library
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              label="Games"
              value={counts.games}
              icon={<Gamepad2 size={15} />}
              onClick={() => navigate(navigateFn, "cherri://g")}
            />
            <StatCard
              label="Bookmarks"
              value={counts.bookmarks}
              icon={<Bookmark size={15} />}
            />
            <StatCard
              label="Recent"
              value={counts.recents}
              icon={<Clock size={15} />}
              onClick={() => navigate(navigateFn, "cherri://g")}
            />
          </div>
        </section>

        {bookmarks.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
              Bookmarks
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {bookmarks.map((bm, i) => {
                let host = bm.url;
                try {
                  host = new URL(
                    bm.url.startsWith("http") ? bm.url : `https://${bm.url}`,
                  ).hostname.replace(/^www\./, "");
                } catch {
                  
                }
                return (
                  <button
                    key={i}
                    onClick={() => navigate(navigateFn, bm.url)}
                    className="group flex items-center gap-3 p-2.5 rounded-xl bg-(--bg-1) border border-(--border-4) hover:bg-(--bg-2) hover:border-(--border-2) transition-colors text-left"
                  >
                    <img
                      src={`https://www.google.com/s2/favicons?domain=${host}&sz=64`}
                      alt=""
                      className="w-7 h-7 rounded-xl bg-(--bg-3) shrink-0 object-contain p-1"
                      onError={(e) => {
                        e.currentTarget.style.visibility = "hidden";
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-(--bright-text) truncate">
                        {bm.name || host}
                      </p>
                      <p className="text-[11px] text-(--text-muted) truncate">
                        {host}
                      </p>
                    </div>
                    <ExternalLink
                      size={12}
                      className="text-(--text-muted) opacity-0 group-hover:opacity-100 touch:opacity-100 transition-opacity shrink-0"
                    />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {recentGames.length > 0 && (
          <section className="mb-10">
            <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
              Recently played
            </h2>
            <div
              className={
                showAllRecent
                  ? "flex flex-wrap gap-3"
                  : "flex flex-nowrap gap-3 overflow-x-auto scrollbar-none pb-1"
              }
            >
              {(showAllRecent
                ? recentGames
                : recentGames.slice(0, RECENT_ROW_LIMIT)
              ).map((g) => (
                <button
                  key={g.launch}
                  onClick={() => navigateFn(gameHref(g))}
                  className="group relative shrink-0 w-24 sm:w-28 aspect-square rounded-xl overflow-hidden bg-(--bg-1) border border-(--border-4) hover:border-(--border-2) transition-colors block text-left"
                  title={g.name}
                >
                  {g.img ? (
                    <img
                      src={g.img}
                      alt={g.name}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-(--bg-3)">
                      <Gamepad2 size={24} className="text-(--text-muted)" />
                    </div>
                  )}
                  <div className="absolute inset-0 opacity-0 group-hover:opacity-100 touch:opacity-100 bg-gradient-to-t from-black/95 via-black/55 to-transparent transition-opacity duration-150" />
                  <div className="absolute inset-x-2 bottom-2 opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 touch:opacity-100 touch:translate-y-0 transition-all duration-200">
                    <p className="text-xs font-semibold text-white truncate drop-shadow-sm">
                      {g.name}
                    </p>
                  </div>
                </button>
              ))}
            </div>
            {recentGames.length > RECENT_ROW_LIMIT && (
              <button
                onClick={() => setShowAllRecent((v) => !v)}
                className="mt-3 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) transition-colors"
              >
                {showAllRecent
                  ? "Show less"
                  : `View more (+${recentGames.length - RECENT_ROW_LIMIT})`}
              </button>
            )}
          </section>
        )}

        {totalSaves === 0 && (
          <section className="mb-10">
            <div className="rounded-xl border border-dashed border-(--border-4) bg-(--bg-1)/50 p-8 text-center">
              <p className="text-sm text-(--text)">Nothing saved yet.</p>
              <div className="mt-5 flex items-center justify-center gap-2">
                <button
                  onClick={() => navigate(navigateFn, "cherri://g")}
                  className="h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
                >
                  Games
                </button>
              </div>
            </div>
          </section>
        )}

        <section>
          <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
            Quick links
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {[
              {
                label: "Chat",
                url: "cherri://chat",
                icon: <MessagesSquare size={13} />,
              },
              {
                label: "Changelog",
                url: "cherri://changelog",
                icon: <Sparkles size={13} />,
              },
            ].map((link) => (
              <button
                key={link.url}
                onClick={() => navigate(navigateFn, link.url)}
                className="group flex items-center gap-3 p-3 rounded-xl bg-(--bg-1) border border-(--border-4) hover:bg-(--bg-2) hover:border-(--border-2) transition-colors text-left"
              >
                <span className="w-7 h-7 rounded-xl bg-(--bg-2) border border-(--border-4) flex items-center justify-center text-(--text)">
                  {link.icon}
                </span>
                <span className="flex-1 text-xs font-medium text-(--bright-text)">
                  {link.label}
                </span>
                <ArrowUpRight
                  size={12}
                  className="text-(--text-muted) opacity-0 group-hover:opacity-100 touch:opacity-100 transition-opacity"
                />
              </button>
            ))}
          </div>
        </section>

        <section className="mt-10">
          <h2 className="text-sm font-semibold text-(--bright-text) mb-3 px-0.5">
            Account
          </h2>
          <div className="rounded-xl border border-(--border-4) divide-y divide-(--border-4) overflow-hidden">
            <div className="p-4">
              {/* One click used to be enough, and a typo then held the wrong
                  name for 14 days. `danger` leaves the confirm button
                  unfocused, so the Enter that opened it (or its key repeat)
                  cannot also accept it. */}
              <InlineEditRow
                label="Username"
                value={<span className="font-mono">@{user?.username}</span>}
                hint="Can change once every 14 days"
                fields={[
                  {
                    key: "username",
                    label: "Username",
                    initial: user?.username ?? "",
                    required: "Enter a username.",
                  },
                ]}
                confirm={({ username }) =>
                  confirmDialog({
                    title: `Change your username to @${username}?`,
                    message:
                      "Check the spelling. You won't be able to change it again for 14 days.",
                    confirmText: "Change username",
                    danger: true,
                  })
                }
                onSave={({ username }) => saveProfile({ username })}
              />
            </div>

            <div className="p-4">
              <InlineEditRow
                label="Password"
                value="••••••••"
                success="Password changed"
                fields={[
                  {
                    key: "current",
                    label: "Current password",
                    type: "password",
                    required: "Fill in both fields.",
                  },
                  {
                    key: "next",
                    label: "New password",
                    type: "password",
                    required: "Fill in both fields.",
                  },
                ]}
                onSave={({ current, next }) =>
                  saveProfile({ password: next, currentPassword: current }, {})
                }
              />
            </div>

            <div className="p-4">
              <InlineEditRow
                label="Email"
                value={user?.email ?? "Not set — add one to enable password recovery"}
                action={user?.email ? "Change" : "Add"}
                fields={[
                  {
                    key: "email",
                    label: "Recovery email",
                    type: "email",
                    initial: user?.email ?? "",
                    placeholder: "you@example.com",
                  },
                  {
                    key: "password",
                    label: "Current password",
                    type: "password",
                    required: "Enter your current password to change email.",
                  },
                ]}
                onSave={saveEmail}
              />
              {user?.email && <EmailVerifyRow key={user.email} verified={!!user.emailVerified} />}
            </div>

            <FriendRequestsRow />

            <ActivityScopeRow />

            <CloudSavesRow />

            <AccountStandingRow />

            <TrustProgressRow />

            <div className="p-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-(--bright-text)">
                  Log out
                </p>
                <p className="text-xs text-(--text-muted) mt-0.5">
                  {`Sign out of ${NAME} on this device.`}
                </p>
              </div>
              <button
                onClick={handleLogout}
                className="h-8 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors shrink-0"
              >
                Log out
              </button>
            </div>

            <div className="p-4">
              <InlineEditRow
                danger
                label="Delete account"
                value="Signs you out now and deletes your account in 7 days."
                action="Delete"
                saveText="Delete account"
                savingText="Deleting…"
                fields={[
                  {
                    key: "password",
                    label: "Confirm your password to delete your account",
                    type: "password",
                    required: "Enter your current password to delete your account.",
                  },
                ]}
                confirm={() =>
                  confirmDialog({
                    title: "Delete account",
                    message:
                      "Your account will be deleted in 7 days. You'll be signed out everywhere right away and can't sign in while it's pending.",
                    confirmText: "Delete account",
                    danger: true,
                  })
                }
                onSave={deleteAccount}
              />
            </div>
          </div>
        </section>
      </div>

      <AnimatePresence>
        {cropTarget && (
          <ImageCropper
            file={cropTarget.file}
            kind={cropTarget.kind}
            busy={cropTarget.kind === "pfp" ? pfpUploading : bannerUploading}
            onCancel={() => setCropTarget(null)}
            onApply={(crop) => {
              if (cropTarget.kind === "pfp") void uploadPfp(cropTarget.file, crop);
              else void uploadBanner(cropTarget.file, crop);
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
