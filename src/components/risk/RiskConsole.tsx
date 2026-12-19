import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { confirmDialog } from "../../lib/dialog";
import { relTime } from "../../lib/duration";
import { getModAccess, getMyPermissions } from "../../lib/me";
import { PERMISSIONS, can } from "../../lib/permissions";
import { BTN_DANGER, BTN_ICON, BTN_SECONDARY, ERROR_BANNER, btnDense } from "../../lib/ui";
import RiskDossier from "../RiskDossier";
import {
  askAddListEntry,
  askAllowAsn,
  askBanUser,
  askClearWatch,
  askRemoveListEntry,
  askUndoAutoban,
  askWatch,
  errorText,
  listKindLabel,
  riskFetch,
} from "./riskActions";
import {
  TAG_AMBER,
  TAG_MUTED,
  TAG_ROSE,
  actionLabel,
  atLeast,
  autobanKindLabel,
  blockRef,
  coinBlockLabel,
  coinMoveLabel,
  eventRefs,
  groupByAsn,
  groupLabel,
  keepIfSame,
  scoreText,
  signalLabel,
  type ShapedEvent,
  type ShapedSignal,
} from "./riskLabels";

type Headers = Record<string, string>;
type Root = RefObject<HTMLDivElement | null>;
type Sub = "signups" | "watched" | "autobans" | "coins" | "chess" | "lists" | "scrapers";
type Page<R> = { rows: R[]; next: number | null };

interface Stats {
  signups24h: number;
  blocked24h: number;
  watched: number;
  autobans24h: number;
  /** What log mode would have banned. */
  wouldAutoban24h?: number;
  autobansUndone7d: number;
  textBlocks24h: number;
  coinBlocks24h: number;
  mode: "log" | "enforce";
}

interface WatchRow {
  userId: string;
  username: string;
  watchedUntil: string | null;
  since: string | null;
  reason: { label: string; signals: (string | ShapedSignal)[] } | null;
  /** Admin and up. */
  linked?: { id: string; username: string; banned: boolean }[];
  checked: number;
  blocked: number;
}

interface AutobanRow {
  eventId: number;
  at: string;
  userId: string;
  username: string;
  kind: string | null;
  reason: string | null;
  root?: string | null;
  /** Manager and up. */
  excerpt: string | null;
  bans: string[];
  status: "active" | "undone";
  /** False in log mode: nobody was banned, so there is nothing to undo. */
  enforced: boolean;
  links: { id: string; username: string }[];
}

interface CoinBlockRow {
  eventId: number;
  at: string;
  userId: string;
  username: string;
  /** False in log mode: the move went through. */
  enforced: boolean;
  code: string | null;
  move: string | null;
  amount: number;
  to: { id: string; username: string }[];
}

interface ChessNumbers {
  counted: number;
  near: number;
  slips: number;
  t1: number;
  t3: number;
  acpl: number;
  hardSeen: number;
  hardHit: number;
  blunders: number;
}

interface ChessFlagRow extends ChessNumbers {
  eventId: number;
  at: string;
  userId: string;
  username: string;
  score: number;
  games: number;
  /** Accounts on the same machine, whose games count toward this score. */
  linked: { id: string; username: string }[];
}

/** The numbers are null until the review has been through the game. */
type ChessGame = { [K in keyof ChessNumbers]: number | null } & {
  matchId: string;
  at: string;
  status: string;
  white: boolean;
  rating: number | null;
  oppRating: number | null;
  moves: string[];
  spent: number[] | null;
};

/** One address's gate traffic, from the browser check's history. */
interface ScraperSource {
  ip: string;
  asn: string;
  provider: string;
  country: string;
  school: boolean;
  hosting: boolean;
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  ua: string;
  uas: number;
  starts: number;
  checks: number;
  failed: number;
  automated: number;
  bot: string[];
  blocked: number;
  fingerprints: number;
  last: number;
}

interface Lists {
  deviceBans: {
    id: string | number;
    key: string;
    kind: string;
    reason: string | null;
    bannedBy: string | null;
    createdAt: string;
    expiresAt: string | null;
    sourceUserId: string | null;
    sourceUsername: string | null;
  }[];
  allow: {
    id: string | number;
    value: string;
    kind: string;
    note: string | null;
    addedBy: string | null;
    createdAt: string;
  }[];
}

const POLL_MS = 15_000;
const SECONDARY = btnDense(BTN_SECONDARY);
const DANGER = btnDense(BTN_DANGER);
const ROW = "rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs";
const MUTED = "text-[11px] text-(--text-muted)";
const MONO = "break-all font-mono text-[11px] text-(--text-muted)";
const NAME = "min-w-0 break-all text-left font-medium text-(--bright-text) hover:underline";
const PILL_ON = "rounded-lg px-2.5 py-1 text-xs bg-(--bg-3) text-(--bright-text)";
const PILL_OFF = "rounded-lg px-2.5 py-1 text-xs text-(--text-muted) hover:bg-(--bg-2)";

