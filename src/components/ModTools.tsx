import { mediaUrl } from "../lib/assetUrl";
import { copyText } from "../lib/clipboard";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  X,
  Flag,
  Users as UsersIcon,
  Search,
  Check,
  XCircle,
  Ban,
  Clock,
  AlertTriangle,
  Copy,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  Coins,
  Minus,
  Plus,
  Trash2,
  HelpCircle,
  Fingerprint,
  Filter,
  ScrollText,
  MessageSquareX,
  UserX,
  Shield,
  Sparkles,
  Radar,
  LogIn,
  MessagesSquare,
} from "lucide-react";
import DmFlagsTab from "./mod/DmFlagsTab";
import DmAccessCard, { PlayAccessCard } from "./mod/DmAccessCard";
import ConversationsTab from "./mod/ConversationsTab";
import { confirmDialog, promptDialog } from "../lib/dialog";
import {
  askAction,
  askBan,
  askDisclosure,
  askTimeout,
  offerAltBans,
  type Disclosure,
} from "../lib/modPrompts";
import { PERMISSIONS, can } from "../lib/permissions";
import { parseMemberQuery } from "../lib/memberQuery";
import { ME_REFRESHED, getModAccess } from "../lib/me";
import { describeBanUntil, formatMinutes, isBanActive, relTime } from "../lib/duration";
import { type Person, type SnapshotLine, personLabel, reportedLine } from "../lib/reports";
import type { Assistant } from "../lib/reportAssistant";
import AiUsageStats from "./AiUsageStats";
import FilterAttempts from "./FilterAttempts";
import ModLogs from "./ModLogs";
import ModRecord from "./ModRecord";
import ProfileCardFace, { type CardFaceProfile } from "./ProfileCardFace";
import ProfileModPanel from "./ProfileModPanel";
import ReportAssistant, { type AppliedReport } from "./ReportAssistant";
import ViewAsLog from "./ViewAsLog";
import { NAME } from "../lib/brand";
import { BTN_SECONDARY, btnDense } from "../lib/ui";

// Few staff can manage roles, so the editor stays out of the panel's chunk.
const RolesManager = lazy(() => import("./RolesManager"));
const RiskConsole = lazy(() => import("./risk/RiskConsole"));

type Tab =
  | "reports"
  | "appeals"
  | "bans"
  | "deletions"
  | "filter"
  | "members"
  | "audit"
  | "chat"
  | "credits"
  | "ai"
  | "roles"
  | "risk"
  | "signins"
  | "dmflags"
  | "conversations";

interface PanelAccess {
  audit: boolean;
  chat: boolean;
  /** Whether the viewer has a risk tier; older servers send nothing. */
  risk?: boolean;
  labels: Record<string, string>;
}

type FilterAction = "block" | "censor" | "flag";
type FilterMatch = "auto" | "word" | "anywhere";

interface FilterWord {
  word: string;
  /** null defers to the site-wide default action. */
  action: FilterAction | null;
  match: FilterMatch;
  addedBy: string | null;
  createdAt: string;
}

interface FilterSettings {
  enabled: boolean;
  action: FilterAction;
  message: string | null;
  automod: boolean;
}

const FILTER_ACTION_LABELS: Record<FilterAction, string> = {
  block: "Refuse the message",
  censor: "Star the word out",
  flag: "Allow, but tell staff",
};

const FILTER_MATCH_LABELS: Record<FilterMatch, string> = {
  auto: "Auto",
  word: "Whole word",
  anywhere: "Anywhere",
};

interface PendingDeletion {
  userId: string;
  username: string;
  display: string;
  pfp: string;
  requestedAt: string;
  dueAt: string;
  votes: number;
  voters: string[];
  /** Whether the viewer has already voted to keep it. */
  voted: boolean;
}

// Past due means the next 10-minute sweep takes it.
function deletionLeft(dueAt: string): string {
  const left = new Date(dueAt).getTime() - Date.now();
  return left > 0 ? `Deletes in ${formatMinutes(left / 60_000)}` : "Deleting shortly";
}

interface BannedAccount {
  id: string;
  username: string;
  display: string;
  pfp: string;
  until: string | null;
  permanent: boolean;
  reason: string | null;
  deviceBanned: boolean;
}

interface BannedDevice {
  id: string;
  /** A masked ref below the owner, who alone sees the key. */
  fingerprint: string;
  reason: string | null;
  bannedBy: string | null;
  createdAt: string;
  /** Null is permanent. */
  expiresAt: string | null;
  usernames: string[];
}

interface Appeal {
  id: string;
  username: string | null;
  email: string | null;
  ip: string;
  fingerprint: string | null;
  message: string;
  status: "pending" | "approved" | "rejected";
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  /** Set when this appeals one of CherriBot's infractions instead of a ban. */
  warningId: string | null;
  infractionReason: string | null;
  /** What the ban said when they appealed. */
  banReason: string | null;
}

interface Report {
  id: string;
  messageId: number;
  reporterId: string;
  reason: string;
  status: "pending" | "resolved" | "dismissed";
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  conversationId: string | null;
  reporter: Person | null;
  /** Their dismissed reports against the filing limit, and whether it is reached. */
  reporterDismissed: number;
  reporterBlocked: boolean;
  reported: Person | null;
  snapshot: SnapshotLine[];
  messageDeleted: boolean;
  message: {
    id: number;
    content: string;
    username: string;
    fromUserId: string;
    room: string | null;
  } | null;
  category: string;
  assistant: Assistant | null;
}

interface Member {
  id: string;
  username: string;
  display: string;
  pfp: string;
  badges: string;
  bio?: string | null;
  online?: boolean;
  /** Active chat ban, if any; 9999-12-31 means permanent. */
  bannedUntil?: string | null;
  banReason?: string | null;
}

interface WalletRow {
  id: string;
  username: string;
  display: string;
  pfp: string;
  coins: number;
}

interface LedgerRow {
  cursor: number;
  userId: string;
  username: string | null;
  delta: number;
  reason: string;
  label: string;
  createdAt: string;
}

// Mirrors LEDGER_TYPES on /api/mod/ledger.
const LEDGER_TYPES: Array<[string, string]> = [
  ["all", "All but chat earnings and casino"],
  ["purchases", "Purchases"],
  ["gifts", "Gifts"],
  ["staff", "Staff grants and refunds"],
  ["earnings", "Chat and achievement earnings"],
  ["casino", "Casino bets and payouts"],
  ["play", "Playables stakes, winnings and prizes"],
];

const MEMBERS_PAGE_SIZE = 50;
const WALLETS_PAGE_SIZE = 50;

// Matches MAX_BULK in server/routes/moderation.ts — bigger selections are
// split across several requests.
const BULK_CHUNK = 200;

const SEARCH_HELP: [string, string][] = [
  ["role:mod", "Holds a role whose name contains \"mod\""],
  ["role:\"junior mod\"", "Quote values containing spaces"],
  ["has:role / no:role", "Has any role at all, or none"],
  ["badge:plus", "Badge on the user or one of their roles"],
  ["is:plus / is:free", `${NAME} Plus entitlement`],
  ["is:online / is:offline", "Current presence"],
  ["has:bio / no:bio", "Wrote a bio, or didn't"],
  ["after:2025-01-01", "Joined after a date"],
  ["before:2025-06-01", "Joined before a date"],
];

// Preset grant sizes, so the common "hand someone a starter stack" case is one
// click instead of a typed number.
const QUICK_GRANTS = [50, 100, 500, 1000] as const;

interface Props {
  authHeaders: Record<string, string>;
  myPerms: number;
  meId: string | null;
  onClose: () => void;
  onJumpToMessage?: (room: string, messageId: number) => void;
  onOpenProfile?: (username: string) => void;
  /** "page" fills the cherri://mod tab instead of floating over chat. */
  variant?: "modal" | "page";
  /** Opens straight onto this member's card (cherri://mod?u=name). */
  initialUser?: string;
}

