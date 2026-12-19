import { mediaUrl } from "../lib/assetUrl";
import StillImg from "../components/StillImg";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Users,
  Search,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Coins,
  HelpCircle,
  X,
} from "lucide-react";
import Badges, { TrustedMark, type BadgeEntry } from "../components/Badges";
import { ActivityInline } from "../components/ActivityBadge";
import { fetchActivities } from "../lib/activity";
import { confirmDialog, promptDialog } from "../lib/dialog";
import { PERMISSIONS, can } from "../lib/permissions";
import { getMyPermissions } from "../lib/me";
import { getSessionToken } from "../lib/session";
import { bannerStyle } from "../lib/cardSurface";
import { BRAND, NAME } from "../lib/brand";

interface MemberProfile {
  id: string;
  username: string;
  display: string;
  pfp: string;
  banner?: string;
  bio?: string;
  badges: BadgeEntry[];
  createdAt: string;
  online: boolean;
}

const PAGE_SIZE = 24;

// The search runs on the server (/api/users/list?q=), so it waits for a pause
// in typing instead of asking on every keystroke.
const SEARCH_DEBOUNCE_MS = 300;

// Matches MAX_BULK in server/routes/moderation.ts. Selections bigger than one
// batch are split across several requests rather than rejected.
const BULK_CHUNK = 200;

function MemberCard({
  member,
  online,
  admin,
  selected,
  onOpen,
  onToggleSelect,
  onTerminate,
}: {
  member: MemberProfile;
  online: boolean;
  admin: boolean;
  selected: boolean;
  onOpen: () => void;
  onToggleSelect: () => void;
  onTerminate: () => void;
}) {
  return (
    // Was a <button>. The listen-along control is a button too, and nesting
    // them is invalid HTML that browsers resolve by dropping the inner one.
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`group relative cursor-pointer text-left overflow-hidden rounded-xl border bg-(--bg-1) transition-colors flex flex-col ${
        selected
          ? "border-(--accent) ring-1 ring-(--accent)"
          : "border-(--border-4) hover:border-(--border-2)"
      }`}
    >
      <div
        className="h-16 w-full shrink-0"
        style={bannerStyle(member.banner, member.username, member.badges)}
      />

      {admin && (
        <>
          {/* Stop propagation on both controls: the whole card is a button
              that navigates to the profile. */}
          <label
            onClick={(e) => e.stopPropagation()}
            className={`absolute left-2 top-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-(--border-2) bg-(--bg)/80 transition-opacity ${
              selected ? "opacity-100 backdrop-blur" : "opacity-0 group-hover:opacity-100 group-hover:backdrop-blur touch:opacity-100 touch:backdrop-blur focus-within:opacity-100 focus-within:backdrop-blur"
            }`}
          >
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={`Select @${member.username}`}
              className="h-3.5 w-3.5 accent-(--accent)"
            />
          </label>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onTerminate();
            }}
            aria-label={`Delete @${member.username}'s account`}
            title={`Delete @${member.username}'s account`}
            className="absolute right-2 top-2 rounded-md border border-(--border-2) bg-(--bg)/80 p-1 text-(--text-muted) opacity-0 transition-all hover:bg-rose-500/20 hover:text-rose-400 group-hover:opacity-100 group-hover:backdrop-blur touch:opacity-100 touch:backdrop-blur focus:opacity-100 focus:backdrop-blur"
          >
            <Trash2 size={13} />
          </button>
        </>
      )}

      <div className="px-4 pb-4 flex-1 flex flex-col items-center text-center">
        <div className="-mt-8 h-16 w-16 shrink-0 rounded-xl border-3 border-(--bg-1) bg-(--bg) overflow-hidden">
          {member.pfp ? (
            <StillImg src={mediaUrl(member.pfp)} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center bg-(--bg-2)">
              <span className="text-2xl font-bold text-(--bright-text)">
                {member.display?.charAt(0).toUpperCase() || "?"}
              </span>
            </div>
          )}
        </div>
        <p className="mt-2 max-w-full truncate text-sm font-semibold text-(--bright-text) flex items-center justify-center gap-1">
          {online && (
            <span
              title="Online"
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-500"
            />
          )}
          <span className="truncate">{member.display}</span>
          <TrustedMark roles={member.badges} />
          {member.badges?.length > 0 && (
            <span className="scale-90 shrink-0 empty:hidden">
              <Badges roles={member.badges} showLabel={false} />
            </span>
          )}
        </p>
        <p className="mt-0.5 max-w-full truncate text-[11px] text-(--text-muted) font-mono">
          @{member.username}
        </p>
        <div className="mt-2 flex w-full min-w-0 justify-center">
          <ActivityInline
            userId={member.id}
            sessionToken={getSessionToken()}
            listenAlong
            listenClassName="w-full"
          />
        </div>
        {member.bio ? (
          <p className="mt-3 text-xs leading-relaxed text-(--text) line-clamp-3">
            {member.bio}
          </p>
        ) : (
          <p className="mt-3 text-xs italic text-(--text-muted)">No bio</p>
        )}
      </div>
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) flex flex-col">
      <div className="h-16 w-full bg-(--bg-2) animate-pulse" />
      <div className="px-4 pb-4 flex flex-col items-center">
        <div className="-mt-8 h-16 w-16 rounded-xl border-3 border-(--bg-1) bg-(--bg-2) animate-pulse" />
        <div className="mt-2 h-3 w-24 bg-(--bg-2) rounded animate-pulse" />
        <div className="mt-1.5 h-2.5 w-16 bg-(--bg-2) rounded animate-pulse" />
        <div className="mt-3 h-2.5 w-full bg-(--bg-2) rounded animate-pulse" />
        <div className="mt-1.5 h-2.5 w-3/4 bg-(--bg-2) rounded animate-pulse" />
      </div>
    </div>
  );
}

