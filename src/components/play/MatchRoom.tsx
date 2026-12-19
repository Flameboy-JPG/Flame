import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, Copy, Crown, Link2, LogOut, MessageCircle, Send, X } from "lucide-react";
import DecoratedAvatar from "../DecoratedAvatar";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { choiceDialog, confirmDialog } from "../../lib/dialog";
import {
  PlayApiError,
  clockText,
  joinPlay,
  playChatLink,
  playFetch,
  playShareUrl,
  playToken,
  resultLine,
  type PlayMatch,
  type PlaySeat,
} from "../../lib/play";
import { QUICK_CHAT, boardValueText, playBoards, playGame } from "../../lib/playGames";
import { ACCENT_TAG, BTN_ICON, BTN_PRIMARY, BTN_SECONDARY, CARD, ERROR_BANNER, INPUT, btnCta, btnDense } from "../../lib/ui";
import { openLiveSocket, type LiveSocket } from "../../lib/ws";
import { BOARDS } from "./boards";
import MatchThread from "./MatchThread";

const POLL_MS = 2_500;
const SAID_MS = 4_000;
const TEXT = __FERN__ ? "text-[13px]" : "text-xs";

// A board that fills the room is laid out for about this much space. Given more, the room zooms as a
// whole, so its text and panels keep their size against the board instead of looking tiny beside it.
const ROOM_W = 1370;
const ROOM_H = 890;
const ROOM_MAX_ZOOM = 1.35;

function useRoomZoom(room: React.RefObject<HTMLElement | null>, on: boolean): number {
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    // The parent, because the zoom changes the room's own measurements.
    const box = room.current?.parentElement;
    if (!on || !box) return;
    const measure = () => setZoom(Math.min(ROOM_MAX_ZOOM, Math.max(1, Math.min(box.clientWidth / ROOM_W, box.clientHeight / ROOM_H))));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    return () => seen.disconnect();
  }, [room, on]);
  return on ? zoom : 1;
}

/** Its own leaf: a countdown that ticks in the room would redraw the board twice a second. */
function Countdown({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 500);
    return () => clearInterval(timer);
  }, []);
  const left = at - now;
  return (
    <span className={`shrink-0 font-semibold tabular-nums ${TEXT} ${left < 10_000 ? "text-rose-400" : "text-(--bright-text)"}`}>
      {clockText(left)}
    </span>
  );
}

function SeatAvatar({ seat, size }: { seat: PlaySeat; size: number }) {
  if (seat.username) return <DecoratedAvatar src={seat.pfp ?? ""} size={size} username={seat.username} />;
  return (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full bg-(--bg-3) text-xs font-semibold text-(--text)"
      aria-hidden="true"
    >
      {seat.name.slice(0, 1)}
    </span>
  );
}

/** A match's live picture: the socket when it works, polling when it doesn't, because
 * school filters block websockets and that is who plays here. The newest version wins,
 * so a slow poll can't put an old board back. */
