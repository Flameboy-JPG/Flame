import { memo } from "react";
import { Dices, Lock, MessageCircle } from "lucide-react";
import { playGame } from "../../lib/playGames";
import { ACCENT_TAG, BTN_PRIMARY, BTN_SECONDARY, CARD, btnDense } from "../../lib/ui";

type Card = {
  matchId: string;
  game: string;
  status: "lobby" | "active" | "done" | "abandoned";
  public: boolean;
  stake: number;
  thread: string | null;
  seats: string[];
  max: number;
  winners: string[];
  draw: boolean;
  /** Past the week it was kept: nothing left to open. */
  gone?: boolean;
};

function parse(json: string): Card | null {
  try {
    return JSON.parse(json) as Card;
  } catch {
    return null;
  }
}

function statusLine(c: Card): string {
  if (c.status === "abandoned") return "Called off";
  if (c.status === "done") {
    if (c.draw) return "Ended in a draw";
    return c.winners.length ? `${c.winners.join(" and ")} won` : "Finished";
  }
  if (c.status === "active") return "In play";
  return `Waiting for players · ${c.seats.length}/${c.max}`;
}

/** A match's card in #playables. The code never rides on it: a code room is only joined
 * by being given the code, so its card only offers the thread, which is public anyway. */
const PlayCard = memo(function PlayCard({
  json,
  onOpen,
  onThread,
}: {
  json: string;
  onOpen: (matchId: string, join?: boolean) => void;
  onThread: (room: string, closed: boolean) => void;
}) {
  const c = parse(json);
  if (!c) return null;
  const live = c.status === "lobby" || c.status === "active";
  const canJoin = c.public && c.status === "lobby" && c.seats.length < c.max;
  return (
    <div className={`${CARD} mt-1 flex max-w-md flex-col gap-2`}>
      <div className="flex items-center gap-2">
        <Dices size={16} className="shrink-0 text-(--accent)" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-(--bright-text)">
          {playGame(c.game)?.title ?? c.game}
        </span>
        {!c.public && (
          <span className={`${ACCENT_TAG} flex shrink-0 items-center gap-1`}>
            <Lock size={12} />
            Private room
          </span>
        )}
        {c.stake > 0 && <span className={`${ACCENT_TAG} shrink-0`}>{c.stake} coins</span>}
      </div>
      {c.seats.length > 0 && <p className="truncate text-xs text-(--text)">{c.seats.join(", ")}</p>}
      <p className="text-[11px] text-(--text-muted)">{statusLine(c)}</p>
      {!c.gone && (
        <div className="flex flex-wrap gap-2">
          {canJoin && (
            <button type="button" onClick={() => onOpen(c.matchId, true)} className={btnDense(BTN_PRIMARY)}>
              Join
            </button>
          )}
          {c.public && !canJoin && (
            <button type="button" onClick={() => onOpen(c.matchId)} className={btnDense(BTN_SECONDARY)}>
              {live ? "Watch" : "See the board"}
            </button>
          )}
          {c.thread && (
            <button
              type="button"
              onClick={() => onThread(c.thread!, !live)}
              className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}
            >
              <MessageCircle size={14} />
              Thread
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export default PlayCard;