const day = (iso: string) => new Date(iso).toLocaleDateString();
const stamp = (iso: string) => new Date(iso).toLocaleString();

// One GET, re-read every `ms` while the console is on screen. The answer is
// tagged with its URL so a toggle never shows the other list's rows, and a
// late answer for an old URL is dropped.
function usePolled<T>(url: string, headers: Headers, root: Root, paused = false, ms = POLL_MS) {
  const [state, setState] = useState<{ url: string; data: T } | null>(null);
  const [error, setError] = useState("");
  const current = useRef(url);
  useEffect(() => {
    current.current = url;
  });
  const load = useCallback(
    () =>
      riskFetch<T>(url, headers).then(
        (next) => {
          if (current.current !== url) return;
          setState((prev) =>
            prev?.url === url && keepIfSame(prev.data, next) === prev.data ? prev : { url, data: next },
          );
          setError("");
        },
        (e) => {
          if (current.current === url) setError(errorText(e));
        },
      ),
    [url, headers],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useVisiblePoll(() => void load(), paused ? null : ms, root);
  return { data: state?.url === url ? state.data : null, error, setError, reload: load };
}

// A cursor feed. Polling refreshes the first page only, so it stops once
// "More" has been used: a refreshed first page would leave a gap before the
// pages already loaded.
function usePaged<R>(path: string, headers: Headers, root: Root) {
  const [more, setMore] = useState<{ path: string; page: Page<R> } | null>(null);
  const extra = more?.path === path ? more.page : null;
  const first = usePolled<Page<R>>(path, headers, root, extra !== null);
  const next = extra ? extra.next : (first.data?.next ?? null);
  const loadMore = async () => {
    if (next === null) return;
    try {
      const page = await riskFetch<Page<R>>(`${path}${path.includes("?") ? "&" : "?"}before=${next}`, headers);
      setMore({ path, page: { rows: [...(extra?.rows ?? []), ...page.rows], next: page.next } });
    } catch (e) {
      first.setError(errorText(e));
    }
  };
  const reload = () => {
    setMore(null);
    void first.reload();
  };
  const rows = first.data ? [...first.data.rows, ...(extra?.rows ?? [])] : null;
  return { rows, next, error: first.error, setError: first.setError, loadMore, reload };
}

function Toggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center gap-1">
      {options.map(([v, label]) => (
        <button key={v} type="button" onClick={() => onChange(v)} className={value === v ? PILL_ON : PILL_OFF}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Feed({
  rows,
  error,
  empty,
  next,
  onMore,
  children,
}: {
  rows: unknown[] | null;
  error: string;
  empty: string;
  next?: number | null;
  onMore?: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {error && <div className={`mb-2 ${ERROR_BANNER}`}>{error}</div>}
      {rows === null ? (
        !error && <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">{empty}</p>
      ) : (
        <>
          <ul className="space-y-1.5">{children}</ul>
          {next != null && onMore && (
            <button type="button" onClick={onMore} className={`mt-2 ${SECONDARY}`}>
              More
            </button>
          )}
        </>
      )}
    </>
  );
}

interface Ctx {
  headers: Headers;
  root: Root;
  tier: string;
  canBan: boolean;
  openUser: (username: string) => void;
}

// Runs an ask-then-post and reports a refusal; true when something changed.
function useAct(setError: (e: string) => void) {
  const [busy, setBusy] = useState(false);
  const act = async (action: () => Promise<boolean>, after: () => void) => {
    setBusy(true);
    try {
      if (await action()) after();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, act };
}

function StatsStrip({ headers, root, owner }: { headers: Headers; root: Root; owner: boolean }) {
  // The server caches these for a minute, so asking more often gets the same answer.
  const { data, error, setError } = usePolled<Stats>("/api/mod/risk/stats", headers, root, false, 60_000);
  // Stats are cached for a minute on the server; the switch shows at once.
  const [mode, setMode] = useState<Stats["mode"] | null>(null);
  const { busy, act } = useAct(setError);
  if (!data) return error ? <div className={`mx-4 mt-3 ${ERROR_BANNER}`}>{error}</div> : null;
  const shown = mode ?? data.mode;

  const switchMode = () =>
    act(
      async () => {
        const to = shown === "enforce" ? "log" : "enforce";
        const ok = await confirmDialog({
          title: to === "enforce" ? "Start enforcing" : "Go back to logging only",
          message:
            to === "enforce"
              ? "The risk engine starts acting on what it finds: high-risk signups are refused, accounts linked to banned ones are watched, and a watched account's messages are checked before anyone sees them, which can ban it automatically. Until now it has only logged what it would have done."
              : "The risk engine stops refusing signups, watching accounts and banning automatically. It keeps logging what it would have done. Device bans, existing hardware bans and the VPN block stay on.",
          confirmText: to === "enforce" ? "Enforce" : "Log only",
          danger: to === "enforce",
        });
        if (!ok) return false;
        await riskFetch("/api/mod/risk/mode", headers, { method: "POST", body: { mode: to } });
        setMode(to);
        return true;
      },
      () => {},
    );

  const tiles: [string, number][] = [
    ["Signups 24h", data.signups24h],
    ["Blocked 24h", data.blocked24h],
    ["Watched", data.watched],
    ["Autobans 24h", data.autobans24h],
    ...(shown === "log" ? [["Would autoban 24h", data.wouldAutoban24h ?? 0] as [string, number]] : []),
    ["Undone 7d", data.autobansUndone7d],
    ["Messages blocked 24h", data.textBlocks24h],
    ["Coins blocked 24h", data.coinBlocks24h],
  ];
  return (
    <div className="flex flex-wrap gap-2 border-b border-(--border-4) px-4 py-3">
      {tiles.map(([label, value]) => (
        <div key={label} className="min-w-20 flex-1 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2">
          <p className="text-base font-semibold tabular-nums text-(--bright-text)">{(value ?? 0).toLocaleString()}</p>
          <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">{label}</p>
        </div>
      ))}
      {/* Wide enough for the label and the owner's switch side by side: at the
          other tiles' width the button sat on top of "Log only". */}
      <div className="flex min-w-44 flex-1 items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className={`whitespace-nowrap text-base font-semibold ${shown === "enforce" ? "text-rose-400" : "text-(--bright-text)"}`}>
            {shown === "enforce" ? "Enforcing" : "Log only"}
          </p>
          <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">Mode</p>
        </div>
        {owner && (
          <button type="button" disabled={busy} onClick={() => void switchMode()} className={`${SECONDARY} shrink-0`}>
            {shown === "enforce" ? "Log only" : "Enforce"}
          </button>
        )}
      </div>
    </div>
  );
}

function EventRow({
  e,
  ctx,
  busy,
  act,
  reload,
}: {
  e: ShapedEvent;
  ctx: Ctx;
  busy: boolean;
  act: (action: () => Promise<boolean>, after: () => void) => Promise<void>;
  reload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const refs = [...(e.asn ? [e.asn] : []), ...eventRefs(e)];
  const ref = blockRef(e);
  const account = e.event === "register" && e.userId;
  return (
    <li className={ROW}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {account && e.username ? (
          <button type="button" onClick={() => ctx.openUser(e.username!)} className={NAME}>
            @{e.username}
          </button>
        ) : (
          <span className="min-w-0 break-all font-medium text-(--bright-text)">
            {e.username ? `@${e.username}` : "No username"}
          </span>
        )}
        <span className={e.enforced ? "text-(--text)" : "text-(--text-muted)"}>{actionLabel(e.action, e.enforced)}</span>
        <span className={MUTED}>{scoreText(e.score, null)}</span>
        <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(e.at)}>
          {relTime(e.at)} ago
        </span>
      </div>
      {e.signals && e.signals.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {e.signals.map((s) => (
            <span key={s.code ?? s.label} className={TAG_MUTED} title={s.code}>
              {s.label}
            </span>
          ))}
        </div>
      )}
      {e.linkedBanned && e.linkedBanned.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-2 text-rose-400">
          Linked to banned
          {e.linkedBanned.map((l) => (
            <button key={l.id} type="button" onClick={() => ctx.openUser(l.username)} className="hover:underline">
              @{l.username}
            </button>
          ))}
        </p>
      )}
      {(refs.length > 0 || ref) && (
        <p className={`mt-1 ${MONO}`}>{[...(ref ? [`ref ${ref}`] : []), ...refs].join(" · ")}</p>
      )}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {account && (
          <button type="button" onClick={() => setOpen((o) => !o)} className={`${SECONDARY} flex items-center gap-1`}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Dossier
          </button>
        )}
        {account && ctx.canBan && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act(() => askWatch(e.userId!, e.username ?? "", ctx.headers), reload)}
              className={SECONDARY}
            >
              Watch
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(() => askBanUser(e.userId!, e.username ?? "", ctx.tier === "owner", ctx.headers), reload)
              }
              className={DANGER}
            >
              Ban
            </button>
          </>
        )}
        {!account && e.asn && atLeast(ctx.tier, "manager") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => askAllowAsn(e.asn!, ctx.headers), reload)}
            className={SECONDARY}
          >
            Allow network
          </button>
        )}
      </div>
      {open && e.userId && (
        <div className="mt-2 border-t border-(--border-4) pt-2">
          <RiskDossier userId={e.userId} authHeaders={ctx.headers} onOpenUser={ctx.openUser} />
        </div>
      )}
    </li>
  );
}

