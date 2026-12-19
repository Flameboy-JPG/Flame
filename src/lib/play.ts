import { appUrl } from "./assetUrl";
import { BRAND } from "./brand";
import { ensureDid } from "./deviceId";
import { confirmDialog } from "./dialog";
import { SCHEME } from "./internalPages";
import { getSessionToken } from "./session";

export type PlaySeat = {
  seat: number;
  name: string;
  username: string | null;
  pfp: string | null;
  guest: boolean;
  left: boolean;
  place: number | null;
  ratingDelta: number | null;
};

/** What the server says this seat may see. `legal` is what it may do; each board reads
 * the rest of it, since every game's is different. */
export type PlayView = { legal: unknown[]; [k: string]: unknown };

export type PlayMatch = {
  id: string;
  game: string;
  status: "lobby" | "active" | "done" | "abandoned";
  visibility: "private" | "network" | "public";
  board: string | null;
  stake: number;
  version: number;
  code: string | null;
  seats: PlaySeat[];
  you: number | null;
  /** The match's public thread, once it has one. */
  thread: string | null;
  /** Counts toward ratings, records and win boards. */
  ranked: boolean;
  limits: [number, number] | null;
  /** The host's time per turn. Null is the game's default. */
  turnSeconds: number | null;
  /** Null until it starts, unless the game's board is on show in the lobby. */
  view: PlayView | null;
  deadlineAt: number | null;
  result: { places: number[]; score?: number; offBoard?: boolean } | null;
  /** What this seat took from the pot. */
  winnings: number;
};

export type PlayBoardRow = {
  rank: number;
  user: { id: string; username: string; display: string; pfp: string };
  value: number;
};
export type PlayBoardData = { rows: PlayBoardRow[]; me: { rank: number; value: number } | null };
export type PlayStat = { game: string; rating: number; wins: number; losses: number; draws: number; rated: boolean };

export type PlayLive = {
  id: string;
  game: string;
  status: "lobby" | "active";
  board: string | null;
  stake: number;
  seats: { name: string; username: string | null; pfp: string | null }[];
  max: number;
};

export type PlayNearby = { id: string; game: string; board: string | null; stake: number; open: number; ageMs: number };

export type PlayMe = { open: boolean; kind: "user" | "guest" | "none"; name: string | null; id: string | null };

/** An account's token, else this browser's signed device id, which is all a guest is. */
export async function playToken(): Promise<string> {
  return getSessionToken() ?? (await ensureDid()).did;
}

export class PlayApiError extends Error {
  status: number;
  /** Signing up would get them past this. */
  signup: boolean;
  match: PlayMatch | null;
  /** The coins a staked room is asking for, before they've agreed to it. */
  stake: number | null;
  /** The game that's stopping them starting or joining this one. */
  inGame: string | null;

  constructor(message: string, status: number, signup: boolean, match: PlayMatch | null, stake: number | null = null, inGame: string | null = null) {
    super(message);
    this.status = status;
    this.signup = signup;
    this.match = match;
    this.stake = stake;
    this.inGame = inGame;
  }
}

export async function playFetch<T>(path: string, body?: unknown): Promise<T> {
  const token = await playToken();
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: unknown; signup?: unknown; match?: PlayMatch; stake?: unknown; inGame?: unknown };
  if (!res.ok)
    throw new PlayApiError(
      typeof data.error === "string" ? data.error : "Something went wrong. Try again.",
      res.status,
      data.signup === true,
      data.match ?? null,
      typeof data.stake === "number" ? data.stake : null,
      typeof data.inGame === "string" ? data.inGame : null,
    );
  return data as T;
}

const ROLL_KEY = "play_name_roll";

/** How many times this browser has rerolled its guest name. Guests have no saved
 * settings, and the name is worth nothing if this is lost. */
export function nameRoll(): number {
  try {
    return Number(localStorage.getItem(ROLL_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setNameRoll(roll: number): void {
  try {
    localStorage.setItem(ROLL_KEY, String(roll));
  } catch {
    /* private mode: they keep the name until the next load */
  }
}

/** Asks for a seat, or a way in to watch when there's none. A staked room names its price
 * first, and that's put to them here so nothing spends coins unasked. Null is them saying no. */
export async function joinPlay(
  body: { code?: string; id?: string; stake?: number },
  agree = (message: string) => confirmDialog({ message, confirmText: "Join" }),
): Promise<PlayMatch | null> {
  try {
    return (await playFetch<{ match: PlayMatch }>("/api/play/join", { ...body, roll: nameRoll(), site: BRAND })).match;
  } catch (e) {
    if (!(e instanceof PlayApiError) || e.stake === null) throw e;
    const ok = await agree(`This game is played for ${e.stake} coins each. The winner takes the pot, less 10%. Put in ${e.stake} coins?`);
    return ok ? joinPlay({ ...body, stake: e.stake }, agree) : null;
  }
}

/** A link to paste to someone. Whole, because appUrl is only a path on a normal build. */
export function playShareUrl(code: string): string {
  return new URL(appUrl(`/p?c=${encodeURIComponent(code)}`), location.href).href;
}

/** What a room's link looks like in chat. It names no host, so it opens on whichever site
 * or mirror the reader is on, and the chat link rule has nothing to fetch. */
export const playChatLink = (code: string): string => `${SCHEME}play?c=${code}`;

const CHAT_LINK_RE = /^(?:cherri|fern):\/\/play\?c=([a-z0-9]{5})$/i;
// A pasted "Copy link", from any site or mirror: /p?c=CODE or #/p?c=CODE.
// ponytail: any host with that exact path counts. It can only ever open a room here, never that host.
const SHARE_URL_RE = /^https?:\/\/[^/?#\s]+(?:\/[^?#\s]*)?(?:\/|#\/)p\?c=([a-z0-9]{5})$/i;

/** The room code in a link from a chat message, or null if it isn't a room's link. */
export function playLinkCode(link: string): string | null {
  const m = CHAT_LINK_RE.exec(link) ?? SHARE_URL_RE.exec(link);
  return m ? m[1].toUpperCase() : null;
}

/** Opens a room in a new shell tab; outside the shell, a new window. */
export function openPlayTab(code: string): void {
  const open = window.__cherriOpenTab ?? window.parent?.__cherriOpenTab;
  if (open) open(playChatLink(code));
  else window.open(playShareUrl(code), "_blank", "noopener");
}

/** A place in the local order, for a result: `places[seat]` is 1 for the best. */
export function resultLine(match: PlayMatch): string {
  if (!match.result) return "This game was called off";
  // A game whose result needs its own words, like a team win, says them itself.
  if (typeof match.view?.headline === "string") return match.view.headline;
  // A solo run with a score shows the score; one without it didn't finish.
  if (match.seats.length === 1) return "No score this time";
  const { places } = match.result;
  const winners = match.seats.filter((s) => places[s.seat] === 1);
  if (winners.length === match.seats.length && match.seats.length > 1) return "It's a draw";
  if (match.you !== null && places[match.you] === 1) return winners.length > 1 ? "You tied for first" : "You won";
  if (winners.length === 1) return `${winners[0].name} won`;
  return `${winners.map((w) => w.name).join(" and ")} tied`;
}

export const clockText = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
