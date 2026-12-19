import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { Coins, Crown, Gem, Swords, TrendingUp, Trophy, type LucideIcon } from "lucide-react";
import DecoratedAvatar from "../components/DecoratedAvatar";
import ElasticSlider from "../components/ElasticSlider";
import { useUsernameStyle } from "../components/NameTag";
import {
  LEADERBOARD_BOARDS,
  boardInfo,
  formatLeaderboardValue,
  rankLabel,
  type LeaderboardBoard,
  type LeaderboardPeriod,
  type LeaderboardResponse,
  type LeaderboardRow,
} from "../lib/leaderboard";
import { getMe, type Me } from "../lib/me";
import { playFetch, type PlayMe } from "../lib/play";
import { authHeaders } from "../lib/session";
import { ACCENT_TAG, BTN_SECONDARY, ERROR_BANNER, FERN_CHIP, FERN_CHIP_ON, FERN_PAGE, FERN_PAGE_TITLE, btnDense } from "../lib/ui";
import { Glide, RollingNumber } from "../v2/Fx";

const ICONS: Record<LeaderboardBoard, LucideIcon> = {
  coins: Coins,
  casino_net: TrendingUp,
  casino_big_win: Gem,
  versus_wins: Swords,
  achievements: Trophy,
};

const PERIODS = [
  { id: "all", label: "All time" },
  { id: "week", label: "This week" },
] as const;

// The selected chip is filled by the Glide inside it; painting the accent on
// the chip as well would fill the new one at once and leave nothing to slide.
const CHIP_ON = __FERN__ ? `${FERN_CHIP_ON.replace("bg-(--accent) ", "")} relative` : "";
const CHERRI_CHIP =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)";
const CHERRI_CHIP_ON =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-(--accent) bg-(--accent) px-3 text-xs font-semibold text-black";

// Fern tells a card from the page by its fill; Cherri outlines it, as it does
// everywhere.
const CARD = __FERN_BRAND__
  ? "rounded-3xl bg-(--bg-2)"
  : __FERN__
    ? "rounded-3xl border border-(--border-4) bg-(--bg-2)"
    : "rounded-xl border border-(--border-4) bg-(--bg-1)";

const PAGE: Variants = {
  hidden: { opacity: 0, y: -10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.45, ease: [0.2, 0, 0, 1], staggerChildren: 0.065, delayChildren: 0.03 },
  },
};
const BLOCK: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

function isBoard(id: string | null): id is LeaderboardBoard {
  return LEADERBOARD_BOARDS.some((b) => b.id === id);
}

function Value({ board, value }: { board: LeaderboardBoard; value: number }) {
  if (__FERN__) return <RollingNumber value={value} format={(n) => formatLeaderboardValue(board, n)} />;
  return <>{formatLeaderboardValue(board, value)}</>;
}

function Name({ user, className }: { user: LeaderboardRow["user"]; className: string }) {
  const style = useUsernameStyle(user.username);
  return (
    <span className={`block truncate ${className}`} style={style}>
      {user.display || user.username}
    </span>
  );
}

function PodiumCard({
  row,
  board,
  mine,
  onOpen,
}: {
  row: LeaderboardRow;
  board: LeaderboardBoard;
  mine: boolean;
  onOpen: () => void;
}) {
  const first = row.rank === 1;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`${CARD} flex min-w-0 flex-col items-center px-2 pb-4 text-center transition-colors hover:bg-(--bg-3) ${
        first ? "pt-4 sm:pt-6" : "mt-6 pt-4"
      } ${mine ? "ring-1 ring-(--accent)" : ""}`}
    >
      <span className="relative mb-2">
        <DecoratedAvatar src={row.user.pfp} size={first ? 56 : 44} username={row.user.username} animateOnHover />
        <span
          className={`absolute -bottom-1 left-1/2 flex h-5 min-w-5 -translate-x-1/2 items-center justify-center rounded-full px-1 text-[10px] font-bold ${
            first ? "bg-(--accent) text-black" : "bg-(--bg-4) text-(--bright-text)"
          }`}
        >
          {row.rank}
        </span>
      </span>
      {first && <Crown size={14} className="mb-1 text-(--accent)" aria-hidden="true" />}
      <Name user={row.user} className="w-full text-sm font-semibold text-(--bright-text)" />
      <span className="block w-full truncate text-[11px] text-(--text-muted)">@{row.user.username}</span>
      <span className={`mt-1.5 text-sm font-semibold tabular-nums ${first ? "text-(--accent)" : "text-(--bright-text)"}`}>
        <Value board={board} value={row.value} />
      </span>
    </button>
  );
}