function useLiveMatch(id: string, code: string | null, root: React.RefObject<HTMLElement | null>) {
  const [match, setMatch] = useState<PlayMatch | null>(null);
  const [gone, setGone] = useState("");
  const [said, setSaid] = useState<{ seat: number; phrase: number } | null>(null);
  const socket = useRef<LiveSocket | null>(null);
  const version = useRef(-1);

  const take = useCallback((next: PlayMatch) => {
    if (next.version < version.current) return;
    version.current = next.version;
    setMatch(next);
  }, []);

  const query = code ? `c=${encodeURIComponent(code)}` : "";
  const refresh = useCallback(
    async (since: number | null) => {
      const q = [since === null ? "" : `since=${since}`, query].filter(Boolean).join("&");
      try {
        const out = await playFetch<{ match?: PlayMatch; unchanged?: boolean }>(`/api/play/${id}${q ? `?${q}` : ""}`);
        if (out.match) take(out.match);
      } catch (e) {
        if (e instanceof PlayApiError && e.status === 404) setGone(e.message);
      }
    },
    [id, query, take],
  );

  useEffect(() => {
    // The first look, for the networks where the socket never opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(null);
  }, [refresh]);

  const live = !match || match.status === "lobby" || match.status === "active";
  // A watcher who sits down listens on a different key, so the socket is reopened.
  const seated = match?.you !== null && match?.you !== undefined;

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    let opened: LiveSocket | null = null;
    void playToken().then((token) => {
      if (cancelled || !token) return;
      const path = `/api/play/${id}/stream?token=${encodeURIComponent(token)}${query ? `&${query}` : ""}`;
      opened = openLiveSocket(path, {
        onMessage: (raw) => {
          const frame = raw as { type?: string; match?: PlayMatch; seat?: number; phrase?: number; reason?: string };
          if (frame.type === "play_view" && frame.match) take(frame.match);
          else if (frame.type === "play_say") {
            const line = { seat: frame.seat ?? 0, phrase: frame.phrase ?? 0 };
            setSaid(line);
            setTimeout(() => setSaid((now) => (now === line ? null : now)), SAID_MS);
          }
          else if (frame.type === "play_end") {
            // Only a clean end stops the retries: openLiveSocket retries after any close.
            opened?.close();
            socket.current = null;
            if (frame.reason === "kicked") setGone("The host removed you from this room");
            else if (frame.reason === "gone") setGone("That game has ended");
          }
        },
      });
      socket.current = opened;
    });
    return () => {
      cancelled = true;
      opened?.close();
      socket.current = null;
    };
  }, [id, query, live, seated, take]);

  useVisiblePoll(
    () => {
      if (!socket.current?.isOpen()) void refresh(version.current);
    },
    live ? POLL_MS : null,
    root,
  );

  return { match, gone, said, take };
}