const SEARCH_HELP: [string, string][] = [
  [`@${BRAND}`, "That exact handle — no substring matches"],
  ["role:mod", "Holds a role whose name contains \"mod\""],
  ["role:\"junior mod\"", "Quote values that contain spaces"],
  ["has:role / no:role", "Has any role at all, or none"],
  ["badge:plus", "Carries a badge matching \"plus\""],
  ["is:plus / is:free", `${NAME} Plus entitlement`],
  ["is:online / is:offline", "Current presence"],
  ["has:bio / no:bio", "Wrote a bio, or didn't"],
  ["after:2025-01-01", "Joined after a date"],
  ["before:2025-06-01", "Joined before a date"],
];

export default function Members() {
  const navigate = useNavigate();
  // The page on screen and nothing else. The server filters, sorts and pages
  // the directory; this used to download every account to show 24 of them.
  const [members, setMembers] = useState<MemberProfile[]>([]);
  const [total, setTotal] = useState(0);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  // What the server is asked for. `search` runs ahead of it while typing.
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  // Bumped to ask for the same page again after accounts are deleted.
  const [reload, setReload] = useState(0);
  // The request whose answer is on screen; loading means "not this one yet".
  const [shown, setShown] = useState("");
  const [error, setError] = useState("");
  const [showHelp, setShowHelp] = useState(false);

  const [myPerms, setMyPerms] = useState(0);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const token = useMemo(() => getSessionToken(), []);
  const authHeaders = useMemo(
    () => (token ? { Authorization: `Bearer ${token}` } : undefined),
    [token],
  );
  const isAdmin = can(myPerms, PERMISSIONS.ADMINISTRATOR);

  // The directory is signed-in only, so the server can rate limit it per person.
  const problem = authHeaders ? error : "Sign in to browse the member directory.";
  const wanted = `${reload}|${page}|${query}`;
  const loading = Boolean(authHeaders) && shown !== wanted;

  useEffect(() => {
    const next = search.trim();
    if (next === query) return;
    const t = setTimeout(() => {
      setQuery(next);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [search, query]);

  // The clear buttons do not wait out the typing delay.
  const clearSearch = () => {
    setSearch("");
    setQuery("");
    setPage(1);
  };

  useEffect(() => {
    if (!authHeaders) return;
    // Aborted as soon as the search or the page moves on, so an answer that
    // arrives late can never replace a newer one.
    const ctrl = new AbortController();
    (async () => {
      try {
        const params = new URLSearchParams({ q: query, page: String(page), limit: String(PAGE_SIZE) });
        const res = await fetch(`/api/users/list?${params}`, {
          headers: authHeaders,
          signal: ctrl.signal,
        });
        const data = await res.json();
        if (ctrl.signal.aborted) return;
        if (!res.ok) throw new Error(data.error || "Unable to load members");
        // Past the end: accounts were deleted, or the count that offered this
        // page was a minute old. The reply carries a fresh count to step back to.
        const last = Math.max(1, Math.ceil((data.total ?? 0) / PAGE_SIZE));
        if (page > last) {
          setPage(last);
          return;
        }
        setMembers(data.users ?? []);
        setTotal(data.total ?? 0);
        setUnknown(data.unknown ?? []);
        setError("");
        setShown(wanted);
      } catch (err: unknown) {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load members");
        setShown(wanted);
      }
    })();
    return () => ctrl.abort();
  }, [authHeaders, query, page, wanted]);

  // Only the owner tools need this; a failed lookup leaves them hidden.
  useEffect(() => {
    if (!authHeaders) return;
    let cancelled = false;
    void getMyPermissions()
      .catch(() => null)
      .then((perms) => {
        if (!cancelled && perms) setMyPerms(perms.permissions ?? 0);
      });
    return () => {
      cancelled = true;
    };
  }, [authHeaders]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageEnd = pageStart + members.length;

  useEffect(() => {
    if (!members.length) return;
    const t = getSessionToken();
    void fetchActivities(t, members.map((m) => m.id));
  }, [members]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // "Select all N" is every match, not the page on screen. The server hands an
  // owner the ids alone, so selecting 60,000 accounts does not download them.
  const selectAll = useCallback(async () => {
    setBusy(true);
    try {
      const params = new URLSearchParams({ q: query, ids: "1" });
      const res = await fetch(`/api/users/list?${params}`, { headers: authHeaders });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(data.ids)) {
        setNotice(data.error || "Failed to select the matching members.");
      } else {
        setSelected(new Set<string>(data.ids));
        if (data.total > data.ids.length)
          setNotice(
            `Selected the first ${data.ids.length.toLocaleString()} of ${Number(data.total).toLocaleString()} matching members.`,
          );
      }
    } catch {
      setNotice("Failed to select the matching members.");
    }
    setBusy(false);
  }, [authHeaders, query]);

  // POSTs one batch per BULK_CHUNK ids and sums whatever counter the route
  // reports back, so a selection larger than the server's cap still works.
  const runBulk = useCallback(
    async (
      url: string,
      ids: string[],
      extra: Record<string, unknown>,
      countKey: string,
    ): Promise<{ count: number; error?: string }> => {
      let count = 0;
      for (let i = 0; i < ids.length; i += BULK_CHUNK) {
        const res = await fetch(url, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userIds: ids.slice(i, i + BULK_CHUNK), ...extra }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { count, error: data.error || `Request failed (${res.status})` };
        count += Number(data[countKey] ?? 0);
      }
      return { count };
    },
    [authHeaders],
  );

  const bulkTerminate = useCallback(async () => {
    const ids = [...selected];
    if (!ids.length) return;
    const ok = await confirmDialog({
      title: `Delete ${ids.length} account${ids.length === 1 ? "" : "s"}`,
      message:
        "This permanently deletes the selected accounts. Their messages stay, attributed to a placeholder. This can't be undone.",
      confirmText: `Delete ${ids.length}`,
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setNotice("");
    const { count, error: err } = await runBulk(
      "/api/mod/bulk/terminate",
      ids,
      {},
      "terminated",
    );
    if (count) {
      setSelected(new Set());
      setReload((n) => n + 1);
    }
    setNotice(
      err
        ? `${err} (${count} deleted before it stopped)`
        : `Deleted ${count} account${count === 1 ? "" : "s"}.`,
    );
    setBusy(false);
  }, [selected, runBulk]);

  const bulkCredits = useCallback(async () => {
    const ids = [...selected];
    if (!ids.length) return;
    const raw = await promptDialog({
      title: "Adjust credits",
      message: `Credits to give each of the ${ids.length} selected user${ids.length === 1 ? "" : "s"}. Use a negative number to take credits away.`,
      placeholder: "e.g. 500",
      confirmText: "Apply",
    });
    if (raw === null) return;
    const amount = Math.trunc(Number(raw));
    if (!Number.isFinite(amount) || amount === 0) {
      setNotice("Enter a non-zero whole number.");
      return;
    }
    setBusy(true);
    setNotice("");
    const { count, error: err } = await runBulk(
      "/api/mod/bulk/coins",
      ids,
      { amount, note: "bulk adjustment from members" },
      "changed",
    );
    setNotice(
      err
        ? `${err} (${count} updated before it stopped)`
        : `${amount > 0 ? "Gave" : "Took"} ${Math.abs(amount).toLocaleString()} credits ${amount > 0 ? "to" : "from"} ${count} user${count === 1 ? "" : "s"}.`,
    );
    setBusy(false);
  }, [selected, runBulk]);

  const terminateOne = useCallback(
    async (member: MemberProfile) => {
      const ok = await confirmDialog({
        title: `Delete @${member.username}'s account`,
        message: "This permanently deletes the account. This can't be undone.",
        confirmText: "Delete account",
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      try {
        const res = await fetch("/api/mod/terminate", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: member.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setNotice(data.error || "Failed to delete the account.");
        } else {
          setReload((n) => n + 1);
          setSelected((prev) => {
            if (!prev.has(member.id)) return prev;
            const next = new Set(prev);
            next.delete(member.id);
            return next;
          });
          setNotice(`Deleted @${member.username}'s account.`);
        }
      } catch {
        setNotice("Failed to delete the account.");
      }
      setBusy(false);
    },
    [authHeaders],
  );

  return (
    <div className="min-h-full bg-(--bg) text-(--bright-text)">
      <div className="max-w-6xl mx-auto px-5 sm:px-8 pt-10 pb-16">
        <div className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-(--bright-text)">
              <Users size={16} />
              <span>Members</span>
            </div>
            <p className="text-xs text-(--text-muted) mt-1">
              Browse every public profile in the database.
            </p>
          </div>
        </div>

        <div className="mb-3 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
          <p className="text-xs text-(--text-muted)">
            {loading
              ? "Loading..."
              : total === 0
              ? query
                ? `No matches for "${query}"`
                : "No members yet"
              : `${total.toLocaleString()} member${total === 1 ? "" : "s"}${query ? " matched" : ""}`}
          </p>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 h-9 rounded-xl bg-(--bg-1) border border-(--border-4) focus-within:border-(--border-2) px-3 text-xs text-(--bright-text) transition-colors">
              <Search size={12} className="text-(--text-muted)" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name, handle, bio, or role:mod is:online"
                className="outline-none bg-transparent w-full sm:w-80"
              />
              {search && (
                <button
                  onClick={clearSearch}
                  aria-label="Clear search"
                  title="Clear search"
                  className="text-(--text-muted) hover:text-(--bright-text)"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              onClick={() => setShowHelp((v) => !v)}
              aria-label="Search syntax"
              title="Search syntax"
              className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border border-(--border-4) bg-(--bg-1) transition-colors hover:bg-(--bg-2) ${
                showHelp ? "text-(--accent)" : "text-(--text-muted)"
              }`}
            >
              <HelpCircle size={14} />
            </button>
          </div>
        </div>

        {showHelp && (
          <div className="mb-4 rounded-xl border border-(--border-4) bg-(--bg-1) p-4">
            <p className="mb-2 text-xs text-(--text-muted)">
              Filters combine with AND. Repeat one to widen it —{" "}
              <code className="text-(--accent)">role:mod role:admin</code> matches either.
              Bare words search name, handle and bio; <code className="text-(--accent)">@handle</code>{" "}
              matches one exact username.
            </p>
            <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {SEARCH_HELP.map(([syntax, desc]) => (
                <div key={syntax} className="flex items-baseline gap-2 text-[11px]">
                  <code className="shrink-0 font-mono text-(--accent)">{syntax}</code>
                  <span className="text-(--text-muted)">{desc}</span>
                </div>
              ))}
            </div>
            {!token && (
              <p className="mt-3 text-[11px] text-(--text-muted)">
                Role and presence filters need you to be logged in.
              </p>
            )}
          </div>
        )}

        {unknown.length > 0 && (
          <p className="mb-4 text-[11px] text-amber-400">
            Ignored unknown filter{unknown.length === 1 ? "" : "s"}:{" "}
            {unknown.join(", ")}
          </p>
        )}

        {notice && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-(--border-4) bg-(--bg-1) px-4 py-2 text-xs text-(--text)">
            <span>{notice}</span>
            <button
              onClick={() => setNotice("")}
              aria-label="Dismiss"
              title="Dismiss"
              className="text-(--text-muted) hover:text-(--bright-text)"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {isAdmin && (
          <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-1) px-3 py-2">
            <span className="text-xs text-(--text-muted)">
              {selected.size > 0
                ? `${selected.size.toLocaleString()} selected`
                : "Select users to act on them in bulk"}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                onClick={() => void selectAll()}
                disabled={busy || total === 0}
                className="h-8 rounded-lg border border-(--border-4) px-3 text-xs text-(--text) transition-colors hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
              >
                Select all {total.toLocaleString()}
              </button>
              <button
                onClick={() => setSelected(new Set())}
                disabled={busy || selected.size === 0}
                className="h-8 rounded-lg border border-(--border-4) px-3 text-xs text-(--text) transition-colors hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
              >
                Clear
              </button>
              <button
                onClick={bulkCredits}
                disabled={busy || selected.size === 0}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-(--border-4) px-3 text-xs text-(--text) transition-colors hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
              >
                <Coins size={12} /> Credits
              </button>
              <button
                onClick={bulkTerminate}
                disabled={busy || selected.size === 0}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/40 px-3 text-xs text-rose-400 transition-colors hover:bg-rose-500/15 disabled:opacity-40"
              >
                <Trash2 size={12} /> Delete accounts
              </button>
            </div>
          </div>
        )}

        {/* Skeletons only when there is nothing to show yet: the cards already
            on screen stay up while the next search or page is on its way. */}
        {loading && members.length === 0 ? (
          <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        ) : problem ? (
          <div className="rounded-xl border border-(--border-4) bg-(--bg-1) p-10 text-center text-sm text-(--text-muted)">
            {problem}
          </div>
        ) : members.length === 0 ? (
          <div className="rounded-xl border border-dashed border-(--border-4) p-10 text-center">
            <p className="text-sm text-(--text)">
              {query ? "Nothing matches your search." : "No members yet."}
            </p>
            {query && (
              <button
                onClick={clearSearch}
                className="mt-3 text-xs text-(--accent) hover:underline"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {members.map((member) => (
                <MemberCard
                  key={member.id}
                  member={member}
                  online={member.online}
                  admin={isAdmin}
                  selected={selected.has(member.id)}
                  onOpen={() => navigate(`/profile/view/@${member.username}`)}
                  onToggleSelect={() => toggleSelect(member.id)}
                  onTerminate={() => void terminateOne(member)}
                />
              ))}
            </div>

            {totalPages > 1 && (
              <div className="mt-10 flex items-center justify-between">
                <p className="text-xs text-(--text-muted)">
                  Showing {pageStart + 1}-{pageEnd} of{" "}
                  {total.toLocaleString()}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1}
                    className="inline-flex items-center gap-1 h-9 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-(--bg-1) disabled:hover:text-(--text)"
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  <span className="text-xs text-(--text-muted) font-mono tabular-nums px-2">
                    {page} / {totalPages}
                  </span>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages}
                    className="inline-flex items-center gap-1 h-9 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-(--bg-1) disabled:hover:text-(--text)"
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