function Signups({ ctx }: { ctx: Ctx }) {
  const [kind, setKind] = useState<"registered" | "blocked">("registered");
  const feed = usePaged<ShapedEvent>(`/api/mod/risk/signups?kind=${kind}`, ctx.headers, ctx.root);
  const { busy, act } = useAct(feed.setError);
  const [openGroups, setOpenGroups] = useState<Set<number>>(new Set());
  const items = feed.rows && kind === "blocked" ? groupByAsn(feed.rows) : null;
  const toggleGroup = (id: number) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const row = (e: ShapedEvent) => <EventRow key={e.id} e={e} ctx={ctx} busy={busy} act={act} reload={feed.reload} />;

  return (
    <>
      <Header onRefresh={feed.reload}>
        <Toggle
          value={kind}
          options={[
            ["registered", "Registered"],
            ["blocked", "Blocked"],
          ]}
          onChange={setKind}
        />
      </Header>
      <Feed
        rows={feed.rows}
        error={feed.error}
        empty={kind === "blocked" ? "No blocked signups." : "No signups yet."}
        next={feed.next}
        onMore={() => void feed.loadMore()}
      >
        {items
          ? items.map((item) => {
              if (item.kind === "row") return row(item.row);
              // Keyed by the newest row, which stays put as older rows join the run.
              const id = item.rows[0].id;
              const shown = openGroups.has(id);
              return (
                <li key={`g${id}`} className="space-y-1.5">
                  <div className={`${ROW} flex flex-wrap items-center gap-2`}>
                    <button
                      type="button"
                      onClick={() => toggleGroup(id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-(--bright-text)"
                    >
                      {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {groupLabel(item)}
                    </button>
                    {atLeast(ctx.tier, "manager") && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(() => askAllowAsn(item.asn, ctx.headers), feed.reload)}
                        className={SECONDARY}
                      >
                        Allow network
                      </button>
                    )}
                  </div>
                  {shown && <ul className="space-y-1.5 pl-4">{item.rows.map(row)}</ul>}
                </li>
              );
            })
          : feed.rows?.map(row)}
      </Feed>
    </>
  );
}

function Watched({ ctx }: { ctx: Ctx }) {
  const [status, setStatus] = useState<"active" | "expired">("active");
  const { data, error, setError, reload } = usePolled<{ rows: WatchRow[] }>(
    `/api/mod/watch?status=${status}`,
    ctx.headers,
    ctx.root,
  );
  const { busy, act } = useAct(setError);
  return (
    <>
      <Header onRefresh={() => void reload()}>
        <Toggle
          value={status}
          options={[
            ["active", "Active"],
            ["expired", "Expired"],
          ]}
          onChange={setStatus}
        />
      </Header>
      <Feed
        rows={data?.rows ?? null}
        error={error}
        empty={status === "active" ? "Nobody is being watched." : "No expired watches."}
      >
        {data?.rows.map((w) => (
          <li key={w.userId} className={ROW}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <button type="button" onClick={() => ctx.openUser(w.username)} className={NAME}>
                @{w.username}
              </button>
              <span className="min-w-0 break-words text-(--text)">{w.reason?.label || "No reason recorded"}</span>
            </div>
            {w.reason && w.reason.signals.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {w.reason.signals.map((s) => (
                  <span key={signalLabel(s)} className={TAG_MUTED}>
                    {signalLabel(s)}
                  </span>
                ))}
              </div>
            )}
            <p className={`mt-1 ${MUTED}`}>
              {[
                w.since ? `since ${relTime(w.since)} ago` : null,
                w.watchedUntil ? `${status === "active" ? "until" : "ended"} ${day(w.watchedUntil)}` : null,
                `${w.checked.toLocaleString()} checked`,
                `${w.blocked.toLocaleString()} blocked`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {w.linked && w.linked.length > 0 && (
              <p className={`mt-1 flex flex-wrap gap-x-2 ${MUTED}`}>
                Linked to
                {w.linked.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => ctx.openUser(l.username)}
                    className={`hover:underline ${l.banned ? "text-rose-400" : "text-(--text)"}`}
                  >
                    @{l.username}
                    {l.banned ? " (banned)" : ""}
                  </button>
                ))}
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => ctx.openUser(w.username)} className={SECONDARY}>
                Open
              </button>
              {status === "active" && ctx.canBan && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => askClearWatch(w.userId, w.username, ctx.headers), () => void reload())}
                  className={SECONDARY}
                >
                  Clear
                </button>
              )}
            </div>
          </li>
        ))}
      </Feed>
    </>
  );
}