export default function ModTools({
  authHeaders,
  myPerms,
  meId,
  onClose,
  onJumpToMessage,
  onOpenProfile,
  variant = "modal",
  initialUser,
}: Props) {
  const canReports = can(myPerms, PERMISSIONS.MANAGE_REPORTS);
  const canMute = can(myPerms, PERMISSIONS.MUTE_MEMBERS);
  const canBan = can(myPerms, PERMISSIONS.BAN_MEMBERS);
  const canDeviceBans = can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS);
  const canKick = can(myPerms, PERMISSIONS.KICK_MEMBERS);
  const canWarn = can(myPerms, PERMISSIONS.WARN_MEMBERS);
  const canDelete = can(myPerms, PERMISSIONS.MANAGE_MESSAGES);
  const canPurge = can(myPerms, PERMISSIONS.PURGE_MESSAGES);
  const canManageAccounts = can(myPerms, PERMISSIONS.MANAGE_ACCOUNTS);
  const canFilter = can(myPerms, PERMISSIONS.MANAGE_FILTER);
  const canRoles = can(myPerms, PERMISSIONS.MANAGE_ROLES);
  // Balances and the ledger are readable by Admin+ (MANAGE_PROFILES);
  // changing a balance is owner-only, matching the server's `owner: true`
  // gate on /api/mod/coins/adjust.
  const isOwner = can(myPerms, PERMISSIONS.ADMINISTRATOR);
  const canSeeCredits = can(myPerms, PERMISSIONS.MANAGE_PROFILES);
  // Mirrors the server gate on /api/mod/members.
  const canSearch = canKick || canWarn || canMute || canBan;
  const page = variant === "page";

  const [tab, setTab] = useState<Tab>(
    canReports ? "reports" : canBan ? "appeals" : canSearch ? "members" : "audit",
  );
  // Log tabs follow the log channels' view access, which only the server knows.
  const [access, setAccess] = useState<PanelAccess | null>(null);
  const [cardUser, setCardUser] = useState<string | null>(initialUser || null);
  // Names open the card over the list in both variants. Chat's profile card
  // can only show by closing this panel, which drops the tab, filter, scroll
  // position and loaded reports, so it is one explicit button on the card.
  const openUser = setCardUser;
  // Held here and not in the card, which is remounted per person: a typed
  // timeout length carries over to the next one, as it does in chat.
  const [modMuteLength, setModMuteLength] = useState("");
  const [reports, setReports] = useState<Report[]>([]);
  const [reportFilter, setReportFilter] = useState<"pending" | "past">("pending");
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [bannedAccounts, setBannedAccounts] = useState<BannedAccount[]>([]);
  const [bannedDevices, setBannedDevices] = useState<BannedDevice[]>([]);
  // Its own box: the shared `search` carries over from the Members tab.
  const [banSearch, setBanSearch] = useState("");
  const [shownBans, shownDevices] = useMemo(() => {
    // Every typed word has to appear somewhere; "@mod" matches "mod".
    const words = banSearch.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/^@/, ""));
    const hit = (...fields: (string | null | undefined)[]) => {
      const hay = fields.filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    return [
      bannedAccounts.filter((b) =>
        hit(b.username, b.display, b.reason, b.permanent ? "permanent" : "temporary"),
      ),
      bannedDevices.filter((d) => hit(...d.usernames, d.reason, d.bannedBy, d.fingerprint)),
    ] as const;
  }, [banSearch, bannedAccounts, bannedDevices]);
  const [deletions, setDeletions] = useState<PendingDeletion[]>([]);
  const [denyVotesRequired, setDenyVotesRequired] = useState(2);
  const [filterWords, setFilterWords] = useState<FilterWord[]>([]);
  // Report handlers get a read-only copy of the list, folded away by default.
  const [showFilterWords, setShowFilterWords] = useState(false);
  const [filterSettings, setFilterSettings] = useState<FilterSettings>({
    enabled: true,
    action: "block",
    message: null,
    automod: true,
  });
  const [filterMessageDraft, setFilterMessageDraft] = useState("");
  const [newFilterWord, setNewFilterWord] = useState("");
  const [newFilterAction, setNewFilterAction] = useState<FilterAction | "default">("default");
  const [newFilterMatch, setNewFilterMatch] = useState<FilterMatch>("auto");
  const [appealFilter, setAppealFilter] = useState<"pending" | "all">("pending");
  const [members, setMembers] = useState<Member[]>([]);
  const [membersTotal, setMembersTotal] = useState(0);
  const [membersPage, setMembersPage] = useState(1);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [walletsTotal, setWalletsTotal] = useState(0);
  const [walletsPage, setWalletsPage] = useState(1);
  const [creditsView, setCreditsView] = useState<"balances" | "ledger">("balances");
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [ledgerCursor, setLedgerCursor] = useState<number | null>(null);
  const [ledgerType, setLedgerType] = useState("all");
  // Set from a balance row's history button; wins over the search box.
  const [ledgerUser, setLedgerUser] = useState<{ id: string; username: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  // The members tab understands `role:`/`is:`/`before:` style filters. Parsing
  // happens here and travels to the server as structured params, because the
  // list is server-paginated — there is no full copy on the client to filter.
  const memberFilters = useMemo(
    () => parseMemberQuery(debouncedSearch),
    [debouncedSearch],
  );

  // Debounce the search input so we don't refetch on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  // Reset to page 1 when the query changes.
  useEffect(() => {
    setMembersPage(1);
    setWalletsPage(1);
  }, [debouncedSearch]);

  const loadReports = useCallback(async () => {
    if (!canReports) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/mod/reports?status=${reportFilter}`, { headers: authHeaders });
      if (!res.ok) throw new Error("Failed to load reports");
      setReports(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load reports");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canReports, reportFilter]);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({
        page: String(membersPage),
        limit: String(MEMBERS_PAGE_SIZE),
      });
      const f = memberFilters;
      // One q per word, ANDed server-side. Joining them into a single q made
      // the server ask for one contiguous substring, so "new name" found
      // nobody called "New Display Name" even though the members page — whose
      // search (server/lib/memberQuery.ts) ANDs each word — matched them fine.
      for (const word of f.text) params.append("q", word);
      for (const handle of f.exact) params.append("handle", handle);
      if (f.roles.length) params.set("role", f.roles.join(","));
      if (f.badges.length) params.set("badge", f.badges.join(","));
      if (f.online !== undefined) params.set("online", f.online ? "1" : "0");
      if (f.plus !== undefined) params.set("plus", f.plus ? "1" : "0");
      if (f.hasRole !== undefined) params.set("hasRole", f.hasRole ? "1" : "0");
      if (f.hasBio !== undefined) params.set("hasBio", f.hasBio ? "1" : "0");
      if (f.after !== undefined) params.set("after", new Date(f.after).toISOString());
      if (f.before !== undefined) params.set("before", new Date(f.before).toISOString());
      const res = await fetch(`/api/mod/members?${params}`, {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error("Failed to load members");
      const data = (await res.json()) as { items: Member[]; total: number };
      setMembers(data.items);
      setMembersTotal(data.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load members");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, membersPage, memberFilters]);

  const loadAppeals = useCallback(async () => {
    if (!canBan) return;
    setLoading(true);
    setError("");
    try {
      const qs = appealFilter === "pending" ? "?status=pending" : "?status=all";
      const res = await fetch(`/api/mod/appeals${qs}`, { headers: authHeaders });
      if (!res.ok) throw new Error("Failed to load appeals");
      setAppeals(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load appeals");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canBan, appealFilter]);

  const loadBans = useCallback(async () => {
    if (!canBan) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/mod/bans", { headers: authHeaders });
      if (!res.ok) throw new Error("Failed to load bans");
      const data = (await res.json()) as {
        accounts: BannedAccount[];
        devices: BannedDevice[];
      };
      setBannedAccounts(data.accounts);
      setBannedDevices(data.devices);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load bans");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canBan]);

  // quiet: a live refresh shouldn't flash the list away behind "Loading…".
  const loadDeletions = useCallback(
    async (quiet = false) => {
      if (!canBan && !canManageAccounts) return;
      if (!quiet) setLoading(true);
      setError("");
      try {
        const res = await fetch("/api/mod/deletions", { headers: authHeaders });
        if (!res.ok) throw new Error("Failed to load deletions");
        const data = (await res.json()) as {
          deletions: PendingDeletion[];
          denyVotesRequired: number;
        };
        setDeletions(data.deletions);
        setDenyVotesRequired(data.denyVotesRequired);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load deletions");
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [authHeaders, canBan, canManageAccounts],
  );

  const loadFilter = useCallback(async () => {
    if (!canFilter && !canReports) return;
    setLoading(true);
    setError("");
    try {
      // The settings are MANAGE_FILTER only; report handlers just read the list.
      const [res, status] = await Promise.all([
        fetch("/api/mod/filter", { headers: authHeaders }),
        canFilter ? fetch("/api/mod/filter/settings", { headers: authHeaders }) : null,
      ]);
      if (!res.ok || (status && !status.ok)) throw new Error("Failed to load the word filter");
      setFilterWords(await res.json());
      if (status) {
        const settings = (await status.json()) as FilterSettings;
        setFilterSettings(settings);
        setFilterMessageDraft(settings.message ?? "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the word filter");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canFilter, canReports]);

  const saveFilterSettings = async (patch: Partial<FilterSettings>) => {
    setError("");
    try {
      const res = await fetch("/api/mod/filter/settings", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      const settings = (await res.json()) as FilterSettings;
      setFilterSettings(settings);
      setFilterMessageDraft(settings.message ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update the word filter.");
    }
  };

  const addFilterWord = async () => {
    const word = newFilterWord.trim();
    if (!word) return;
    setError("");
    try {
      const res = await fetch("/api/mod/filter", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ word, action: newFilterAction, match: newFilterMatch }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      setNewFilterWord("");
      await loadFilter();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add the word.");
    }
  };

  const updateFilterWord = async (
    word: string,
    patch: { action?: FilterAction | "default"; match?: FilterMatch },
  ) => {
    setError("");
    try {
      const res = await fetch(`/api/mod/filter/${encodeURIComponent(word)}`, {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      setFilterWords((prev) =>
        prev.map((w) =>
          w.word === word
            ? {
                ...w,
                action:
                  patch.action === undefined
                    ? w.action
                    : patch.action === "default"
                      ? null
                      : patch.action,
                match: patch.match ?? w.match,
              }
            : w,
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update the word.");
    }
  };

  const removeFilterWord = async (word: string) => {
    setError("");
    try {
      const res = await fetch(`/api/mod/filter/${encodeURIComponent(word)}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      await loadFilter();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to remove the word.");
    }
  };

  const loadWallets = useCallback(async () => {
    if (!canSeeCredits) return;
    setLoading(true);
    setError("");
    // A reload means the last adjustment's confirmation is stale.
    setNotice("");
    try {
      const params = new URLSearchParams({
        page: String(walletsPage),
        limit: String(WALLETS_PAGE_SIZE),
      });
      if (debouncedSearch) params.set("q", debouncedSearch);
      const res = await fetch(`/api/mod/coins?${params}`, { headers: authHeaders });
      if (!res.ok) throw new Error("Failed to load balances");
      const data = (await res.json()) as { items: WalletRow[]; total: number };
      setWallets(data.items);
      setWalletsTotal(data.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load balances");
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canSeeCredits, walletsPage, debouncedSearch]);

  // `before` appends the next page; without it the list starts over.
  const loadLedger = useCallback(
    async (before?: number) => {
      if (!canSeeCredits) return;
      if (!before) setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ type: ledgerType });
        if (ledgerUser) params.set("userId", ledgerUser.id);
        else if (debouncedSearch) params.set("q", debouncedSearch);
        if (before) params.set("before", String(before));
        const res = await fetch(`/api/mod/ledger?${params}`, { headers: authHeaders });
        if (!res.ok) throw new Error("Failed to load transactions");
        const data = (await res.json()) as { rows: LedgerRow[]; nextCursor: number | null };
        setLedger((prev) => (before ? [...prev, ...data.rows] : data.rows));
        setLedgerCursor(data.nextCursor);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load transactions");
      } finally {
        setLoading(false);
      }
    },
    [authHeaders, canSeeCredits, ledgerType, ledgerUser, debouncedSearch],
  );

  useEffect(() => {
    if (tab === "reports") void loadReports();
    else if (tab === "appeals") void loadAppeals();
    else if (tab === "bans") void loadBans();
    else if (tab === "deletions") void loadDeletions();
    else if (tab === "filter") void loadFilter();
    else if (tab === "credits") void (creditsView === "ledger" ? loadLedger() : loadWallets());
    else if (tab === "members") void loadMembers();
  }, [
    tab,
    creditsView,
    loadReports,
    loadAppeals,
    loadBans,
    loadDeletions,
    loadFilter,
    loadMembers,
    loadWallets,
    loadLedger,
  ]);

  useEffect(() => {
    let stale = false;
    const load = () => {
      getModAccess()
        .then((data) => {
          if (stale || !data) return;
          setAccess(data);
          // Log-only staff (e.g. a role that can just read #logs) land on a tab
          // they can actually open.
          if (!canReports && !canBan && !canSearch && !data.audit && data.chat) setTab("chat");
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
    // authHeaders is not read here: a different token is a different cached answer.
  }, [authHeaders, canReports, canBan, canSearch]);

  // ActivityReporter's notify socket relays the server's push, so the list
  // follows other staff's votes without a second socket.
  useEffect(() => {
    if (tab !== "deletions") return;
    const refresh = () => void loadDeletions(true);
    window.addEventListener("cherri:account-deletions", refresh);
    return () => window.removeEventListener("cherri:account-deletions", refresh);
  }, [tab, loadDeletions]);

  // The card goes first, then the panel. Bubble phase, so a dialog open on
  // top (capture, in DialogHost) takes the key instead. Not on the page: a
  // hidden shell tab keeps running and would act on a key meant for another.
  useEffect(() => {
    if (page) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (cardUser) setCardUser(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page, cardUser, onClose]);

  const reviewDeletion = async (d: PendingDeletion, action: "approve" | "deny-vote") => {
    const ok = await confirmDialog(
      action === "approve"
        ? {
            title: `Delete @${d.username} now?`,
            message: "This deletes the account right away instead of waiting out the 7 days. It can't be undone.",
            confirmText: "Delete now",
            danger: true,
          }
        : {
            title: `Keep @${d.username}'s account?`,
            message: `Your vote counts toward cancelling this deletion. It takes ${denyVotesRequired} staff votes, or one from a manager. Once cancelled, they can sign in again.`,
            confirmText: "Deny deletion",
            danger: true,
          },
    );
    if (!ok) return;
    setError("");
    try {
      const res = await fetch(`/api/mod/deletions/${encodeURIComponent(d.userId)}/${action}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      await loadDeletions(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Review failed.");
    }
  };

  const unbanAccount = async (b: BannedAccount) => {
    const ok = await confirmDialog({
      title: `Unban @${b.username}?`,
      message: "This lifts their chat ban, any timeout, and the ban on their device.",
      confirmText: "Unban",
    });
    if (!ok) return;
    setError("");
    try {
      const res = await fetch("/api/mod/unban", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: b.id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      await loadBans();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unban failed.");
    }
  };

  // One click for a whole pending queue. Reports are only resolved (not
  // dismissed: that counts against the reporter) and child-safety ones are
  // left; appeals are only rejected, since approving one is an unban.
  const bulkQueue = async (queue: "reports" | "appeals") => {
    const isReports = queue === "reports";
    const ok = await confirmDialog({
      title: isReports ? "Resolve every pending report?" : "Reject every pending appeal?",
      message: isReports
        ? "Closes all pending reports as resolved. Child-safety reports stay open for a person to read."
        : "Rejects every pending appeal without unbanning anyone. This can't be undone.",
      confirmText: isReports ? "Resolve all" : "Reject all",
      danger: !isReports,
    });
    if (!ok) return;
    setError("");
    try {
      const res = await fetch(`/api/mod/${queue}/${isReports ? "resolve-all" : "reject-all"}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed");
      await (isReports ? loadReports() : loadAppeals());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't clear the queue.");
    }
  };

  const resetReporter = async (userId: string) => {
    const ok = await confirmDialog({
      title: "Let them report again?",
      message:
        "They hit the limit of dismissed reports and can't file more. Their dismissed reports stay on record; only ones dismissed from now on count.",
      confirmText: "Reset",
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/mod/reporters/${encodeURIComponent(userId)}/reset`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed");
      await loadReports();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reset that.");
    }
  };

  const unbanDevice = async (d: BannedDevice) => {
    const ok = await confirmDialog({
      title: "Lift device ban?",
      message: d.usernames.length
        ? `Accounts last seen on this device: ${d.usernames.map((u) => `@${u}`).join(", ")}. Their account bans stay.`
        : "No account is currently tied to this device.",
      confirmText: "Lift ban",
    });
    if (!ok) return;
    setError("");
    try {
      const res = await fetch(`/api/mod/hw-ban/id/${encodeURIComponent(d.id)}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      await loadBans();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to lift the device ban.");
    }
  };

  const resolveAppeal = async (id: string, action: "approve" | "reject") => {
    if (action === "approve") {
      const ok = await confirmDialog({
        title: "Approve appeal?",
        message: appeals.find((a) => a.id === id)?.warningId
          ? "This excuses CherriBot's infraction and lifts any timeout it set."
          : "This lifts the matching device ban and clears the user's chat ban.",
        confirmText: "Approve",
        cancelText: "Cancel",
      });
      if (!ok) return;
    }
    try {
      const res = await fetch(`/api/mod/appeals/${id}/${action}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error("Failed");
      setAppeals((prev) =>
        prev.map((a) =>
          a.id === id
            ? {
                ...a,
                status: action === "approve" ? "approved" : "rejected",
                reviewedAt: new Date().toISOString(),
              }
            : a,
        ),
      );
    } catch {
      setError("Failed to update appeal.");
    }
  };

  const assistPerms = useMemo(
    () => ({ warn: canWarn, mute: canMute, ban: canBan, deleteMessages: canDelete }),
    [canWarn, canMute, canBan, canDelete],
  );
  const pendingReportIds = useMemo(
    () => new Set(reports.filter((r) => r.status === "pending").map((r) => r.id)),
    [reports],
  );
  // Mapped, not filtered like resolveReport: the card stays until Refresh so
  // the staff member can see what Apply did.
  const markApplied = useCallback((applied: AppliedReport[]) => {
    const byId = new Map(applied.map((a) => [a.id, a]));
    setReports((prev) =>
      prev.map((r) => {
        const a = byId.get(r.id);
        return a ? { ...r, status: a.status, resolvedBy: a.resolvedBy, resolvedAt: a.resolvedAt } : r;
      }),
    );
  }, []);

  const resolveReport = async (id: string, action: "resolve" | "dismiss") => {
    try {
      const res = await fetch(`/api/mod/reports/${id}/${action}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error("Failed");
      // Only pending cards have these buttons; the report now belongs to Past.
      setReports((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setError("Failed to update report.");
    }
  };

  const modAction = async (
    m: Member,
    kind: "mute" | "unmute" | "ban" | "unban" | "kick" | "warn",
  ) => {
    if (m.id === meId && !isOwner) return;
    // The endpoint is /mute, but staff only ever read "timeout".
    const label =
      kind === "mute" ? "Timeout" : kind === "unmute" ? "Remove timeout" : kind[0].toUpperCase() + kind.slice(1);
    let reason = "";
    let minutes: number | null = null;
    let days: number | null = null;
    let noAppeal = false;
    let deleteHours: number | undefined;
    let show: Disclosure | null;
    // One form per action, so backing out never throws away an earlier answer.
    if (kind === "ban") {
      const choice = await askBan(m.username, isOwner, canPurge);
      if (!choice) return;
      days = choice.days ?? null;
      reason = choice.reason;
      noAppeal = choice.noAppeal;
      deleteHours = choice.deleteHours;
      show = choice.show ?? null;
    } else if (kind === "mute") {
      const choice = await askTimeout(m.username, isOwner, canPurge);
      if (!choice) return;
      ({ minutes, reason, show, deleteHours } = choice);
    } else if (kind === "kick" || kind === "warn") {
      const choice = await askAction({ title: `${label} ${m.username}`, confirmText: label, owner: isOwner });
      if (!choice) return;
      ({ reason, show } = choice);
    } else if (kind === "unban") {
      show = await askDisclosure({
        owner: isOwner,
        title: `Unban ${m.username}?`,
        message: "This lifts their chat ban and any timeout.",
        confirmText: "Unban",
        confirm: true,
      });
    } else {
      // Zero lifts the timeout; there's nothing to give a reason for.
      minutes = 0;
      show = await askDisclosure({
        owner: isOwner,
        title: `Remove ${m.username}'s timeout`,
        confirmText: label,
      });
    }
    if (!show) return;

    try {
      const body: Record<string, unknown> = { userId: m.id, ...show };
      if (reason) body.reason = reason;
      if (minutes != null) body.minutes = minutes;
      if (days) body.days = days;
      if (noAppeal) body.noAppeal = true;
      if (deleteHours) body.deleteHours = deleteHours;
      const res = await fetch(`/api/mod/${kind === "unmute" ? "mute" : kind}`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed");
      }
      const data = await res.json().catch(() => ({}));
      if (data.deleteNote) setNotice(data.deleteNote);
      else if (data.deletedMessages) setNotice(`Deleted ${data.deletedMessages} of @${m.username}'s messages.`);
      if (kind === "ban" && reason) {
        await offerAltBans(
          m.username,
          { days: days ?? undefined, reason, noAppeal, show },
          data.altSuggestions,
          authHeaders,
        );
      }
      // The row's ban state comes from the server, so re-read it rather
      // than guessing; otherwise the button kept offering "Ban" on someone
      // who was just banned.
      if (kind === "ban" || kind === "unban") await loadMembers();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    }
  };

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const terminateOne = useCallback(
    async (m: Member) => {
      if (m.id === meId) return;
      const ok = await confirmDialog({
        title: `Delete @${m.username}'s account`,
        message:
          "This permanently deletes the account. Their messages stay, attributed to a placeholder. This can't be undone.",
        confirmText: "Delete account",
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      setError("");
      try {
        const res = await fetch("/api/mod/terminate", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: m.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Failed");
        setMembers((prev) => prev.filter((x) => x.id !== m.id));
        setMembersTotal((n) => Math.max(0, n - 1));
        setSelected((prev) => {
          if (!prev.has(m.id)) return prev;
          const next = new Set(prev);
          next.delete(m.id);
          return next;
        });
        setNotice(`Deleted @${m.username}'s account.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to delete the account.");
      }
      setBusy(false);
    },
    [authHeaders, meId],
  );

  // POSTs one batch per BULK_CHUNK ids and sums the counter the route reports,
  // so a selection larger than the server's cap still goes through.
  const runBulk = useCallback(
    async (url: string, ids: string[], extra: Record<string, unknown>, countKey: string) => {
      let count = 0;
      for (let i = 0; i < ids.length; i += BULK_CHUNK) {
        const res = await fetch(url, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userIds: ids.slice(i, i + BULK_CHUNK), ...extra }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok)
          return { count, error: (data.error as string) || `Request failed (${res.status})` };
        count += Number(data[countKey] ?? 0);
      }
      return { count, error: undefined as string | undefined };
    },
    [authHeaders],
  );

  const bulkTerminate = useCallback(async () => {
    const ids = [...selected];
    if (!ids.length) return;
    const ok = await confirmDialog({
      title: `Delete ${ids.length} account${ids.length === 1 ? "" : "s"}`,
      message:
        "This permanently deletes every selected account. Their messages stay, attributed to a placeholder. This can't be undone.",
      confirmText: `Delete ${ids.length}`,
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { count, error: err } = await runBulk(
      "/api/mod/bulk/terminate",
      ids,
      {},
      "terminated",
    );
    if (count) {
      const gone = new Set(ids);
      setMembers((prev) => prev.filter((m) => !gone.has(m.id)));
      setMembersTotal((n) => Math.max(0, n - count));
      setSelected(new Set());
    }
    if (err) setError(`${err} (${count} deleted before it stopped)`);
    else setNotice(`Deleted ${count} account${count === 1 ? "" : "s"}.`);
    setBusy(false);
  }, [selected, runBulk]);

  const bulkCredits = useCallback(async () => {
    const ids = [...selected];
    if (!ids.length) return;
    const raw = await promptDialog({
      title: "Adjust credits",
      message: `Credits for each of the ${ids.length} selected user${ids.length === 1 ? "" : "s"}. Negative takes credits away.`,
      placeholder: "e.g. 500",
      confirmText: "Apply",
    });
    if (raw == null) return;
    const amount = Math.trunc(Number(raw));
    if (!Number.isFinite(amount) || amount === 0) {
      setError("Enter a non-zero whole number.");
      return;
    }
    const note = await promptDialog({
      title: `${amount > 0 ? "Give" : "Take"} ${Math.abs(amount).toLocaleString()} credits`,
      message: "Note for the ledger (optional):",
    });
    if (note == null) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { count, error: err } = await runBulk(
      "/api/mod/bulk/coins",
      ids,
      { amount, note: note || undefined },
      "changed",
    );
    if (err) setError(`${err} (${count} updated before it stopped)`);
    else
      setNotice(
        `${amount > 0 ? "Gave" : "Took"} ${Math.abs(amount).toLocaleString()} credits ${
          amount > 0 ? "to" : "from"
        } ${count} user${count === 1 ? "" : "s"}.`,
      );
    setBusy(false);
  }, [selected, runBulk]);

  // Posts a signed adjustment. `amount` comes either from a quick-grant button
  // or from the prompt; both paths land here so the optimistic update and the
  // clamp handling live in one place.
  const adjustCredits = useCallback(
    async (row: WalletRow, amount: number, note?: string) => {
      setError("");
      setNotice("");
      try {
        const res = await fetch("/api/mod/coins/adjust", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: row.id, amount, note }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          applied?: number;
          clamped?: boolean;
          coins?: number;
        };
        if (!res.ok) throw new Error(data.error || "Failed");
        const applied = data.applied ?? amount;
        setWallets((prev) =>
          prev.map((w) => (w.id === row.id ? { ...w, coins: data.coins ?? w.coins + applied } : w)),
        );
        setNotice(
          `${applied > 0 ? "Gave" : "Took"} ${Math.abs(applied).toLocaleString()} credit${
            Math.abs(applied) === 1 ? "" : "s"
          } ${applied > 0 ? "to" : "from"} @${row.username}${
            data.clamped ? " (capped at their balance)" : ""
          }.`,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Adjustment failed.");
      }
    },
    [authHeaders],
  );

  const promptAdjust = async (row: WalletRow, sign: 1 | -1) => {
    const verb = sign > 0 ? "Give" : "Take";
    const amountStr = await promptDialog({
      title: `${verb} credits — @${row.username}`,
      message: `Balance: ${row.coins.toLocaleString()}. How many credits?`,
      placeholder: "100",
    });
    if (amountStr == null) return;
    const amount = Math.trunc(Number(amountStr));
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Enter a positive number of credits.");
      return;
    }
    const note = await promptDialog({
      title: `${verb} ${amount.toLocaleString()} credits`,
      message: "Note for the ledger (optional):",
    });
    if (note == null) return;
    await adjustCredits(row, sign * amount, note || undefined);
  };

  const totalPages = Math.max(1, Math.ceil(membersTotal / MEMBERS_PAGE_SIZE));
  const walletPages = Math.max(1, Math.ceil(walletsTotal / WALLETS_PAGE_SIZE));

  return (
    <motion.div
      className={page ? "relative flex h-full" : "fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={page ? undefined : onClose}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ scale: 0.95, y: 12, opacity: 0 }}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        exit={{ scale: 0.95, y: 12, opacity: 0 }}
        transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
        className={page
          ? "relative flex h-full w-full flex-col overflow-hidden bg-(--bg-1)"
          : "relative flex h-[80vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"}
      >
        <div className="flex items-start justify-between gap-2 border-b border-(--border-4) px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-1 whitespace-nowrap max-sm:flex-nowrap max-sm:overflow-x-auto scrollbar-none">
            {canReports && (
              <button
                type="button"
                onClick={() => setTab("reports")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "reports"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Flag size={14} /> Reports
              </button>
            )}
            {canBan && (
              <button
                type="button"
                onClick={() => setTab("appeals")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "appeals"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <ShieldAlert size={14} /> Appeals
              </button>
            )}
            {canBan && (
              <button
                type="button"
                onClick={() => setTab("bans")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "bans"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Ban size={14} /> Bans
              </button>
            )}
            {(canBan || canManageAccounts) && (
              <button
                type="button"
                onClick={() => setTab("deletions")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "deletions"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <UserX size={14} /> Deletions
              </button>
            )}
            {(canFilter || canReports) && (
              <button
                type="button"
                onClick={() => setTab("filter")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "filter"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Filter size={14} /> Filter
              </button>
            )}
            {canSearch && (
              <button
                type="button"
                onClick={() => setTab("members")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "members"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <UsersIcon size={14} /> All members
              </button>
            )}
            {access?.audit && (
              <button
                type="button"
                onClick={() => setTab("audit")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "audit"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <ScrollText size={14} /> Audit log
              </button>
            )}
            {access?.chat && (
              <button
                type="button"
                onClick={() => setTab("chat")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "chat"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <MessageSquareX size={14} /> Message log
              </button>
            )}
            {canSeeCredits && (
              <button
                type="button"
                onClick={() => setTab("credits")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "credits"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Coins size={14} /> Credits
              </button>
            )}
            {canSeeCredits && (
              <button
                type="button"
                onClick={() => setTab("ai")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "ai"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Sparkles size={14} /> AI usage
              </button>
            )}
            {canRoles && (
              <button
                type="button"
                onClick={() => setTab("roles")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "roles"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Shield size={14} /> Roles
              </button>
            )}
            {access?.risk && (
              <button
                type="button"
                onClick={() => setTab("risk")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "risk"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Radar size={14} /> Risk
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                onClick={() => setTab("signins")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "signins"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <LogIn size={14} /> Sign-ins
              </button>
            )}
            {can(myPerms, PERMISSIONS.VIEW_DM_FLAGS) && (
              <button
                type="button"
                onClick={() => setTab("dmflags")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "dmflags"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <Flag size={14} /> DM flags
              </button>
            )}
            {can(myPerms, PERMISSIONS.VIEW_CONVERSATIONS) && (
              <button
                type="button"
                onClick={() => setTab("conversations")}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
                  tab === "conversations"
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                }`}
              >
                <MessagesSquare size={14} /> Conversations
              </button>
            )}
          </div>
          {!page && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {tab === "reports" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-(--border-4) px-4 py-2">
              <div className="flex items-center gap-1">
                {(["pending", "past"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setReportFilter(f)}
                    className={`rounded-lg px-2.5 py-1 text-xs ${
                      reportFilter === f
                        ? "bg-(--bg-3) text-(--bright-text)"
                        : "text-(--text-muted) hover:bg-(--bg-2)"
                    }`}
                  >
                    {f === "pending" ? "Pending" : "Past"}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-3">
                {reportFilter === "pending" && reports.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void bulkQueue("reports")}
                    className="text-xs text-(--text-muted) hover:text-(--bright-text)"
                  >
                    Resolve all
                  </button>
                )}
                <button
                  type="button"
                  onClick={loadReports}
                  className="text-xs text-(--text-muted) hover:text-(--bright-text)"
                >
                  Refresh
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : error ? (
                <p className="p-4 text-center text-xs text-rose-400">{error}</p>
              ) : reports.length === 0 ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">
                  {reportFilter === "pending" ? "No reports pending." : "No past reports."}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {reports.map((r) => (
                    <li
                      key={r.id}
                      className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-(--text-muted)">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                r.status === "pending"
                                  ? "bg-amber-500/20 text-amber-400"
                                  : r.status === "resolved"
                                    ? "bg-emerald-500/20 text-emerald-400"
                                    : "bg-(--bg-3) text-(--text-muted)"
                              }`}
                            >
                              {r.status}
                            </span>
                            <span>{relTime(r.createdAt)} ago</span>
                            <span>·</span>
                            <span>
                              by{" "}
                              <button
                                type="button"
                                onClick={() =>
                                  r.reporter && openUser(r.reporter.username)
                                }
                                className="hover:text-(--bright-text)"
                              >
                                {r.reporter
                                  ? personLabel(r.reporter)
                                  : `@${r.reporterId.slice(0, 8)}`}
                              </button>
                              {r.reporterDismissed > 0 && (
                                <span title="Dismissed reports from this person count toward a limit of 10, after which they can't file more.">
                                  {" "}
                                  ({r.reporterDismissed} dismissed)
                                </span>
                              )}
                            </span>
                            {r.reporterBlocked && (
                              <button
                                type="button"
                                onClick={() => void resetReporter(r.reporterId)}
                                className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)"
                                title="They can't file reports. Clear their dismissed count so they can again."
                              >
                                Can't report · Reset
                              </button>
                            )}
                            {r.status !== "pending" && r.resolvedAt && (
                              <>
                                <span>·</span>
                                <span>
                                  {r.resolvedBy ? `${r.status} by @${r.resolvedBy} ` : ""}
                                  {relTime(r.resolvedAt)} ago
                                </span>
                              </>
                            )}
                          </div>
                          <p className="text-sm text-(--bright-text)">{r.reason}</p>
                          <ReportMessage report={r} openUser={openUser} />
                          {reportFilter === "pending" && (
                            <ReportAssistant
                              report={r}
                              pendingIds={pendingReportIds}
                              perms={assistPerms}
                              authHeaders={authHeaders}
                              onApplied={markApplied}
                            />
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col gap-1.5">
                          {r.status === "pending" && (
                            <>
                              <button
                                type="button"
                                onClick={() => resolveReport(r.id, "resolve")}
                                className="flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-1 text-xs font-medium text-emerald-400 hover:bg-emerald-500/30"
                              >
                                <Check size={12} /> Resolve
                              </button>
                              <button
                                type="button"
                                onClick={() => resolveReport(r.id, "dismiss")}
                                className="flex items-center gap-1 rounded-lg bg-(--bg-3) px-2 py-1 text-xs font-medium text-(--text) hover:bg-(--bg-4)"
                              >
                                <XCircle size={12} /> Dismiss
                              </button>
                            </>
                          )}
                          {r.message?.room && onJumpToMessage && (
                            <button
                              type="button"
                              onClick={() =>
                                r.message &&
                                r.message.room &&
                                onJumpToMessage(r.message.room, r.message.id)
                              }
                              className="rounded-lg border border-(--border-4) px-2 py-1 text-xs text-(--text-muted) hover:text-(--bright-text)"
                            >
                              Jump
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => copyText(String(r.messageId))}
                            className="flex items-center justify-center rounded-lg border border-(--border-4) px-2 py-1 text-[11px] text-(--text-muted) hover:text-(--bright-text)"
                            title="Copy message ID"
                          >
                            <Copy size={11} />
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "appeals" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex items-center gap-2 border-b border-(--border-4) px-4 py-2 text-xs">
              {(["pending", "all"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setAppealFilter(f)}
                  className={`rounded-md px-2 py-1 ${
                    appealFilter === f
                      ? "bg-(--bg-3) text-(--bright-text)"
                      : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
                  }`}
                >
                  {f === "pending" ? "Pending" : "All"}
                </button>
              ))}
              {appealFilter === "pending" && appeals.length > 0 && (
                <button
                  type="button"
                  onClick={() => void bulkQueue("appeals")}
                  className="ml-auto text-(--text-muted) hover:text-(--bright-text)"
                >
                  Reject all
                </button>
              )}
              <span className={appealFilter === "pending" && appeals.length > 0 ? "text-(--text-muted)" : "ml-auto text-(--text-muted)"}>
                {appeals.length}
              </span>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : error ? (
                <p className="p-4 text-center text-xs text-rose-400">{error}</p>
              ) : appeals.length === 0 ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">
                  No appeals to review.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {appeals.map((a) => (
                    <li
                      key={a.id}
                      className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                            {a.username ? (
                              <button
                                type="button"
                                onClick={() => openUser(a.username!)}
                                className="font-semibold text-(--bright-text) hover:underline"
                              >
                                @{a.username}
                              </button>
                            ) : (
                              <span className="italic text-(--text-muted)">
                                anonymous
                              </span>
                            )}
                            {a.email && (
                              <span className="text-(--text-muted)">{a.email}</span>
                            )}
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                a.status === "pending"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : a.status === "approved"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {a.status}
                            </span>
                            <span className="text-[10px] font-mono text-(--text-muted)">
                              {new Date(a.createdAt).toLocaleString()}
                            </span>
                            {a.warningId && (
                              <span className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">
                                Infraction appeal
                              </span>
                            )}
                          </div>
                          {a.warningId && (
                            <p className="mt-2 text-[11px] text-(--text-muted)">
                              {a.infractionReason
                                ? `CherriBot: ${a.infractionReason}. Approving excuses it and lifts its timeout.`
                                : "The infraction is already gone."}
                            </p>
                          )}
                          {!a.warningId && (
                            <p className="mt-2 text-[11px] text-(--text-muted)">
                              {a.banReason ? `Ban reason: ${a.banReason}` : "No ban reason on record."}
                            </p>
                          )}
                          <p className="mt-2 whitespace-pre-wrap text-xs text-(--text)">
                            {a.message}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-(--text-muted)">
                            <span>IP: {a.ip}</span>
                            {a.fingerprint && (
                              <span>HW: {a.fingerprint.slice(0, 16)}…</span>
                            )}
                            {a.reviewedBy && (
                              <span>by {a.reviewedBy}</span>
                            )}
                          </div>
                        </div>
                        {a.status === "pending" && (
                          <div className="flex shrink-0 flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => resolveAppeal(a.id, "approve")}
                              className="flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <Check size={12} /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => resolveAppeal(a.id, "reject")}
                              className="flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25"
                            >
                              <XCircle size={12} /> Reject
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "bans" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-(--border-4) px-4 py-2">
              <div className="flex min-w-48 flex-1 items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-1.5 text-xs">
                <Search size={12} className="text-(--text-muted)" />
                <input
                  value={banSearch}
                  onChange={(e) => setBanSearch(e.target.value)}
                  placeholder="Name, reason, @mod or device"
                  aria-label="Search bans"
                  className="w-full bg-transparent text-(--bright-text) outline-none"
                />
              </div>
              <span className="text-xs text-(--text-muted)">
                {banSearch.trim() ? `${shownBans.length} of ` : ""}
                {bannedAccounts.length} banned {bannedAccounts.length === 1 ? "account" : "accounts"}
                {bannedDevices.length > 0 &&
                  ` · ${banSearch.trim() ? `${shownDevices.length} of ` : ""}${bannedDevices.length} banned ${bannedDevices.length === 1 ? "device" : "devices"}`}
              </span>
              <button
                type="button"
                onClick={() => void loadBans()}
                className="rounded-md px-2 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
              >
                Refresh
              </button>
            </div>
            {error && (
              <div className="mx-4 mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : (
                <>
                  <ul className="flex flex-col divide-y divide-(--border-4)">
                    {shownBans.map((b) => (
                      <li key={b.id} className="flex items-center gap-3 px-2 py-2">
                        <button
                          type="button"
                          onClick={() => openUser(b.username)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <img
                            src={mediaUrl(b.pfp)}
                            loading="lazy"
                            decoding="async"
                            alt=""
                            className="h-8 w-8 shrink-0 rounded-full object-cover"
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-(--bright-text)">
                              {b.display}
                              <span className="ml-1 text-[11px] font-normal text-(--text-muted)">@{b.username}</span>
                            </span>
                            <span className="block truncate text-[11px] text-(--text-muted)">
                              {b.permanent
                                ? "Permanent"
                                : b.until
                                  ? `Until ${new Date(b.until).toLocaleString()}`
                                  : "Banned"}
                              {b.deviceBanned ? " · device banned" : " · account only"}
                              {" · "}
                              {b.reason ? b.reason : "No reason given"}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void unbanAccount(b)}
                          className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
                        >
                          Unban
                        </button>
                      </li>
                    ))}
                    {shownBans.length === 0 && (
                      <li className="p-4 text-center text-xs text-(--text-muted)">
                        {bannedAccounts.length === 0 ? "Nobody is banned right now." : "No bans match."}
                      </li>
                    )}
                  </ul>
                  {shownDevices.length > 0 && (
                    <>
                      <p className="mt-4 mb-1 px-2 text-[10px] uppercase tracking-wide text-(--text-muted)">
                        Banned devices
                      </p>
                      <ul className="flex flex-col divide-y divide-(--border-4)">
                        {shownDevices.map((d) => (
                          <li key={d.id} className="flex items-center gap-3 px-2 py-2">
                            <Fingerprint size={16} className="shrink-0 text-(--text-muted)" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm text-(--bright-text)">
                                {d.usernames.length
                                  ? d.usernames.map((u) => `@${u}`).join(", ")
                                  : "No account on this device"}
                                <span className="ml-1 font-mono text-[11px] text-(--text-muted)">{d.fingerprint}</span>
                              </span>
                              <span className="block truncate text-[11px] text-(--text-muted)">
                                {d.reason ? d.reason : "No reason given"}
                                {d.bannedBy ? ` · by @${d.bannedBy}` : ""}
                                {" · "}
                                {new Date(d.createdAt).toLocaleDateString()}
                                {" · "}
                                {d.expiresAt
                                  ? `until ${new Date(d.expiresAt).toLocaleString()}`
                                  : "permanent"}
                              </span>
                            </span>
                            {canDeviceBans && (
                              <button
                                type="button"
                                onClick={() => void unbanDevice(d)}
                                className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
                              >
                                Lift
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {tab === "deletions" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-(--border-4) px-4 py-2">
              <span className="flex-1 text-xs text-(--text-muted)">
                Accounts their owners asked to delete. Each goes when its time runs out, unless
                staff delete it sooner or vote to keep it.
              </span>
              <button
                type="button"
                onClick={() => void loadDeletions()}
                className="rounded-md px-2 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
              >
                Refresh
              </button>
            </div>
            {error && (
              <div className="mx-4 mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : (
                <ul className="flex flex-col divide-y divide-(--border-4)">
                  {deletions.map((d) => (
                      <li key={d.userId} className="flex items-center gap-3 px-2 py-2">
                        <button
                          type="button"
                          onClick={() => openUser(d.username)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <img
                            src={mediaUrl(d.pfp)}
                            loading="lazy"
                            decoding="async"
                            alt=""
                            className="h-8 w-8 shrink-0 rounded-full object-cover"
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-(--bright-text)">
                              {d.display}
                              <span className="ml-1 text-[11px] font-normal text-(--text-muted)">@{d.username}</span>
                            </span>
                            <span className="block truncate text-[11px] text-(--text-muted)">
                              {deletionLeft(d.dueAt)}
                              {" · "}
                              Deny votes {d.votes}/{denyVotesRequired}
                              {d.voters.length > 0 && ` · ${d.voters.join(", ")}`}
                            </span>
                          </span>
                        </button>
                        {canBan && (
                          <button
                            type="button"
                            onClick={() => void reviewDeletion(d, "deny-vote")}
                            disabled={d.voted}
                            title={d.voted ? "You already voted to keep this account" : undefined}
                            className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                          >
                            {d.voted ? "Voted" : "Deny"}
                          </button>
                        )}
                        {canManageAccounts && (
                          <button
                            type="button"
                            onClick={() => void reviewDeletion(d, "approve")}
                            className="h-8 px-3 rounded-lg bg-rose-500/15 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors disabled:opacity-50 disabled:pointer-events-none"
                          >
                            Approve
                          </button>
                        )}
                      </li>
                  ))}
                  {deletions.length === 0 && (
                    <li className="p-4 text-center text-xs text-(--text-muted)">
                      No deletions are waiting.
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "filter" && canFilter && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex items-center gap-3 border-b border-(--border-4) px-4 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-(--bright-text)">
                  {filterSettings.enabled ? "Filter is on" : "Filter is off"}
                </span>
                <span className="block text-[11px] text-(--text-muted)">
                  {filterSettings.enabled
                    ? "Listed words are checked on every send, except in channels that opt out."
                    : "The list is kept, but nothing is checked until it is switched back on."}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void saveFilterSettings({ enabled: !filterSettings.enabled })}
                disabled={loading}
                className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
              >
                {filterSettings.enabled ? "Turn off" : "Turn on"}
              </button>
            </div>
            <div className="flex items-center gap-3 border-b border-(--border-4) px-4 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-(--bright-text)">
                  {filterSettings.automod ? "Automod is on" : "Automod is off"}
                </span>
                <span className="block text-[11px] text-(--text-muted)">
                  {filterSettings.automod
                    ? "CherriBot warns spammers, then times them out for 10 minutes, and bans anyone spamming filtered words. Staff are exempt."
                    : "CherriBot takes no automatic action. Turn it back on once it stops misfiring."}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void saveFilterSettings({ automod: !filterSettings.automod })}
                disabled={loading}
                className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
              >
                {filterSettings.automod ? "Turn off" : "Turn on"}
              </button>
            </div>
            <div className="grid gap-2 border-b border-(--border-4) px-4 py-2 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Default action
                </span>
                <select
                  value={filterSettings.action}
                  onChange={(e) =>
                    void saveFilterSettings({ action: e.target.value as FilterAction })
                  }
                  className="w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) outline-none transition-colors focus:border-(--accent)"
                >
                  {(Object.keys(FILTER_ACTION_LABELS) as FilterAction[]).map((a) => (
                    <option key={a} value={a}>
                      {FILTER_ACTION_LABELS[a]}
                    </option>
                  ))}
                </select>
              </label>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveFilterSettings({ message: filterMessageDraft.trim() || null });
                }}
                className="block"
              >
                <span className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Message shown when refused
                </span>
                <div className="flex items-center gap-2">
                  <input
                    value={filterMessageDraft}
                    onChange={(e) => setFilterMessageDraft(e.target.value)}
                    placeholder="That message contains a word that isn't allowed here."
                    maxLength={200}
                    className="w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)"
                  />
                  <button
                    type="submit"
                    disabled={(filterSettings.message ?? "") === filterMessageDraft.trim()}
                    className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                  >
                    Save
                  </button>
                </div>
              </form>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void addFilterWord();
              }}
              className="flex flex-wrap items-center gap-2 border-b border-(--border-4) px-4 py-2"
            >
              <input
                value={newFilterWord}
                onChange={(e) => setNewFilterWord(e.target.value)}
                placeholder="Word or phrase to filter"
                maxLength={64}
                className="min-w-40 flex-1 h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)"
              />
              <select
                value={newFilterAction}
                onChange={(e) => setNewFilterAction(e.target.value as FilterAction | "default")}
                aria-label="Action for this word"
                className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) outline-none transition-colors focus:border-(--accent)"
              >
                <option value="default">Default action</option>
                {(Object.keys(FILTER_ACTION_LABELS) as FilterAction[]).map((a) => (
                  <option key={a} value={a}>
                    {FILTER_ACTION_LABELS[a]}
                  </option>
                ))}
              </select>
              <select
                value={newFilterMatch}
                onChange={(e) => setNewFilterMatch(e.target.value as FilterMatch)}
                aria-label="How this word matches"
                className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) outline-none transition-colors focus:border-(--accent)"
              >
                {(Object.keys(FILTER_MATCH_LABELS) as FilterMatch[]).map((m) => (
                  <option key={m} value={m}>
                    {FILTER_MATCH_LABELS[m]}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={!newFilterWord.trim()}
                className="h-9 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none"
              >
                Add
              </button>
            </form>
            <p className="px-4 pt-2 text-[11px] text-(--text-muted)">
              Refused messages show the sender the message above; starred and flagged ones go
              through. Staff see every attempt in the channel. Auto matches whole words for plain
              words and anywhere for phrases and symbols.
            </p>
            {error && (
              <div className="mx-4 mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : filterWords.length === 0 ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">
                  Nothing is filtered yet.
                </p>
              ) : (
                <ul className="flex flex-col divide-y divide-(--border-4)">
                  {filterWords.map((w) => (
                    <li key={w.word} className="flex flex-wrap items-center gap-2 px-2 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-sm text-(--bright-text)">{w.word}</span>
                        <span className="block text-[11px] text-(--text-muted)">
                          {w.addedBy ? `added by @${w.addedBy}` : "added"} ·{" "}
                          {new Date(w.createdAt).toLocaleDateString()}
                        </span>
                      </span>
                      <select
                        value={w.action ?? "default"}
                        onChange={(e) =>
                          void updateFilterWord(w.word, {
                            action: e.target.value as FilterAction | "default",
                          })
                        }
                        aria-label={`Action for ${w.word}`}
                        className="h-8 px-2 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs text-(--bright-text) outline-none transition-colors focus:border-(--accent)"
                      >
                        <option value="default">Default ({FILTER_ACTION_LABELS[filterSettings.action]})</option>
                        {(Object.keys(FILTER_ACTION_LABELS) as FilterAction[]).map((a) => (
                          <option key={a} value={a}>
                            {FILTER_ACTION_LABELS[a]}
                          </option>
                        ))}
                      </select>
                      <select
                        value={w.match}
                        onChange={(e) =>
                          void updateFilterWord(w.word, { match: e.target.value as FilterMatch })
                        }
                        aria-label={`Match mode for ${w.word}`}
                        className="h-8 px-2 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs text-(--bright-text) outline-none transition-colors focus:border-(--accent)"
                      >
                        {(Object.keys(FILTER_MATCH_LABELS) as FilterMatch[]).map((m) => (
                          <option key={m} value={m}>
                            {FILTER_MATCH_LABELS[m]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void removeFilterWord(w.word)}
                        aria-label={`Stop filtering ${w.word}`}
                        title="Remove"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                      >
                        <X size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {canReports && <FilterAttempts authHeaders={authHeaders} openUser={openUser} />}
            </div>
          </div>
        )}

        {tab === "filter" && !canFilter && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex items-center gap-3 border-b border-(--border-4) px-4 py-2">
              <span className="min-w-0 flex-1 text-[11px] text-(--text-muted)">
                Managers edit the word list. You can read it and review what it caught.
              </span>
              <button
                type="button"
                onClick={() => setShowFilterWords((v) => !v)}
                className="h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
              >
                {showFilterWords ? "Hide blocked words" : `Blocked words (${filterWords.length})`}
              </button>
            </div>
            {error && (
              <div className="mx-4 mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-2">
              {showFilterWords &&
                (filterWords.length === 0 ? (
                  <p className="p-4 text-center text-xs text-(--text-muted)">
                    Nothing is filtered yet.
                  </p>
                ) : (
                  <ul className="flex flex-col divide-y divide-(--border-4)">
                    {filterWords.map((w) => (
                      <li key={w.word} className="flex items-center gap-2 px-2 py-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-sm text-(--bright-text)">
                          {w.word}
                        </span>
                        <span className="shrink-0 text-[11px] text-(--text-muted)">
                          {FILTER_MATCH_LABELS[w.match]} ·{" "}
                          {w.action ? FILTER_ACTION_LABELS[w.action] : "Default action"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ))}
              <FilterAttempts authHeaders={authHeaders} openUser={openUser} />
            </div>
          </div>
        )}

        {tab === "members" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="border-b border-(--border-4) px-4 py-2">
              <div className="flex items-center gap-2">
                <div className="flex flex-1 items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-1.5 text-xs">
                  <Search size={12} className="text-(--text-muted)" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Name, handle, id, or role:mod is:online"
                    className="w-full bg-transparent text-(--bright-text) outline-none"
                  />
                  <span className="shrink-0 text-(--text-muted)">
                    {membersTotal.toLocaleString()} total
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowHelp((v) => !v)}
                  title="Search syntax"
                  className={`shrink-0 rounded-md p-1.5 hover:bg-(--bg-2) ${
                    showHelp ? "text-(--accent)" : "text-(--text-muted)"
                  }`}
                >
                  <HelpCircle size={14} />
                </button>
              </div>

              {showHelp && (
                <div className="mt-2 rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
                  <p className="mb-2 text-[11px] text-(--text-muted)">
                    Filters combine with AND; repeat one to widen it. Bare words search
                    name, handle, id and bio.
                  </p>
                  <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                    {SEARCH_HELP.map(([syntax, desc]) => (
                      <div key={syntax} className="flex items-baseline gap-2 text-[10px]">
                        <code className="shrink-0 font-mono text-(--accent)">{syntax}</code>
                        <span className="text-(--text-muted)">{desc}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {memberFilters.unknown.length > 0 && (
                <p className="mt-2 text-[11px] text-amber-400">
                  Ignored unknown filter
                  {memberFilters.unknown.length === 1 ? "" : "s"}:{" "}
                  {memberFilters.unknown.join(", ")}
                </p>
              )}

              {(notice || error) && (
                <p
                  className={`mt-2 text-[11px] ${error ? "text-rose-400" : "text-emerald-400"}`}
                >
                  {error || notice}
                </p>
              )}

              {isOwner && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-(--text-muted)">
                    {selected.size > 0
                      ? `${selected.size.toLocaleString()} selected`
                      : "Tick users to act on them in bulk"}
                  </span>
                  <div className="ml-auto flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      disabled={busy || members.length === 0}
                      onClick={() =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          const pageIds = members
                            .filter((m) => m.id !== meId)
                            .map((m) => m.id);
                          // Toggle: if the page is already fully selected,
                          // ticking again clears just this page.
                          const allOn = pageIds.every((id) => next.has(id));
                          for (const id of pageIds) {
                            if (allOn) next.delete(id);
                            else next.add(id);
                          }
                          return next;
                        })
                      }
                      className="rounded-md border border-(--border-4) px-2 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                    >
                      This page
                    </button>
                    <button
                      type="button"
                      disabled={busy || selected.size === 0}
                      onClick={() => setSelected(new Set())}
                      className="rounded-md border border-(--border-4) px-2 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      disabled={busy || selected.size === 0}
                      onClick={() => void bulkCredits()}
                      className="inline-flex items-center gap-1 rounded-md border border-(--border-4) px-2 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                    >
                      <Coins size={11} /> Credits
                    </button>
                    <button
                      type="button"
                      disabled={busy || selected.size === 0}
                      onClick={() => void bulkTerminate()}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-500/15 disabled:opacity-40"
                    >
                      <Trash2 size={11} /> Delete accounts
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : (
                // Errors render in the header above rather than replacing the
                // list — a failed action shouldn't wipe the rows you were
                // working through.
                <ul className="flex flex-col divide-y divide-(--border-4)">
                  {members.map((m) => (
                    <li
                      key={m.id}
                      className={`flex items-center gap-3 px-2 py-2 max-sm:flex-wrap ${
                        selected.has(m.id) ? "bg-(--accent)/10" : ""
                      }`}
                    >
                      {isOwner && (
                        <input
                          type="checkbox"
                          checked={selected.has(m.id)}
                          onChange={() => toggleSelect(m.id)}
                          // Selecting yourself would only ever be skipped by
                          // the server, so don't offer it.
                          disabled={m.id === meId}
                          aria-label={`Select @${m.username}`}
                          className="h-3.5 w-3.5 shrink-0 accent-(--accent) disabled:opacity-30"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => openUser(m.username)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left max-sm:min-w-28"
                      >
                        <span className="relative shrink-0">
                          <img
                            src={mediaUrl(m.pfp)}
                            loading="lazy"
                            decoding="async"
                            alt=""
                            className={`h-8 w-8 rounded-full object-cover ${m.online ? "" : "opacity-50"}`}
                          />
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-(--bg-1) ${m.online ? "bg-emerald-500" : "bg-(--text-muted)"}`}
                          />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm text-(--bright-text)">
                            {m.display || m.username}
                          </span>
                          <span className="truncate text-[11px] font-mono text-(--text-muted)">
                            @{m.username}
                          </span>
                          {/* The search matches on bios, so a row has to show
                              what it matched. */}
                          {m.bio?.trim() && (
                            <span className="truncate text-[11px] text-(--text-muted)" title={m.bio}>
                              {m.bio}
                            </span>
                          )}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1 max-sm:max-w-full max-sm:flex-wrap">
                        {canWarn && (
                          <button
                            type="button"
                            onClick={() => modAction(m, "warn")}
                            title="Warn"
                            className="rounded-md p-1.5 text-amber-400 hover:bg-(--bg-2)"
                          >
                            <AlertTriangle size={14} />
                          </button>
                        )}
                        {canMute && (
                          <button
                            type="button"
                            onClick={() => modAction(m, "mute")}
                            title="Timeout"
                            aria-label="Timeout"
                            className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
                          >
                            <Clock size={14} />
                          </button>
                        )}
                        {canKick && (
                          <button
                            type="button"
                            onClick={() => modAction(m, "kick")}
                            title="Kick"
                            className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
                          >
                            Kick
                          </button>
                        )}
                        {canBan &&
                          (isBanActive(m.bannedUntil) ? (
                            <>
                              <span
                                className="max-w-48 truncate text-[11px] text-rose-400"
                                title={`${describeBanUntil(m.bannedUntil ?? null)}${m.banReason ? ` · ${m.banReason}` : ""}`}
                              >
                                {describeBanUntil(m.bannedUntil ?? null)}
                                {m.banReason ? ` · ${m.banReason}` : ""}
                              </span>
                              <button
                                type="button"
                                onClick={() => modAction(m, "unban")}
                                title="Unban"
                                className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
                              >
                                Unban
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => modAction(m, "ban")}
                              title="Ban"
                              aria-label="Ban"
                              className="rounded-md p-1.5 text-rose-400 hover:bg-(--bg-2)"
                            >
                              <Ban size={14} />
                            </button>
                          ))}
                        {canManageAccounts && m.id !== meId && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void terminateOne(m)}
                            title="Delete account"
                            aria-label="Delete account"
                            className="rounded-md p-1.5 text-(--text-muted) hover:bg-rose-500/20 hover:text-rose-400 disabled:opacity-40"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                  {members.length === 0 && (
                    <li className="p-4 text-center text-xs text-(--text-muted)">
                      No matches.
                    </li>
                  )}
                </ul>
              )}
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-between gap-3 border-t border-(--border-4) px-4 py-2 text-xs text-(--text-muted)">
                <span>
                  Page {membersPage} of {totalPages}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={membersPage <= 1 || loading}
                    onClick={() => setMembersPage((p) => Math.max(1, p - 1))}
                    className="flex items-center gap-1 rounded-md border border-(--border-4) px-2 py-1 hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={membersPage >= totalPages || loading}
                    onClick={() =>
                      setMembersPage((p) => Math.min(totalPages, p + 1))
                    }
                    className="flex items-center gap-1 rounded-md border border-(--border-4) px-2 py-1 hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "credits" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="border-b border-(--border-4) px-4 py-2">
              <div className="mb-2 flex flex-wrap items-center gap-1">
                {(["balances", "ledger"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setCreditsView(v)}
                    className={`rounded-lg px-2.5 py-1 text-xs ${
                      creditsView === v
                        ? "bg-(--bg-3) text-(--bright-text)"
                        : "text-(--text-muted) hover:bg-(--bg-2)"
                    }`}
                  >
                    {v === "balances" ? "Balances" : "Transactions"}
                  </button>
                ))}
                {creditsView === "ledger" && (
                  <>
                    <select
                      value={ledgerType}
                      onChange={(e) => setLedgerType(e.target.value)}
                      aria-label="Transaction type"
                      className="ml-auto h-8 rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-xs text-(--bright-text) outline-none"
                    >
                      {LEDGER_TYPES.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {ledgerUser && (
                      <button
                        type="button"
                        onClick={() => setLedgerUser(null)}
                        title="Show everyone"
                        className="flex h-8 items-center gap-1 rounded-lg bg-(--accent)/15 px-2 text-xs font-semibold text-(--accent)"
                      >
                        @{ledgerUser.username} <X size={12} />
                      </button>
                    )}
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-1.5 text-xs">
                <Search size={12} className="text-(--text-muted)" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setLedgerUser(null);
                  }}
                  placeholder="Search by name, handle, or user id"
                  className="w-full bg-transparent text-(--bright-text) outline-none"
                />
                {creditsView === "balances" && (
                  <span className="whitespace-nowrap text-(--text-muted)">
                    {walletsTotal} wallets
                  </span>
                )}
              </div>
              {(notice || error) && (
                <p
                  className={`mt-2 text-[11px] ${error ? "text-rose-400" : "text-emerald-400"}`}
                >
                  {error || notice}
                </p>
              )}
            </div>
            {creditsView === "ledger" ? (
              <div className="flex-1 overflow-y-auto p-2">
                {loading ? (
                  <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-(--border-4)">
                    {ledger.map((r) => (
                      <li key={r.cursor} className="flex items-center gap-3 px-2 py-2">
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm text-(--bright-text)" title={r.reason}>
                            {r.label}
                          </span>
                          <span className="truncate text-[11px] text-(--text-muted)">
                            {r.username ? (
                              <button
                                type="button"
                                onClick={() => openUser(r.username!)}
                                className="hover:text-(--bright-text) hover:underline"
                              >
                                @{r.username}
                              </button>
                            ) : (
                              "deleted account"
                            )}
                            {" · "}
                            {new Date(r.createdAt).toLocaleString([], {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </span>
                        </span>
                        <span
                          className={`flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums ${
                            r.delta > 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          <Coins size={13} />
                          {r.delta > 0 ? "+" : ""}
                          {r.delta.toLocaleString()}
                        </span>
                      </li>
                    ))}
                    {ledger.length === 0 && (
                      <li className="p-4 text-center text-xs text-(--text-muted)">
                        No transactions.
                      </li>
                    )}
                  </ul>
                )}
                {!loading && ledgerCursor !== null && (
                  <button
                    type="button"
                    onClick={() => void loadLedger(ledgerCursor)}
                    className="mx-auto my-2 block h-8 rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
                  >
                    Load more
                  </button>
                )}
              </div>
            ) : (
            <div className="flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
              ) : (
                <ul className="flex flex-col divide-y divide-(--border-4)">
                  {wallets.map((w) => (
                    <li key={w.id} className="flex items-center gap-3 px-2 py-2 max-sm:flex-wrap">
                      <button
                        type="button"
                        onClick={() => openUser(w.username)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <img
                          src={mediaUrl(w.pfp)}
                          loading="lazy"
                          decoding="async"
                          alt=""
                          className="h-8 w-8 shrink-0 rounded-full object-cover"
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm text-(--bright-text)">
                            {w.display || w.username}
                          </span>
                          <span className="truncate text-[11px] font-mono text-(--text-muted)">
                            @{w.username}
                          </span>
                        </span>
                      </button>
                      <span className="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums text-amber-400">
                        <Coins size={13} />
                        {w.coins.toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setLedgerUser({ id: w.id, username: w.username });
                          setCreditsView("ledger");
                        }}
                        aria-label={`Transactions for @${w.username}`}
                        title="Transactions"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                      >
                        <ScrollText size={16} />
                      </button>
                      {isOwner && (
                      <div className="flex shrink-0 items-center gap-1 max-sm:w-full max-sm:flex-wrap max-sm:justify-end">
                        {QUICK_GRANTS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => adjustCredits(w, n, "quick grant")}
                            title={`Give ${n} credits`}
                            className="rounded-md border border-(--border-4) px-1.5 py-0.5 text-[11px] font-medium text-(--text-muted) hover:bg-(--bg-2) hover:text-emerald-400"
                          >
                            +{n}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => promptAdjust(w, 1)}
                          title="Give a custom amount"
                          className="rounded-md p-1.5 text-emerald-400 hover:bg-(--bg-2)"
                        >
                          <Plus size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => promptAdjust(w, -1)}
                          title="Take credits"
                          className="rounded-md p-1.5 text-rose-400 hover:bg-(--bg-2)"
                        >
                          <Minus size={14} />
                        </button>
                      </div>
                      )}
                    </li>
                  ))}
                  {wallets.length === 0 && (
                    <li className="p-4 text-center text-xs text-(--text-muted)">
                      No matches.
                    </li>
                  )}
                </ul>
              )}
            </div>
            )}
            {creditsView === "balances" && walletPages > 1 && (
              <div className="flex items-center justify-between gap-3 border-t border-(--border-4) px-4 py-2 text-xs text-(--text-muted)">
                <span>
                  Page {walletsPage} of {walletPages}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={walletsPage <= 1 || loading}
                    onClick={() => setWalletsPage((p) => Math.max(1, p - 1))}
                    className="flex items-center gap-1 rounded-md border border-(--border-4) px-2 py-1 hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={walletsPage >= walletPages || loading}
                    onClick={() => setWalletsPage((p) => Math.min(walletPages, p + 1))}
                    className="flex items-center gap-1 rounded-md border border-(--border-4) px-2 py-1 hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-40"
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {access && (tab === "audit" || tab === "chat") && access[tab] && (
          <ModLogs
            key={tab}
            kind={tab}
            authHeaders={authHeaders}
            labels={access.labels}
            onOpenUser={openUser}
          />
        )}

        {/* Same MANAGE_PROFILES gate as Credits, on the server too. */}
        {tab === "ai" && canSeeCredits && (
          <AiUsageStats authHeaders={authHeaders} openUser={openUser} />
        )}

        {tab === "roles" && canRoles && (
          <Suspense fallback={<p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>}>
            <RolesManager variant="inline" authHeaders={authHeaders} />
          </Suspense>
        )}

        {tab === "risk" && access?.risk && (
          <Suspense fallback={<p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>}>
            <RiskConsole authHeaders={authHeaders} openUser={openUser} />
          </Suspense>
        )}

        {tab === "signins" && isOwner && <ViewAsLog authHeaders={authHeaders} openUser={openUser} />}

        {tab === "dmflags" && can(myPerms, PERMISSIONS.VIEW_DM_FLAGS) && (
          <>
            {isOwner && <DmAccessCard authHeaders={authHeaders} />}
            {isOwner && <PlayAccessCard authHeaders={authHeaders} />}
            <DmFlagsTab authHeaders={authHeaders} openUser={openUser} />
          </>
        )}

        {tab === "conversations" && can(myPerms, PERMISSIONS.VIEW_CONVERSATIONS) && (
          <ConversationsTab authHeaders={authHeaders} />
        )}
      </motion.div>
      {/* Over the whole panel rather than inside its box, which is too narrow
          for three pills side by side in the floating variant. */}
      <AnimatePresence>
        {cardUser && (
          <UserCard
            key={cardUser}
            username={cardUser}
            authHeaders={authHeaders}
            myPerms={myPerms}
            meId={meId}
            modMuteLength={modMuteLength}
            setModMuteLength={setModMuteLength}
            onOpenUser={setCardUser}
            onOpenProfile={onOpenProfile}
            onClose={() => setCardUser(null)}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}

// A profile as /api/users/profile/:username returns it.
interface CardProfile extends CardFaceProfile {
  id: string;
  display: string;
  createdAt: string;
  messageCount: number;
}

// Chat's test for showing ProfileModPanel at all (hasModAccess).
const CARD_MOD_BITS =
  PERMISSIONS.MUTE_MEMBERS |
  PERMISSIONS.BAN_MEMBERS |
  PERMISSIONS.KICK_MEMBERS |
  PERMISSIONS.WARN_MEMBERS |
  PERMISSIONS.MANAGE_ROLES |
  PERMISSIONS.MANAGE_ACCOUNTS |
  PERMISSIONS.MANAGE_PROFILES |
  PERMISSIONS.MANAGE_TRUST |
  PERMISSIONS.MANAGE_BADGES |
  PERMISSIONS.MANAGE_NETWORK_BANS |
  PERMISSIONS.RESET_PASSWORDS;

// Stands in for chat's open channel. With no room the server posts a notice
// where it posts any sent from outside chat, as this panel's own actions do.
const NO_ROOM = { current: null };

// Chat's profile card with the same staff panel beside it, plus the record,
// which chat shows only when a staff member turns it on.
function UserCard({
  username,
  authHeaders,
  myPerms,
  meId,
  modMuteLength,
  setModMuteLength,
  onOpenUser,
  onOpenProfile,
  onClose,
}: {
  username: string;
  authHeaders: Record<string, string>;
  myPerms: number;
  meId: string | null;
  modMuteLength: string;
  setModMuteLength: (value: string) => void;
  onOpenUser: (username: string) => void;
  onOpenProfile?: (username: string) => void;
  onClose: () => void;
}) {
  const [profile, setProfile] = useState<CardProfile | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Each pill re-reads when the other acts: a timeout from the staff panel
  // belongs in the Record's staff log, and undoing an autoban in the Record
  // changes the ban line the panel shows.
  const [ticks, setRecordTicks] = useState({ panel: 0, record: 0 });
  const bumpRecord = useCallback(() => setRecordTicks((t) => ({ ...t, record: t.record + 1 })), []);
  const bumpPanel = useCallback(() => setRecordTicks((t) => ({ ...t, panel: t.panel + 1 })), []);

  useEffect(() => {
    // No reset needed on a new username: the panel keys the card by it.
    let stale = false;
    fetch(`/api/users/profile/${encodeURIComponent(username)}`, { headers: authHeaders })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "User not found");
        if (!stale) setProfile(data);
      })
      .catch((e) => {
        if (!stale) setError(e instanceof Error ? e.message : "User not found");
      });
    return () => {
      stale = true;
    };
  }, [username, authHeaders]);

  // ProfileModPanel reports failures and successes alike through this. The
  // panel's own banners sit under this backdrop, so it shows here instead.
  const flash = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((n) => (n === msg ? "" : n)), 4500);
  }, []);

  // Owners may act on themselves; the server allows it for them too.
  const modPanel =
    !!profile && can(myPerms, CARD_MOD_BITS) && (profile.id !== meId || can(myPerms, PERMISSIONS.ADMINISTRATOR));

  return (
    <motion.div
      className="absolute inset-0 z-10 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      // Stopped as well: the floating panel's backdrop is an ancestor and
      // would close the whole panel.
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        className="flex max-h-full max-w-full flex-wrap items-start justify-center gap-3 overflow-y-auto max-sm:flex-col max-sm:flex-nowrap max-sm:items-center"
      >
        {!profile ? (
          <div className="w-96 max-w-full rounded-2xl border border-(--border-4) bg-(--bg-1) p-8 text-center text-sm shadow-2xl">
            {error ? (
              <span className="text-rose-400">{error}</span>
            ) : (
              <span className="text-(--text-muted)">Loading…</span>
            )}
          </div>
        ) : (
          <>
            <div className="w-96 max-w-full shrink-0 space-y-2">
              <ProfileCardFace profile={profile} />
              <div className="flex items-center gap-2 rounded-2xl border border-(--border-4) bg-(--bg-1) px-4 py-2 shadow-2xl">
                <p className="min-w-0 flex-1 truncate text-[11px] text-(--text-muted)">
                  Joined {relTime(profile.createdAt)} ago · {profile.messageCount.toLocaleString()} messages
                </p>
                {/* Chat's card still has what this one lacks: friend and
                    block. */}
                {onOpenProfile && (
                  <button
                    type="button"
                    onClick={() => onOpenProfile(profile.username)}
                    className={`${btnDense(BTN_SECONDARY)} shrink-0`}
                  >
                    Open in chat
                  </button>
                )}
              </div>
              <UserRoles
                userId={profile.id}
                authHeaders={authHeaders}
                canAssign={can(myPerms, PERMISSIONS.MANAGE_ROLES)}
                flash={flash}
                onChanged={bumpRecord}
              />
            </div>
            {modPanel && (
              <ProfileModPanel
                key={ticks.panel}
                profile={profile}
                me={meId ? { id: meId } : null}
                myPerms={myPerms}
                authHeaders={authHeaders}
                flash={flash}
                activeRoomRef={NO_ROOM}
                openProfile={onOpenUser}
                onDeleted={onClose}
                modMuteLength={modMuteLength}
                setModMuteLength={setModMuteLength}
                onChanged={bumpRecord}
              />
            )}
            <ModRecord
              userId={profile.id}
              username={profile.username}
              authHeaders={authHeaders}
              myPerms={myPerms}
              onOpenUser={onOpenUser}
              refresh={ticks.record}
              onChanged={bumpPanel}
            />
          </>
        )}
      </motion.div>
      {notice && (
        <p className="pointer-events-none absolute inset-x-4 bottom-4 text-center">
          <span className="inline-block rounded-xl border border-(--border-4) bg-(--bg-1) px-3 py-2 text-xs text-(--bright-text) shadow-2xl">
            {notice}
          </span>
        </p>
      )}
    </motion.div>
  );
}

interface CardRole {
  id: number;
  name: string;
  color: string | null;
}

// The roles row of chat's card. It sits under the face here, not in it: the
// face is also the Profile page's preview and the public profile, and neither
// has roles to show. Without it a role could only be given from chat, and the
// mod page has no chat to open.
function UserRoles({
  userId,
  authHeaders,
  canAssign,
  flash,
  onChanged,
}: {
  userId: string;
  authHeaders: Record<string, string>;
  canAssign: boolean;
  flash: (msg: string) => void;
  onChanged: () => void;
}) {
  const [held, setHeld] = useState<CardRole[]>([]);
  const [all, setAll] = useState<CardRole[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    const list = (url: string): Promise<CardRole[]> =>
      fetch(url, { headers: authHeaders })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);
    void list(`/api/users/${encodeURIComponent(userId)}/roles`).then((r) => {
      if (!stale) setHeld(r);
    });
    if (canAssign)
      void list("/api/roles").then((r) => {
        if (!stale) setAll(r);
      });
    return () => {
      stale = true;
    };
  }, [userId, authHeaders, canAssign]);

  // Not optimistic: the server refuses roles the actor can't grant and people
  // they don't outrank, and a chip that flips and flips back reads as done.
  const toggle = async (role: CardRole, assign: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/roles/${role.id}/${assign ? "assign" : "unassign"}`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        flash(data.error || "Couldn't change that role.");
        return;
      }
      setHeld((prev) =>
        assign ? [...prev.filter((r) => r.id !== role.id), role] : prev.filter((r) => r.id !== role.id),
      );
      flash(assign ? `Gave ${role.name}.` : `Removed ${role.name}.`);
      onChanged();
    } catch {
      flash("Couldn't change that role.");
    } finally {
      setBusy(false);
    }
  };

  const shown = canAssign ? all : held;
  if (shown.length === 0) return null;
  return (
    <div className="rounded-2xl border border-(--border-4) bg-(--bg-1) px-4 py-3 shadow-2xl">
      <p className="mb-1.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
        {canAssign ? "Assign roles" : "Roles"}
      </p>
      <div className="flex flex-wrap gap-1">
        {shown.map((r) => {
          const has = held.some((x) => x.id === r.id);
          const chip = `flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${
            has ? "border-(--accent) text-(--bright-text)" : "border-(--border-4) text-(--text-muted)"
          }`;
          const dot = (
            <span
              className="h-2 w-2 rounded-full"
              style={{ background: r.color ?? "var(--text-muted)" }}
            />
          );
          return canAssign ? (
            <button
              key={r.id}
              type="button"
              disabled={busy}
              aria-pressed={has}
              onClick={() => void toggle(r, !has)}
              className={`${chip} transition-colors hover:text-(--text) disabled:opacity-50 disabled:pointer-events-none`}
            >
              {dot}
              {r.name}
              {has && <Check size={12} />}
            </button>
          ) : (
            <span key={r.id} className={chip}>
              {dot}
              {r.name}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function ReportMessage({
  report: r,
  openUser,
}: {
  report: Report;
  openUser: (username: string) => void;
}) {
  const [context, setContext] = useState(false);
  const line = reportedLine(r);
  const room = r.message?.room ?? r.conversationId;
  if (!line)
    return (
      <p className="mt-2 text-xs italic text-(--text-muted)">
        Message deleted before it could be saved — id #{r.messageId}
      </p>
    );
  const author = r.reported ?? { username: line.username, display: line.username };
  return (
    <div className="mt-2 rounded-lg bg-(--bg-1) p-2 text-xs">
      <div className="mb-0.5 flex flex-wrap items-center gap-2 text-(--text-muted)">
        <button
          type="button"
          onClick={() => openUser(author.username)}
          className="font-semibold text-(--text) hover:text-(--bright-text)"
        >
          {personLabel(author)}
        </button>
        {room && <span>in #{room}</span>}
        {r.messageDeleted && (
          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-400">
            Deleted
          </span>
        )}
        {line.editedSince && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
            Edited since
          </span>
        )}
      </div>
      {line.content && (
        <p className="whitespace-pre-wrap break-words text-(--text)">{line.content}</p>
      )}
      {line.imageUrl && (
        <img
          src={mediaUrl(line.imageUrl)}
          alt=""
          className="mt-1 max-h-40 rounded-md"
          loading="lazy"
        />
      )}
      {r.snapshot.length > 1 && (
        <button
          type="button"
          onClick={() => setContext((v) => !v)}
          className="mt-1.5 text-[11px] text-(--text-muted) hover:text-(--bright-text)"
        >
          {context ? "Hide context" : `Show context (${r.snapshot.length} messages)`}
        </button>
      )}
      {context && (
        <ul className="mt-1.5 space-y-0.5 border-t border-(--border-4) pt-1.5">
          {r.snapshot.map((l) => (
            <li
              key={l.id}
              className={`break-words rounded-md px-1.5 py-0.5 ${
                l.reported ? "bg-rose-500/10 text-(--bright-text)" : "text-(--text)"
              }`}
            >
              <span className="font-semibold text-(--text-muted)">@{l.username}</span>{" "}
              {l.content || (l.imageUrl ? "[image]" : "")}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