function ListRow({
  row,
  board,
  mine,
  onOpen,
}: {
  row: LeaderboardRow;
  board: LeaderboardBoard;
  mine: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
        mine ? "bg-(--accent)/10 hover:bg-(--accent)/15" : "hover:bg-(--bg-3)"
      }`}
    >
      <span className="w-9 shrink-0 text-right text-xs font-semibold tabular-nums text-(--text-muted)">
        {rankLabel(row.rank)}
      </span>
      <DecoratedAvatar src={row.user.pfp} size={32} username={row.user.username} animateOnHover />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <Name user={row.user} className="min-w-0 text-sm font-medium text-(--bright-text)" />
          {mine && <span className={`${ACCENT_TAG} shrink-0`}>You</span>}
        </span>
        <span className="block truncate text-[11px] text-(--text-muted)">@{row.user.username}</span>
      </span>
      <span className="shrink-0 text-sm font-semibold tabular-nums text-(--bright-text)">
        <Value board={board} value={row.value} />
      </span>
    </button>
  );
}

export default function Leaderboard() {
  const navigate = useNavigate();
  const still = useReducedMotion();
  const [params, setParams] = useSearchParams();
  const board: LeaderboardBoard = isBoard(params.get("board")) ? (params.get("board") as LeaderboardBoard) : "coins";
  const info = boardInfo(board);
  const weekly = (info.periods as readonly string[]).includes("week");
  const period: LeaderboardPeriod = weekly && params.get("period") === "week" ? "week" : "all";

  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Which request the last answer was for. Loading and the error are read off
  // it rather than set at the start of each fetch, so a new board or a retry
  // is "loading" from its first render with nothing to reset.
  const request = `${board}:${period}:${attempt}`;
  const [settled, setSettled] = useState<{ request: string; error: string } | null>(null);
  const loading = settled?.request !== request;
  const error = settled?.request === request ? settled.error : "";
  const [me, setMe] = useState<Me | null>(null);
  const [playOpen, setPlayOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void getMe().then((m) => live && setMe(m));
    void playFetch<PlayMe>("/api/play/me")
      .then((m) => live && setPlayOpen(m.open))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    fetch(`/api/leaderboard?board=${board}&period=${period}`, { headers: authHeaders(), signal: ctl.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : "Couldn't load the leaderboard.");
        setData(body as LeaderboardResponse);
        setSettled({ request, error: "" });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setSettled({ request, error: e instanceof Error ? e.message : "Couldn't load the leaderboard." });
      });
    return () => ctl.abort();
  }, [board, period, request]);

  const pick = (next: { board?: LeaderboardBoard; period?: LeaderboardPeriod }) => {
    const p = new URLSearchParams(params);
    if (next.board) p.set("board", next.board);
    if (next.period) p.set("period", next.period);
    if (p.get("period") === "all") p.delete("period");
    setParams(p, { replace: true });
  };
  const open = (username: string) => navigate(`/profile/view/@${username}`);

  // What is drawn belongs to the board asked for; a response still in flight
  // for the previous one would otherwise show its numbers under the new name.
  const shown = data && data.board === board && data.period === period ? data : null;
  const rows = shown?.rows ?? [];
  const podium = rows.slice(0, 3);
  const rest = rows.slice(3);
  const myId = me?.id;
  const meOnList = !!myId && rows.some((r) => r.user.id === myId);

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-(--bg) text-(--text)">
      <motion.div
        variants={PAGE}
        initial={__FERN__ && !still ? "hidden" : false}
        animate="shown"
        className={__FERN__ ? FERN_PAGE : "mx-auto flex w-full max-w-2xl flex-col gap-4 px-5 pt-8 pb-16 sm:px-8"}
      >
        <motion.header variants={BLOCK}>
          <h1 className={__FERN__ ? FERN_PAGE_TITLE : "text-base font-semibold text-(--bright-text)"}>Leaderboards</h1>
          <p className={`mt-1 text-(--text-muted) ${__FERN__ ? "text-[13px]" : "text-xs"}`}>
            The top 50 on each board, refreshed every minute.
            {playOpen && (
              <>
                {" "}
                <Link to="/p" className="font-medium text-(--accent) hover:underline">
                  Each game's own boards are in Playables.
                </Link>
              </>
            )}
          </p>
        </motion.header>

        <motion.div variants={BLOCK} className="flex flex-wrap items-center gap-2" role="group" aria-label="Board">
          {LEADERBOARD_BOARDS.map((b) => {
            const on = b.id === board;
            const Icon = ICONS[b.id];
            return (
              <button
                key={b.id}
                type="button"
                aria-pressed={on}
                onClick={() => pick({ board: b.id })}
                className={__FERN__ ? (on ? CHIP_ON : FERN_CHIP) : on ? CHERRI_CHIP_ON : CHERRI_CHIP}
              >
                {__FERN__ && on && <Glide id="leaderboard-board" />}
                <Icon size={14} className="relative z-10" />
                <span className="relative z-10">{b.label}</span>
              </button>
            );
          })}
        </motion.div>

        <motion.div variants={BLOCK} className="max-w-xs">
          <ElasticSlider
            label="Period"
            options={PERIODS.map((p) => ({ ...p, disabled: p.id === "week" && !weekly }))}
            value={period}
            onChange={(id) => pick({ period: id })}
          />
        </motion.div>

        {error && (
          <motion.div variants={BLOCK} className={`${ERROR_BANNER} flex items-center justify-between gap-3`}>
            <span>{error}</span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className={btnDense(BTN_SECONDARY)}>
              Retry
            </button>
          </motion.div>
        )}

        {!shown && loading && (
          <p className="py-16 text-center text-sm text-(--text-muted)">
            <span className={__FERN__ ? "shimmer" : ""}>Loading the leaderboard…</span>
          </p>
        )}

        {shown && rows.length === 0 && (
          <p className="py-16 text-center text-sm text-(--text-muted)">
            {period === "week" ? "Nobody is on this board this week yet." : "Nobody is on this board yet."}
          </p>
        )}

        {shown && rows.length > 0 && (
          <motion.div
            variants={BLOCK}
            className={`flex flex-col gap-4 transition-opacity ${loading ? "opacity-60" : ""}`}
          >
            {/* Second, first, third: the winner stands in the middle. */}
            <div className="grid grid-cols-3 items-start gap-2 sm:gap-3">
              {[podium[1], podium[0], podium[2]].map((row, i) =>
                row ? (
                  <PodiumCard
                    key={row.user.id}
                    row={row}
                    board={board}
                    mine={row.user.id === myId}
                    onOpen={() => open(row.user.username)}
                  />
                ) : (
                  <span key={`empty-${i}`} />
                ),
              )}
            </div>

            {rest.length > 0 && (
              <div className={`${CARD} overflow-hidden py-1`}>
                {rest.map((row) => (
                  <ListRow
                    key={row.user.id}
                    row={row}
                    board={board}
                    mine={row.user.id === myId}
                    onOpen={() => open(row.user.username)}
                  />
                ))}
              </div>
            )}

            {me && !meOnList && (
              <div className={`${CARD} sticky bottom-3 overflow-hidden ${__FERN__ ? "shadow-[0_14px_32px_rgb(0_0_0/0.4)]" : "shadow-lg"}`}>
                {shown.me ? (
                  <ListRow
                    row={{
                      rank: shown.me.rank,
                      value: shown.me.value,
                      user: { id: me.id, username: me.username, display: me.display ?? me.username, pfp: me.pfp ?? "" },
                    }}
                    board={board}
                    mine
                    onOpen={() => open(me.username)}
                  />
                ) : (
                  <p className="px-4 py-3 text-xs text-(--text-muted)">
                    {period === "week" ? "You're not on this board this week yet." : "You're not on this board yet."}
                  </p>
                )}
              </div>
            )}
          </motion.div>
        )}
      </motion.div>
    </div>
  );
}