function Autobans({ ctx }: { ctx: Ctx }) {
  const feed = usePaged<AutobanRow>("/api/mod/watch/autobans", ctx.headers, ctx.root);
  const { busy, act } = useAct(feed.setError);
  return (
    <>
      <Header onRefresh={feed.reload} />
      <Feed
        rows={feed.rows}
        error={feed.error}
        empty="No automatic bans."
        next={feed.next}
        onMore={() => void feed.loadMore()}
      >
        {feed.rows?.map((a) => (
          <li key={a.eventId} className={ROW}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <button type="button" onClick={() => ctx.openUser(a.username)} className={NAME}>
                @{a.username}
              </button>
              <span className={TAG_MUTED}>{autobanKindLabel(a.kind)}</span>
              <span className={!a.enforced ? TAG_AMBER : a.status === "active" ? TAG_ROSE : TAG_MUTED}>
                {!a.enforced ? "Logged only" : a.status === "active" ? "Banned" : "Undone"}
              </span>
              <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(a.at)}>
                {relTime(a.at)} ago
              </span>
            </div>
            <p className="mt-1 break-words text-(--text)">{a.reason}</p>
            {(a.excerpt || a.root) && (
              <p className="mt-1 break-words rounded-lg bg-(--bg-3) px-2 py-1.5 text-(--text-muted)">
                {a.excerpt ? `“${a.excerpt}”` : ""}
                {a.root ? `${a.excerpt ? " · " : ""}matched ${a.root}` : ""}
              </p>
            )}
            <p className={`mt-1 ${MUTED}`}>
              {a.bans.length === 0
                ? "No device bans placed"
                : a.bans.length === 1
                  ? "1 device ban placed"
                  : `${a.bans.length} device bans placed`}
            </p>
            {a.bans.length > 0 && <p className={MONO}>{a.bans.join(" · ")}</p>}
            {a.links.length > 0 && (
              <p className={`mt-1 flex flex-wrap gap-x-2 ${MUTED}`}>
                Linked to
                {a.links.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => ctx.openUser(l.username)}
                    className="text-(--text) hover:underline"
                  >
                    @{l.username}
                  </button>
                ))}
              </p>
            )}
            {a.enforced && a.status === "active" && ctx.canBan && (
              <div className="mt-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => askUndoAutoban(a.eventId, a.username, ctx.headers), feed.reload)}
                  className={SECONDARY}
                >
                  Undo
                </button>
              </div>
            )}
          </li>
        ))}
      </Feed>
    </>
  );
}

