import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { Bomb, Building2, Castle, CircleDot, Crown, Dice5, Dices, Disc3, RefreshCw, Ship, Spade, Sparkles, SpellCheck, Swords, Users, VenetianMask, Wifi, type LucideIcon } from "lucide-react";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { formDialog } from "../../lib/dialog";
import { BRAND } from "../../lib/brand";
import { SCHEME } from "../../lib/internalPages";
import {
  PlayApiError,
  joinPlay,
  nameRoll,
  playFetch,
  setNameRoll,
  type PlayLive,
  type PlayMatch,
  type PlayMe,
  type PlayNearby,
} from "../../lib/play";
import { DEFAULT_TURN, PLAY_GAMES, TURN_CHOICES, playGame, type PlayGame } from "../../lib/playGames";
import {
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  ERROR_BANNER,
  FERN_PAGE_TITLE,
  FERN_PAGE_WIDE,
  INPUT,
  btnDense,
} from "../../lib/ui";
import { useSpotlight } from "../../v2/Fx";
import MatchRoom from "./MatchRoom";
import PlayBoards from "./PlayBoards";

const LIVE_POLL_MS = 10_000;
const TEXT = __FERN__ ? "text-[13px]" : "text-xs";

const GAME_ICONS: Record<string, LucideIcon> = {
  connect4: CircleDot,
  rentday: Building2,
  chess: Castle,
  seabattle: Ship,
  dailyword: SpellCheck,
  minesweeper: Bomb,
  lastcard: Spade,
  wordspy: VenetianMask,
  liarsdice: Dice5,
  checkers: Crown,
  reversi: Disc3,
};
const KIND_ICONS: Record<PlayGame["kind"], LucideIcon> = { group: Users, duel: Swords, solo: Bomb };
const SHELVES: { kind: PlayGame["kind"]; title: string }[] = [
  { kind: "group", title: "Group games" },
  { kind: "duel", title: "Duels" },
  { kind: "solo", title: "On your own" },
];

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

type Notice = { text: string; signup: boolean; inGame: string | null };

const STAKES = ["0", "50", "100", "500", "1000"];

// Once a page load: it only finds anything the first visit after signing up.
let claimed = false;

/** Playables itself: the code box, what's live and the games, or the match that's open.
 * Whoever mounts it owns which match that is, so the page can keep it in the address
 * and chat can keep it in a pane. */
