import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Trash2, Trophy } from "lucide-react";
import DecoratedAvatar from "../DecoratedAvatar";
import { useUsernameStyle } from "../NameTag";
import { confirmDialog } from "../../lib/dialog";
import { getMyPermissions } from "../../lib/me";
import { PERMISSIONS, can } from "../../lib/permissions";
import { playFetch, type PlayBoardData, type PlayBoardRow } from "../../lib/play";
import { PLAY_GAMES, boardValueText, playBoards, type PlayGame } from "../../lib/playGames";
import { ACCENT_TAG, BTN_ICON, CARD, ERROR_BANNER, FERN_CHIP, FERN_CHIP_ON } from "../../lib/ui";

const TEXT = __FERN__ ? "text-[13px]" : "text-xs";
const CHIP = __FERN__
  ? FERN_CHIP
  : "flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)";
const CHIP_ON = __FERN__
  ? FERN_CHIP_ON
  : "flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-(--accent) bg-(--accent) px-3 text-xs font-semibold text-black";

function Row({
  row,
  game,
  board,
  mine,
  onOpen,
  onRemove,
}: {
  row: PlayBoardRow;
  game: PlayGame;
  board: string;
  mine: boolean;
  onOpen: () => void;
  onRemove: (() => void) | null;
}) {
  const style = useUsernameStyle(row.user.username);
  return (
    <div className={`flex items-center transition-colors ${mine ? "bg-(--accent)/10 hover:bg-(--accent)/15" : "hover:bg-(--bg-3)"}`}>
    <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left">
      <span className="w-7 shrink-0 text-right text-xs font-semibold tabular-nums text-(--text-muted)">{row.rank}</span>
      <DecoratedAvatar src={row.user.pfp} size={28} username={row.user.username} animateOnHover />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className={`truncate font-medium text-(--bright-text) ${TEXT}`} style={style}>
          {row.user.display || row.user.username}
        </span>
        {mine && <span className={`${ACCENT_TAG} shrink-0`}>You</span>}
      </span>
      <span className={`shrink-0 font-semibold tabular-nums text-(--bright-text) ${TEXT}`}>{boardValueText(game, board, row.value)}</span>
    </button>
    {onRemove && (
      <button type="button" onClick={onRemove} aria-label={`Remove ${row.user.username} from this board`} title={`Remove ${row.user.username} from this board`} className={`${BTN_ICON} mr-1 shrink-0`}>
        <Trash2 size={14} />
      </button>
    )}
    </div>
  );
}

/** The boards of whichever games have them. Word Spy doesn't: it's a party game with
 * nothing to rank, and it's left out of the chips. */
export default function PlayBoards({ meId }: { meId: string | null }) {
  const navigate = useNavigate();
  const games = useMemo(() => PLAY_GAMES.filter((g) => playBoards(g).length), []);
  const [gameId, setGameId] = useState(games[0]?.id ?? "");
  const game = games.find((g) => g.id === gameId) ?? games[0];
  const boards = useMemo(() => (game ? playBoards(game) : []), [game]);
  const [boardId, setBoardId] = useState("");
  const board = boards.find((b) => b.id === boardId) ?? boards[0];
  const [week, setWeek] = useState(false);
  const [state, setState] = useState<{ key: string; data: PlayBoardData | null; error: string } | null>(null);
  const [staff, setStaff] = useState(false);
  const [removed, setRemoved] = useState(0);

  useEffect(() => {
    let live = true;
    void getMyPermissions().then((p) => live && setStaff(!!p && can(p.permissions, PERMISSIONS.MANAGE_PROFILES)));
    return () => {
      live = false;
    };
  }, []);

  const period = board?.period && week ? "week" : "all";
  const key = game && board ? `${game.id}:${board.id}:${period}` : "";

  useEffect(() => {
    if (!key || !game || !board) return;
    let live = true;
    void playFetch<PlayBoardData>(`/api/play/boards?game=${game.id}&board=${board.id}&period=${period}`)
      .then((data) => live && setState({ key, data, error: "" }))
      .catch((e: unknown) => live && setState({ key, data: null, error: e instanceof Error ? e.message : "Couldn't load that board." }));
    return () => {
      live = false;
    };
  }, [key, game, board, period, removed]);

  const remove = async (row: PlayBoardRow) => {
    if (!game || !board) return;
    const ok = await confirmDialog({
      message: `Take ${row.user.username} off this board? Their ${game.kind === "duel" ? "rating and record" : "runs"} here are deleted. It's written to the audit log.`,
      danger: true,
    });
    if (!ok) return;
    try {
      await playFetch("/api/mod/play/remove-score", { game: game.id, board: board.id, userId: row.user.id });
      setRemoved((n) => n + 1);
    } catch (e) {
      setState({ key, data: null, error: e instanceof Error ? e.message : "Couldn't remove that." });
    }
  };

  if (!game || !board) return null;
  const shown = state?.key === key ? state : null;
  const rows = shown?.data?.rows ?? [];

  return (
    <section className="flex flex-col gap-2">
      <h2 className={`flex items-center gap-1.5 font-semibold text-(--bright-text) ${TEXT}`}>
        <Trophy size={14} />
        Leaderboards
      </h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Game">
        {games.map((g) => (
          <button key={g.id} type="button" aria-pressed={g.id === game.id} onClick={() => setGameId(g.id)} className={g.id === game.id ? CHIP_ON : CHIP}>
            {g.title}
          </button>
        ))}
      </div>
      {(boards.length > 1 || board.period) && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Board">
          {boards.length > 1 &&
            boards.map((b) => (
              <button key={b.id} type="button" aria-pressed={b.id === board.id} onClick={() => setBoardId(b.id)} className={b.id === board.id ? CHIP_ON : CHIP}>
                {b.label}
              </button>
            ))}
          {board.period && (
            <button type="button" aria-pressed={week} onClick={() => setWeek((w) => !w)} className={week ? CHIP_ON : CHIP}>
              This week
            </button>
          )}
        </div>
      )}
      {shown?.error && <div className={ERROR_BANNER}>{shown.error}</div>}
      {shown?.data && !rows.length && (
        <p className="py-6 text-center text-xs text-(--text-muted)">
          {game.kind === "duel" ? "Nobody has played 10 ranked games yet." : "Nobody is on this board yet."}
        </p>
      )}
      {rows.length > 0 && (
        <div className={`${CARD} overflow-hidden !p-0 py-1`}>
          {rows.map((r) => (
            <Row
              key={r.user.id}
              row={r}
              game={game}
              board={board.id}
              mine={r.user.id === meId}
              onOpen={() => navigate(`/profile/view/@${r.user.username}`)}
              onRemove={staff && game.kind !== "group" ? () => void remove(r) : null}
            />
          ))}
        </div>
      )}
      {shown?.data?.me && !rows.some((r) => r.rank === shown.data?.me?.rank) && (
        <p className="text-center text-xs text-(--text-muted)">
          You're {boardValueText(game, board.id, shown.data.me.value)}, number {shown.data.me.rank}.
        </p>
      )}
    </section>
  );
}