function CoinBlocks({ ctx }: { ctx: Ctx }) {
  const feed = usePaged<CoinBlockRow>("/api/mod/risk/coin-blocks", ctx.headers, ctx.root);
  return (
    <>
      <Header onRefresh={feed.reload} />
      <Feed
        rows={feed.rows}
        error={feed.error}
        empty="No coin moves blocked."
        next={feed.next}
        onMore={() => void feed.loadMore()}
      >
        {feed.rows?.map((c) => (
          <li key={c.eventId} className={ROW}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <button type="button" onClick={() => ctx.openUser(c.username)} className={NAME}>
                @{c.username}
              </button>
              <span className={c.enforced ? TAG_ROSE : TAG_AMBER}>
                {c.enforced ? coinBlockLabel(c.code) : "Logged only"}
              </span>
              <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(c.at)}>
                {relTime(c.at)} ago
              </span>
            </div>
            <p className={`mt-1 flex flex-wrap gap-x-2 ${MUTED}`}>
              {coinMoveLabel(c.move)} of {c.amount.toLocaleString()}
              {c.to.length > 0 && " to"}
              {c.to.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => ctx.openUser(t.username)}
                  className="text-(--text) hover:underline"
                >
                  @{t.username}
                </button>
              ))}
            </p>
          </li>
        ))}
      </Feed>
    </>
  );
}

const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "none");

function ChessStats({ n }: { n: ChessNumbers }) {
  return (
    <p className={`mt-1 flex flex-wrap gap-x-3 ${MUTED}`}>
      <span>Near perfect {share(n.near, n.counted)}</span>
      <span>Average loss {n.acpl}</span>
      <span>Slips {n.slips}</span>
      <span>Blunders {n.blunders}</span>
      <span>Top move {share(n.t1, n.counted)}</span>
      <span>
        Hard moves found {n.hardHit} of {n.hardSeen}
      </span>
      <span>Moves counted {n.counted}</span>
    </p>
  );
}