export default function PlayHub({
  matchId,
  code,
  joinId,
  onOpen,
}: {
  matchId: string | null;
  code: string | null;
  /** A public match to sit down at as soon as this opens. */
  joinId?: string | null;
  onOpen: (id: string | null, code?: string | null) => void;
}) {
  const navigate = useNavigate();
  const still = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const grid = useSpotlight<HTMLDivElement>();
  const [me, setMe] = useState<PlayMe | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [typed, setTyped] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [live, setLive] = useState<PlayLive[]>([]);
  const [mine, setMine] = useState<{ id: string; game: string; status: string }[]>([]);
  const [nearby, setNearby] = useState<PlayNearby[]>([]);
  const [busy, setBusy] = useState(false);
  const signedIn = me?.kind === "user";

  const loadMe = useCallback(async () => {
    setUnreachable(false);
    try {
      setMe(await playFetch<PlayMe>(`/api/play/me?roll=${nameRoll()}`));
    } catch {
      // Not the same as closed: on a filtered network this is the difference between
      // "come back later" and "this network is blocking us".
      setUnreachable(true);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMe();
  }, [loadMe]);

  // What they did as a guest in this browser comes with them when they sign up.
  useEffect(() => {
    if (me?.kind !== "user" || !me.open || claimed) return;
    claimed = true;
    void playFetch("/api/play/claim", {}).catch(() => {});
  }, [me]);

  const signUp = useCallback(() => {
    // Fern signs in with a dialog the shell draws; asking the shell for the login
    // address opens it and leaves this tab where it is.
    if (__FERN__ && window.__cherriNavigate) window.__cherriNavigate(`${SCHEME}login?register=1`);
    else navigate(`/login?register=1&next=${encodeURIComponent(matchId ? `/p?m=${matchId}` : "/p")}`);
  }, [matchId, navigate]);

  const show = (e: unknown) => {
    // The notice is at the top, and the games that can fail are further down the page.
    root.current?.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
    setNotice({
      text: e instanceof Error ? e.message : "Something went wrong. Try again.",
      signup: e instanceof PlayApiError && e.signup,
      inGame: e instanceof PlayApiError ? e.inGame : null,
    });
  };

  const join = useCallback(
    async (body: { code?: string; id?: string }) => {
      setBusy(true);
      setNotice(null);
      try {
        const match = await joinPlay(body);
        if (match) onOpen(match.id, body.code ?? null);
      } catch (e) {
        show(e);
      } finally {
        setBusy(false);
      }
    },
    [onOpen],
  );

  // A shared link, or Join on a card. A code that's already been used this visit leaves matchId set.
  const tried = useRef(false);
  useEffect(() => {
    if (!me?.open || tried.current || matchId || !(code || joinId)) return;
    tried.current = true;
    // Handed back at once: chat remounts this, and a later visit mustn't sit them down again.
    if (!code) onOpen(null);
    void join(code ? { code } : { id: joinId! });
  }, [me, matchId, code, joinId, onOpen, join]);

  const loadLists = useCallback(() => {
    void playFetch<{ matches: PlayLive[] }>("/api/play/live")
      .then((out) => setLive(out.matches))
      .catch(() => {});
    void playFetch<{ matches: { id: string; game: string; status: string }[] }>("/api/play/mine")
      .then((out) => setMine(out.matches))
      .catch(() => {});
    void playFetch<{ matches: PlayNearby[] }>(`/api/play/nearby?site=${BRAND}`)
      .then((out) => setNearby(out.matches))
      .catch(() => {});
  }, []);
  const listing = !!me?.open && !matchId;
  useEffect(() => {
    if (listing) loadLists();
  }, [listing, loadLists]);
  useVisiblePoll(loadLists, listing ? LIVE_POLL_MS : null, root);

  const create = async (game: PlayGame) => {
    const fields = [
      ...(game.boards?.length
        ? [{
            kind: "choice" as const,
            key: "board",
            label: game.boardLabel ?? "Version",
            options: game.boards.map((b) => ({ value: b.id, label: b.label, ...(b.sub ? { sub: b.sub } : {}) })),
            defaultValue: game.boards[0].id,
          }]
        : []),
      ...(game.turnClock
        ? [{
            kind: "choice" as const,
            key: "turn",
            label: "Time per turn",
            options: TURN_CHOICES.map((s) => ({ value: String(s), label: s === 60 ? "1 minute" : `${s} seconds` })),
            defaultValue: String(DEFAULT_TURN),
          }]
        : []),
      ...(game.kind === "solo" && !game.roomToo
        ? []
        : [{
            kind: "choice" as const,
            key: "visibility",
            label: "Who can join",
            options: [
              ...(game.kind === "solo" ? [{ value: "solo", label: "Just me", sub: "A run for the leaderboard." }] : []),
              { value: "private", label: "Code room", sub: "Only people you give the code to. Guests are welcome." },
              {
                value: "network",
                label: "Code room, findable nearby",
                sub: "Also lists the game for people on this network, with no names. At a school that can be a lot of people.",
              },
              { value: "public", label: "Public match", sub: "Anyone signed in can join, and chat can see it." },
            ],
            defaultValue: game.kind === "solo" ? "solo" : "private",
          }]),
      ...(game.stakes && signedIn
        ? [{
            kind: "choice" as const,
            key: "stake",
            label: "Play for coins",
            options: STAKES.map((s) => ({
              value: s,
              label: s === "0" ? "No stakes" : `${s} each`,
              ...(s === "0" ? {} : { sub: "Everyone puts this in. The winner takes the pot, less 10%." }),
            })),
            defaultValue: "0",
          }]
        : []),
    ];
    let values: Record<string, string> = {};
    if (fields.length) {
      const picked = await formDialog({ title: game.title, fields, confirmText: "Create" });
      if (!picked) return;
      values = picked;
    }
    setBusy(true);
    setNotice(null);
    try {
      const out = await playFetch<{ match: PlayMatch }>("/api/play/matches", {
        game: game.id,
        roll: nameRoll(),
        site: BRAND,
        ...(values.board ? { board: values.board } : {}),
        ...(values.turn ? { turn: Number(values.turn) } : {}),
        ...(values.visibility && values.visibility !== "solo" ? { visibility: values.visibility } : {}),
        ...(values.stake && values.stake !== "0" ? { stake: Number(values.stake) } : {}),
      });
      onOpen(out.match.id, out.match.code);
    } catch (e) {
      show(e);
    } finally {
      setBusy(false);
    }
  };

  const reroll = () => {
    setNameRoll(nameRoll() + 1);
    void loadMe();
  };

  if (matchId)
    return (
      <div ref={root} className="h-full">
        <MatchRoom id={matchId} code={code} onClose={() => onOpen(null)} onSignUp={signUp} signedIn={signedIn} />
      </div>
    );

  if (unreachable)
    return (
      <div ref={root} className="flex h-full flex-col items-center justify-center gap-3 bg-(--bg) p-6 text-center text-sm text-(--text-muted)">
        <p>Couldn't reach the server. Check your connection and try again.</p>
        <button type="button" onClick={() => void loadMe()} className={BTN_SECONDARY}>
          Try again
        </button>
      </div>
    );

  // Nothing yet: drawing the page first would ask for lists a closed Playables refuses.
  if (!me) return <div ref={root} className="h-full bg-(--bg)" />;

  if (!me.open)
    return (
      <div ref={root} className="flex h-full items-center justify-center bg-(--bg) p-6 text-center text-sm text-(--text-muted)">
        Playables isn't open yet. Check back soon.
      </div>
    );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typed.trim()) void join({ code: typed.trim() });
  };

  return (
    <div ref={root} className="h-full overflow-y-auto overflow-x-hidden bg-(--bg) text-(--text)">
      <motion.div
        variants={PAGE}
        initial={__FERN__ && !still ? "hidden" : false}
        animate="shown"
        className={__FERN__ ? FERN_PAGE_WIDE : "mx-auto flex w-full max-w-4xl flex-col gap-4 px-5 pt-8 pb-16 sm:px-8"}
      >
        <motion.header variants={BLOCK} className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className={__FERN__ ? FERN_PAGE_TITLE : "text-base font-semibold text-(--bright-text)"}>Playables</h1>
            <p className={`mt-1 text-(--text-muted) ${TEXT}`}>Games to play with friends in the room, or anyone in chat.</p>
          </div>
          {me && me.kind !== "user" && me.name && (
            <div className="flex items-center gap-1">
              <span className={`text-(--text-muted) ${TEXT}`}>
                Playing as <span className="font-semibold text-(--bright-text)">{me.name}</span>
              </span>
              <button type="button" onClick={reroll} aria-label="Pick another name" title="Pick another name" className={BTN_ICON}>
                <RefreshCw size={14} />
              </button>
              <button type="button" onClick={signUp} className={btnDense(BTN_PRIMARY)}>
                Sign up
              </button>
            </div>
          )}
        </motion.header>

        <motion.form variants={BLOCK} onSubmit={submit} className={`${CARD} flex flex-col gap-2 sm:flex-row sm:items-center`}>
          <label htmlFor="play-code" className={`shrink-0 font-semibold text-(--bright-text) ${TEXT}`}>
            Got a code?
          </label>
          <input
            id="play-code"
            value={typed}
            onChange={(e) => setTyped(e.target.value.toUpperCase())}
            placeholder="KTRXM"
            maxLength={7}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className={`${INPUT} tracking-widest`}
          />
          <button type="submit" disabled={busy || !typed.trim()} className={`${BTN_PRIMARY} shrink-0`}>
            Join
          </button>
        </motion.form>

        {notice && (
          <motion.div variants={BLOCK} className={`${ERROR_BANNER} flex items-center justify-between gap-3`} role="alert">
            <span>{notice.text}</span>
            {notice.inGame && (
              <button type="button" onClick={() => onOpen(notice.inGame)} className={`${btnDense(BTN_PRIMARY)} shrink-0`}>
                Go to it
              </button>
            )}
            {notice.signup && (
              <button type="button" onClick={signUp} className={`${btnDense(BTN_PRIMARY)} shrink-0`}>
                Sign up
              </button>
            )}
          </motion.div>
        )}

        {mine.length > 0 && (
          <motion.section variants={BLOCK} className="flex flex-col gap-2">
            <h2 className={`font-semibold text-(--bright-text) ${TEXT}`}>Your games</h2>
            {mine.map((m) => (
              <button key={m.id} type="button" onClick={() => onOpen(m.id)} className={`${CARD} flex items-center justify-between gap-3 text-left transition-colors hover:bg-(--bg-3)`}>
                <span className={`min-w-0 truncate text-(--bright-text) ${TEXT}`}>{playGame(m.game)?.title ?? m.game}</span>
                <span className="shrink-0 text-[11px] text-(--text-muted)">{m.status === "lobby" ? "Waiting to start" : "In play"}</span>
              </button>
            ))}
          </motion.section>
        )}

        {nearby.length > 0 && (
          <motion.section variants={BLOCK} className="flex flex-col gap-2">
            <h2 className={`flex items-center gap-1.5 font-semibold text-(--bright-text) ${TEXT}`}>
              <Wifi size={14} />
              May be nearby
            </h2>
            <p className="text-[11px] text-(--text-muted)">Rooms on this network. This can miss people, or show people who aren't close.</p>
            {nearby.map((m) => (
              <div key={m.id} className={`${CARD} flex items-center justify-between gap-3`}>
                <span className="min-w-0">
                  <span className={`block truncate font-medium text-(--bright-text) ${TEXT}`}>{playGame(m.game)?.title ?? m.game}</span>
                  <span className="block truncate text-[11px] text-(--text-muted)">
                    {m.open === 1 ? "1 open seat" : `${m.open} open seats`}
                    {m.stake > 0 ? ` · ${m.stake} coins each` : ""}
                  </span>
                </span>
                <button type="button" disabled={busy || m.open === 0} onClick={() => void join({ id: m.id })} className={`${btnDense(BTN_PRIMARY)} shrink-0`}>
                  Join
                </button>
              </div>
            ))}
          </motion.section>
        )}

        {live.length > 0 && (
          <motion.section variants={BLOCK} className="flex flex-col gap-2">
            <h2 className={`flex items-center gap-1.5 font-semibold text-(--bright-text) ${TEXT}`}>
              <Sparkles size={14} />
              Live now
            </h2>
            {live.map((m) => {
              const filling = m.status === "lobby" && m.seats.length < m.max;
              return (
                <div key={m.id} className={`${CARD} flex items-center justify-between gap-3`}>
                  <span className="min-w-0">
                    <span className={`block truncate font-medium text-(--bright-text) ${TEXT}`}>{playGame(m.game)?.title ?? m.game}</span>
                    <span className="block truncate text-[11px] text-(--text-muted)">
                      {m.seats.map((s) => s.name).join(", ")} · {m.seats.length}/{m.max}
                    </span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => void join({ id: m.id })} className={`${btnDense(filling ? BTN_PRIMARY : BTN_SECONDARY)} shrink-0`}>
                    {filling ? "Join" : "Watch"}
                  </button>
                </div>
              );
            })}
          </motion.section>
        )}

        <motion.section variants={BLOCK} className="flex flex-col gap-2">
          <h2 className={`flex items-center gap-1.5 font-semibold text-(--bright-text) ${TEXT}`}>
            <Dices size={14} />
            Games
          </h2>
          <div ref={grid} className="flex flex-col gap-4">
            {SHELVES.map((shelf) => (
              <section key={shelf.kind} aria-label={shelf.title} className="flex flex-col gap-2">
                <h3 className="text-[11px] text-(--text-muted)">{shelf.title}</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {PLAY_GAMES.filter((g) => g.kind === shelf.kind).map((g) => {
                    const Icon = GAME_ICONS[g.id] ?? KIND_ICONS[g.kind];
                    return (
                      <button
                        key={g.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void create(g)}
                        className={`${__FERN__ ? "spot " : ""}${CARD} flex flex-col gap-1.5 text-left transition-colors hover:bg-(--bg-3) disabled:opacity-50 disabled:pointer-events-none`}
                      >
                        <span className="flex items-center gap-2">
                          <Icon size={16} className="shrink-0 text-(--accent)" />
                          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-(--bright-text)">{g.title}</span>
                          <span className="shrink-0 text-[11px] text-(--text-muted)">{g.players}</span>
                        </span>
                        <span className={`text-(--text-muted) ${TEXT}`}>{g.tagline}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </motion.section>

        <motion.div variants={BLOCK}>
          <PlayBoards meId={me?.id ?? null} />
        </motion.div>
      </motion.div>
    </div>
  );
}