export default function MatchRoom({
  id,
  code,
  onClose,
  onSignUp,
  signedIn,
}: {
  id: string;
  code: string | null;
  onClose: () => void;
  onSignUp: () => void;
  signedIn: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { match, gone, said: bubble, take } = useLiveMatch(id, code, root);
  // A board that's drawn in the lobby fills the room and lists its own players once it's going.
  const fullBoard = !!match?.view && match.game === "rentday";
  const zoom = useRoomZoom(root, fullBoard);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [friend, setFriend] = useState("");
  const [invited, setInvited] = useState("");
  const [sitting, setSitting] = useState(false);

  const call = useCallback(
    async (path: string, body: unknown) => {
      setError("");
      try {
        const out = await playFetch<{ match?: PlayMatch }>(path, body);
        if (out.match) take(out.match);
      } catch (e) {
        if (e instanceof PlayApiError && e.match) take(e.match);
        setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
      }
    },
    [take],
  );
  const act = useCallback((input: unknown) => void call(`/api/play/${id}/act`, { input }), [call, id]);

  const sit = async () => {
    setError("");
    setSitting(true);
    try {
      // By id for a public room: a code left in the address can belong to some other room.
      const out = await joinPlay(match?.visibility !== "public" && code ? { code } : { id });
      if (out) take(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setSitting(false);
    }
  };

  const copy = async (what: "code" | "link", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setError("Couldn't copy that. Your browser blocked it.");
    }
  };

  const ensureThread = useCallback(async () => {
    const out = await playFetch<{ thread: string | null }>(`/api/play/${id}/thread`, {});
    return out.thread;
  }, [id]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const username = friend.trim();
    if (!username) return;
    setError("");
    setInvited("");
    try {
      await playFetch(`/api/play/${id}/invite`, { username });
      setInvited(`Invited ${username.replace(/^@/, "")}`);
      setFriend("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send that invite.");
    }
  };

  const game = match ? playGame(match.game) : undefined;

  const sendToChat = async (roomCode: string) => {
    setError("");
    setInvited("");
    try {
      const channels = await playFetch<{ name: string; kind: string; canPost: boolean }[]>("/api/chat/channels");
      const usable = channels.filter((c) => c.kind === "text" && c.canPost);
      const picked = await choiceDialog({
        title: "Send to chat",
        message: "Anyone in that channel can join with the link.",
        options: usable.map((c) => ({ value: c.name, label: `#${c.name}` })),
        confirmText: "Send",
        note: false,
      });
      if (!picked) return;
      await playFetch(`/api/chat/channels/${encodeURIComponent(picked.value)}/messages`, {
        content: `Join my ${game?.title ?? "game"}: ${playChatLink(roomCode)}`,
      });
      setInvited(`Sent to #${picked.value}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send that.");
    }
  };

  const leave = async () => {
    if (match?.status === "active") {
      const stake = match.stake > 0 ? ` You'll lose your ${match.stake} coins.` : "";
      if (!(await confirmDialog({ message: `Leave this game? You can't come back to it.${stake}`, danger: true }))) return;
    }
    await call(`/api/play/${id}/leave`, {});
    onClose();
  };

  if (gone || !match) {
    return (
      <div ref={root} className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-(--text-muted)">{gone || "Loading the game…"}</p>
        {gone && (
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Back to Playables
          </button>
        )}
      </div>
    );
  }

  const Board = BOARDS[match.game];
  const seated = match.you !== null;
  const host = match.you === 0;
  const lobby = match.status === "lobby";
  const over = match.status === "done" || match.status === "abandoned";
  const [minSeats, maxSeats] = match.limits ?? [1, 1];
  const open = lobby ? maxSeats - match.seats.length : 0;
  // A code room is only joined by its code, so staff who came in from a report aren't offered a seat.
  const canSit = !seated && open > 0 && (match.visibility !== "private" || !!code);
  const signUpFirst = !signedIn && (match.visibility === "public" || match.stake > 0);
  const turn = typeof match.view?.turn === "number" ? (match.view.turn as number) : null;
  const myDelta = match.you === null ? null : match.seats[match.you]?.ratingDelta;
  // A solo run's result is its score: a time, or guesses.
  const scoreLine =
    game && match.result?.score !== undefined && match.seats.length === 1
      ? boardValueText(game, match.board && playBoards(game).some((b) => b.id === match.board) ? match.board : "today", match.result.score)
      : null;

  const resultControls = over && (
    <>
      <p className="text-base font-semibold text-(--bright-text)">{scoreLine ?? resultLine(match)}</p>
      {match.winnings > 0 && <p className="text-sm font-semibold text-(--accent)">+{match.winnings} coins</p>}
      {match.result?.offBoard && match.you !== null && (
        <p className="text-xs text-(--text-muted)">Not on the board: an account linked to yours played today's word first</p>
      )}
      {myDelta !== null && myDelta !== undefined && (
        <p className="text-xs text-(--text-muted)">
          Rating {myDelta >= 0 ? "+" : ""}
          {myDelta}
        </p>
      )}
      {!signedIn && seated && (
        <>
          <p className="text-xs text-(--text-muted)">
            {scoreLine ? `Sign up to put ${scoreLine} on the leaderboard.` : "Sign up to keep your wins and get on the leaderboards."}
          </p>
          <button type="button" onClick={onSignUp} className={BTN_PRIMARY}>
            Sign up
          </button>
        </>
      )}
      <button type="button" onClick={onClose} className={BTN_SECONDARY}>
        Back to Playables
      </button>
    </>
  );

  const lobbyControls = lobby && (
    <>
      {match.code && <p className="text-xs text-(--text-muted)">Share this code with whoever you're playing</p>}
      {match.code && <p className="text-3xl font-bold tracking-[0.3em] text-(--bright-text) tabular-nums">{match.code}</p>}
      {match.code && (
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" onClick={() => void copy("code", match.code!)} className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
            {copied === "code" ? <Check size={14} /> : <Copy size={14} />}
            Copy code
          </button>
          <button type="button" onClick={() => void copy("link", playShareUrl(match.code!))} className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
            {copied === "link" ? <Check size={14} /> : <Link2 size={14} />}
            Copy link
          </button>
          {signedIn && (
            <button type="button" onClick={() => void sendToChat(match.code!)} className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
              <Send size={14} />
              Send to chat
            </button>
          )}
        </div>
      )}
      {signedIn && seated && (
        <form onSubmit={(e) => void invite(e)} className="flex w-full max-w-xs flex-col gap-1">
          <div className="flex gap-2">
            <input
              value={friend}
              onChange={(e) => setFriend(e.target.value)}
              placeholder="Invite a friend by username"
              aria-label="Friend's username"
              autoComplete="off"
              spellCheck={false}
              className={INPUT}
            />
            <button type="submit" disabled={!friend.trim()} className={`${BTN_SECONDARY} shrink-0`}>
              Invite
            </button>
          </div>
        </form>
      )}
      {invited && <p className="text-[11px] text-(--text-muted)">{invited}</p>}
      {canSit && (
        <button type="button" disabled={sitting} onClick={signUpFirst ? onSignUp : () => void sit()} className={btnCta(BTN_PRIMARY)}>
          {signUpFirst ? "Sign up to join" : "Join game"}
        </button>
      )}
      {host ? (
        <button
          type="button"
          disabled={match.seats.length < minSeats}
          onClick={() => void call(`/api/play/${id}/start`, {})}
          className={btnCta(BTN_PRIMARY)}
        >
          {match.seats.length < minSeats ? `Waiting for ${minSeats - match.seats.length} more` : "Start game"}
        </button>
      ) : (
        <p className="text-xs text-(--text-muted)">Waiting for {match.seats[0]?.name} to start</p>
      )}
      {match.deadlineAt && (
        <p className="text-xs text-(--text-muted)">
          Closes in <Countdown at={match.deadlineAt} /> if it doesn't start
        </p>
      )}
      {match.turnSeconds && <p className="text-[11px] text-(--text-muted)">{match.turnSeconds === 60 ? "1 minute" : `${match.turnSeconds} seconds`} a turn</p>}
    </>
  );

  return (
    <div ref={root} style={zoom > 1 ? { zoom } : undefined} className="flex h-full min-h-0 flex-col overflow-hidden bg-(--bg) text-(--text)">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-(--border-4) px-2">
        <button type="button" onClick={onClose} aria-label="Back to Playables" title="Back to Playables" className={BTN_ICON}>
          <ArrowLeft size={16} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-(--bright-text)">{game?.title ?? match.game}</h2>
        {match.stake > 0 && <span className={`${ACCENT_TAG} shrink-0`}>{match.stake} coins each</span>}
        {match.status === "active" && match.ranked && <span className={`${ACCENT_TAG} shrink-0`}>Ranked</span>}
        {/* A solo run's deadline is an idle limit, not a clock to play against. */}
        {match.status === "active" && match.deadlineAt && match.seats.length > 1 && <Countdown at={match.deadlineAt} />}
        {!seated && !over && <span className={ACCENT_TAG}>Watching</span>}
        {seated && !over && (
          <button type="button" onClick={() => void leave()} aria-label="Leave game" title="Leave game" className={BTN_ICON}>
            <LogOut size={16} />
          </button>
        )}
      </header>

      <div className={`flex min-h-0 flex-1 flex-col overflow-y-auto md:overflow-hidden ${fullBoard ? "md:flex-row-reverse" : "md:flex-row"}`}>
        <main className={`flex min-w-0 flex-1 flex-col items-center gap-4 md:overflow-y-auto ${fullBoard ? "p-2 md:[container-type:size]" : "p-4"}`}>
          {error && <div className={`${ERROR_BANNER} w-full max-w-md`}>{error}</div>}

          {lobby && !match.view && <div className={`${CARD} flex w-full max-w-md flex-col items-center gap-3 text-center`}>{lobbyControls}</div>}

          {over && !fullBoard && <div className={`${CARD} flex w-full max-w-md flex-col items-center gap-2 text-center`}>{resultControls}</div>}

          {match.view && Board && (
            <Board
              match={match}
              view={match.view}
              act={act}
              lobby={lobby ? <div className="flex w-full max-w-md flex-col items-center gap-3 text-center">{lobbyControls}</div> : over && fullBoard ? <div className="flex w-full flex-col items-center gap-2 text-center">{resultControls}</div> : undefined}
            />
          )}
        </main>

        <aside className={`flex shrink-0 flex-col gap-3 border-t border-(--border-4) p-3 md:overflow-hidden md:border-t-0 ${fullBoard ? "md:w-60 md:border-r" : "md:w-72 md:border-l"}`}>
          <section aria-label="Players" className={`flex shrink-0 flex-col gap-1 md:max-h-[40%] md:overflow-y-auto ${fullBoard && !lobby ? "hidden" : ""}`}>
            {match.seats.map((s) => (
              <div
                key={s.seat}
                className={`relative flex items-center gap-2 rounded-lg px-2 py-1.5 ${turn === s.seat && match.status === "active" ? "bg-(--bg-3)" : ""} ${s.left ? "opacity-50" : ""}`}
              >
                <SeatAvatar seat={s} size={28} />
                <span className={`min-w-0 flex-1 truncate ${TEXT} text-(--bright-text)`}>
                  {s.name}
                  {match.you === s.seat && <span className="text-(--text-muted)"> (you)</span>}
                </span>
                {lobby && s.seat === 0 && <Crown size={14} className="shrink-0 text-(--accent)" aria-label="Host" />}
                {s.left && <span className="shrink-0 text-[11px] text-(--text-muted)">left</span>}
                {lobby && host && s.seat !== 0 && (
                  <button
                    type="button"
                    onClick={() => void call(`/api/play/${id}/kick`, { seat: s.seat })}
                    aria-label={`Remove ${s.name}`}
                    title={`Remove ${s.name}`}
                    className={BTN_ICON}
                  >
                    <X size={14} />
                  </button>
                )}
                {bubble?.seat === s.seat && (
                  <span className="absolute -top-2 right-2 rounded-full bg-(--accent) px-2 py-0.5 text-[11px] font-semibold text-black" role="status">
                    {QUICK_CHAT[bubble.phrase] ?? ""}
                  </span>
                )}
              </div>
            ))}
            {lobby && open > 0 && <p className="px-2 text-[11px] text-(--text-muted)">{open === 1 ? "1 open seat" : `${open} open seats`}</p>}
          </section>

          {seated && !over && match.seats.length > 1 && (
            <section aria-label="Quick chat" className="flex shrink-0 flex-col gap-1.5">
              <h3 className="flex items-center gap-1.5 text-[11px] text-(--text-muted)">
                <MessageCircle size={12} />
                Quick chat
              </h3>
              <div className="flex flex-wrap gap-1">
                {QUICK_CHAT.map((text, phrase) => (
                  <button
                    key={text}
                    type="button"
                    onClick={() => void call(`/api/play/${id}/say`, { phrase })}
                    className="rounded-full bg-(--bg-2) px-2 py-1 text-[11px] text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
                  >
                    {text}
                  </button>
                ))}
              </div>
            </section>
          )}

          {signedIn && (match.thread || (seated && game?.kind !== "solo") || (seated && match.seats.length > 1)) && (
            <div className="flex h-72 flex-col overflow-hidden rounded-lg border border-(--border-4) md:h-auto md:min-h-0 md:flex-1">
              <MatchThread room={match.thread} ensureRoom={seated ? ensureThread : undefined} closed={over} />
            </div>
          )}

          {!signedIn && (
            <p className="shrink-0 rounded-lg bg-(--bg-2) p-2 text-[11px] text-(--text-muted)">
              <button type="button" onClick={onSignUp} className="font-semibold text-(--accent) hover:underline">
                Sign up
              </button>{" "}
              to type in match threads, earn coins and climb the leaderboards.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