function ChessGames({ userId, ctx }: { userId: string; ctx: Ctx }) {
  const [games, setGames] = useState<ChessGame[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    riskFetch<{ games: ChessGame[] }>(`/api/mod/risk/chess/${encodeURIComponent(userId)}`, ctx.headers)
      .then((r) => {
        if (!stale) setGames(r.games);
      })
      .catch((e) => {
        if (!stale) setError(errorText(e));
      });
    return () => {
      stale = true;
    };
  }, [userId, ctx.headers]);

  if (error) return <div className={`mt-2 ${ERROR_BANNER}`}>{error}</div>;
  if (!games) return <p className={`mt-2 ${MUTED}`}>Loading…</p>;
  return (
    <ul className="mt-2 space-y-1.5">
      {games.map((g) => {
        // A side's own moves are every other one, starting with white's.
        const own = g.spent?.filter((_, i) => i % 2 === (g.white ? 0 : 1)) ?? [];
        const seconds = own.length ? own.reduce((a, b) => a + b, 0) / own.length / 1000 : null;
        return (
          <li key={g.matchId} className="rounded-lg bg-(--bg-3) px-2.5 py-2">
            <div className={`flex flex-wrap items-center gap-x-2 ${MUTED}`}>
              <span className="text-(--text)">{g.white ? "White" : "Black"}</span>
              {g.rating !== null && g.oppRating !== null && (
                <span>
                  {g.rating} against {g.oppRating}
                </span>
              )}
              {seconds !== null && <span>{seconds.toFixed(1)}s a move</span>}
              {g.status !== "done" && <span className={TAG_MUTED}>{g.status === "failed" ? "Failed" : "Waiting"}</span>}
              <span className="ml-auto shrink-0" title={stamp(g.at)}>
                {relTime(g.at)} ago
              </span>
            </div>
            {g.status === "done" && (
              <ChessStats
                n={{
                  counted: g.counted ?? 0,
                  near: g.near ?? 0,
                  slips: g.slips ?? 0,
                  t1: g.t1 ?? 0,
                  t3: g.t3 ?? 0,
                  acpl: g.acpl ?? 0,
                  hardSeen: g.hardSeen ?? 0,
                  hardHit: g.hardHit ?? 0,
                  blunders: g.blunders ?? 0,
                }}
              />
            )}
            <p className={`mt-1 ${MONO}`}>{g.moves.join(" ")}</p>
          </li>
        );
      })}
    </ul>
  );
}

function ChessFlags({ ctx }: { ctx: Ctx }) {
  const feed = usePaged<ChessFlagRow>("/api/mod/risk/chess", ctx.headers, ctx.root);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <Header onRefresh={feed.reload} />
      <p className={`mb-2 ${MUTED}`}>Accounts playing ranked chess like an engine. Logged only: nothing happens to anyone here yet.</p>
      <Feed
        rows={feed.rows}
        error={feed.error}
        empty="Nobody flagged."
        next={feed.next}
        onMore={() => void feed.loadMore()}
      >
        {feed.rows?.map((c) => (
          <li key={c.eventId} className={ROW}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <button type="button" onClick={() => ctx.openUser(c.username)} className={NAME}>
                @{c.username}
              </button>
              <span className={TAG_AMBER}>Score {c.score}</span>
              <span className={MUTED}>{c.games} games</span>
              <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(c.at)}>
                {relTime(c.at)} ago
              </span>
            </div>
            <ChessStats n={c} />
            {c.linked.length > 0 && (
              <p className={`mt-1 flex flex-wrap gap-x-2 ${MUTED}`}>
                Counted with
                {c.linked.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => ctx.openUser(l.username)}
                    className="text-(--text) hover:underline"
                  >
                    @{l.username}
                  </button>
                ))}
              </p>
            )}
            <div className="mt-2">
              <button type="button" onClick={() => setOpen(open === c.eventId ? null : c.eventId)} className={SECONDARY}>
                {open === c.eventId ? "Hide games" : "Show games"}
              </button>
            </div>
            {open === c.eventId && <ChessGames userId={c.userId} ctx={ctx} />}
          </li>
        ))}
      </Feed>
    </>
  );
}

function ListsTab({ ctx }: { ctx: Ctx }) {
  const { data, error, setError, reload } = usePolled<Lists>("/api/mod/risk/lists", ctx.headers, ctx.root);
  const { busy, act } = useAct(setError);
  const owner = ctx.tier === "owner";
  // Mirrors the server: device bans take Ban Members (admin and up hold the
  // risk bit already), an ASN allow takes a manager, an IP or range an owner.
  const allowKinds = owner ? ["asn", "ip", "cidr"] : atLeast(ctx.tier, "manager") ? ["asn"] : [];
  const canAllow = (kind: string) => allowKinds.includes(kind);
  const refresh = () => void reload();

  return (
    <>
      <Header onRefresh={refresh} />
      {error && <div className={`mb-2 ${ERROR_BANNER}`}>{error}</div>}
      {!data ? (
        !error && <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
      ) : (
        <div className="space-y-4">
          <section>
            <div className="mb-1.5 flex items-center gap-2">
              <span className="flex-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                Device bans ({data.deviceBans.length})
              </span>
              {/* By value, which only an owner ever sees. Everyone else bans a
                  device from the account's dossier, by its ref. */}
              {owner && ctx.canBan && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => askAddListEntry("deny", ["did", "hw"], ctx.headers), refresh)}
                  className={SECONDARY}
                >
                  Ban a device
                </button>
              )}
            </div>
            {data.deviceBans.length === 0 ? (
              <p className="text-xs text-(--text-muted)">No device bans.</p>
            ) : (
              <ul className="space-y-1.5">
                {data.deviceBans.map((b) => (
                  <li key={b.id} className={ROW}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium text-(--bright-text)">{listKindLabel(b.kind)}</span>
                      <span className={b.expiresAt ? TAG_AMBER : TAG_ROSE}>
                        {b.expiresAt ? `Until ${day(b.expiresAt)}` : "Permanent"}
                      </span>
                      <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(b.createdAt)}>
                        {relTime(b.createdAt)} ago
                      </span>
                    </div>
                    <p className={`mt-1 ${MONO}`}>{b.key}</p>
                    <p className={`mt-1 ${MUTED}`}>
                      {[b.reason || "No reason given", b.bannedBy ? `by @${b.bannedBy}` : null].filter(Boolean).join(" · ")}
                      {b.sourceUsername && (
                        <>
                          {" · from "}
                          <button
                            type="button"
                            onClick={() => ctx.openUser(b.sourceUsername!)}
                            className="text-(--text) hover:underline"
                          >
                            @{b.sourceUsername}
                          </button>
                          's ban
                        </>
                      )}
                    </p>
                    {ctx.canBan && (
                      <div className="mt-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void act(() => askRemoveListEntry("deny", b.id, "this device", ctx.headers), refresh)
                          }
                          className={SECONDARY}
                        >
                          Lift
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <div className="mb-1.5 flex items-center gap-2">
              <span className="flex-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                Allowed networks ({data.allow.length})
              </span>
              {allowKinds.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => askAddListEntry("allow", allowKinds, ctx.headers), refresh)}
                  className={SECONDARY}
                >
                  Allow a network
                </button>
              )}
            </div>
            {data.allow.length === 0 ? (
              <p className="text-xs text-(--text-muted)">Nothing allowed.</p>
            ) : (
              <ul className="space-y-1.5">
                {data.allow.map((a) => (
                  <li key={a.id} className={ROW}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium text-(--bright-text)">{listKindLabel(a.kind)}</span>
                      <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(a.createdAt)}>
                        {relTime(a.createdAt)} ago
                      </span>
                    </div>
                    <p className={`mt-1 ${MONO}`}>{a.value}</p>
                    <p className={`mt-1 ${MUTED}`}>
                      {[a.note || "No note", a.addedBy ? `by @${a.addedBy}` : null].filter(Boolean).join(" · ")}
                    </p>
                    {canAllow(a.kind) && (
                      <div className="mt-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void act(() => askRemoveListEntry("allow", a.id, a.value, ctx.headers), refresh)}
                          className={DANGER}
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}

// Owner only, like every raw address. Read from the check's history, which
// can be off or down: that is said, not shown as an empty day.
function Scrapers({ ctx }: { ctx: Ctx }) {
  const feed = usePolled<{ history: boolean; sources: ScraperSource[] }>("/api/mod/risk/scrapers", ctx.headers, ctx.root);
  const off = feed.data?.history === false;
  return (
    <>
      <Header onRefresh={() => void feed.reload()}>
        <p className={MUTED}>Last 24 hours: addresses whose gate checks failed or showed bot signals, were refused, or never answered.</p>
      </Header>
      <Feed
        rows={feed.data?.sources ?? null}
        error={feed.error}
        empty={off ? "The check's history is off or not answering." : "No likely scrapers."}
      >
        {feed.data?.sources.map((s) => {
          const at = new Date(s.last).toISOString();
          const anon = s.tor ? "Tor" : s.vpn ? "VPN" : s.proxy ? "Proxy" : "";
          return (
            <li key={s.ip} className={ROW}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="min-w-0 break-all font-mono font-medium text-(--bright-text)">{s.ip}</span>
                {s.hosting && <span className={TAG_ROSE}>Hosting</span>}
                {anon && <span className={TAG_AMBER}>{anon}</span>}
                {s.school && <span className={TAG_MUTED}>School</span>}
                <span className={`ml-auto shrink-0 ${MUTED}`} title={stamp(at)}>
                  {relTime(at)} ago
                </span>
              </div>
              {(s.asn || s.provider || s.country) && (
                <p className={`mt-1 ${MUTED}`}>{[s.asn, s.provider, s.country].filter(Boolean).join(" · ")}</p>
              )}
              <p className={`mt-1 flex flex-wrap gap-x-3 ${MUTED}`}>
                <span>{s.starts} started</span>
                <span>{s.checks} checked</span>
                <span className={s.failed ? "text-rose-400" : undefined}>{s.failed} failed</span>
                <span>{s.automated} with bot signals</span>
                <span>{s.blocked} refused</span>
                <span>{s.fingerprints} fingerprints</span>
              </p>
              {s.bot.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-1">
                  {s.bot.map((b) => (
                    <span key={b} className={TAG_MUTED}>
                      {b}
                    </span>
                  ))}
                </p>
              )}
              {s.ua && (
                <p className={`mt-1 ${MONO}`}>
                  {s.ua}
                  {s.uas > 1 && ` (and ${s.uas - 1} more)`}
                </p>
              )}
            </li>
          );
        })}
      </Feed>
    </>
  );
}

function Header({ children, onRefresh }: { children?: ReactNode; onRefresh: () => void }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <div className="min-w-0 flex-1">{children}</div>
      <button type="button" onClick={onRefresh} aria-label="Refresh" title="Refresh" className={BTN_ICON}>
        <RefreshCw size={16} />
      </button>
    </div>
  );
}

const SUBS: [Sub, string, "mod" | "admin" | "owner"][] = [
  ["signups", "Signups", "admin"],
  ["watched", "Watched", "mod"],
  ["autobans", "Autobans", "mod"],
  ["coins", "Coins", "admin"],
  ["chess", "Chess", "admin"],
  ["lists", "Lists", "admin"],
  ["scrapers", "Scrapers", "owner"],
];

// The Risk tab of the mod panel. Each sub-tab mounts only while it is picked,
// so only the one on screen polls.
export default function RiskConsole({
  authHeaders,
  openUser,
}: {
  authHeaders: Headers;
  openUser: (username: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [tier, setTier] = useState<string | null>(null);
  const [canBan, setCanBan] = useState(false);
  const [picked, setPicked] = useState<Sub | null>(null);

  useEffect(() => {
    let stale = false;
    getModAccess()
      .then((a) => {
        if (!stale) setTier((a as { riskTier?: string } | null)?.riskTier ?? "none");
      })
      .catch(() => {
        if (!stale) setTier("none");
      });
    getMyPermissions()
      .then((p) => {
        if (!stale) setCanBan(!!p && can(p.permissions, PERMISSIONS.BAN_MEMBERS));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [authHeaders]);

  const subs = SUBS.filter(([, , min]) => atLeast(tier, min));
  const sub = picked && subs.some(([s]) => s === picked) ? picked : subs[0]?.[0];
  const ctx: Ctx = { headers: authHeaders, root, tier: tier ?? "none", canBan, openUser };

  return (
    <div ref={root} className="flex flex-1 flex-col overflow-hidden">
      {tier === null ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
      ) : !sub ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">Your roles don't include risk data.</p>
      ) : (
        <>
          {atLeast(tier, "admin") && <StatsStrip headers={authHeaders} root={root} owner={tier === "owner"} />}
          <div className="flex items-center gap-1 overflow-x-auto border-b border-(--border-4) px-4 py-2 scrollbar-none">
            {subs.map(([s, label]) => (
              <button key={s} type="button" onClick={() => setPicked(s)} className={sub === s ? PILL_ON : PILL_OFF}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {sub === "signups" && <Signups ctx={ctx} />}
            {sub === "watched" && <Watched ctx={ctx} />}
            {sub === "autobans" && <Autobans ctx={ctx} />}
            {sub === "coins" && <CoinBlocks ctx={ctx} />}
            {sub === "chess" && <ChessFlags ctx={ctx} />}
            {sub === "lists" && <ListsTab ctx={ctx} />}
            {sub === "scrapers" && <Scrapers ctx={ctx} />}
          </div>
        </>
      )}
    </div>
  );
}
