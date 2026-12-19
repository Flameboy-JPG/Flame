// What the page says about each game. The rules and the server's flags are in
// server/lib/play/registry.ts; a test keeps the two lists together. A comparison to
// someone else's game goes in `tagline` and only there, never in a title, so it can be
// changed in one place if anyone objects.

export type PlayGame = {
  id: string;
  title: string;
  tagline: string;
  players: string;
  kind: "group" | "duel" | "solo";
  /** Variants the host picks from. The server holds the same ids. */
  boards?: readonly { id: string; label: string; sub?: string }[];
  /** What the create dialog calls that choice. */
  boardLabel?: string;
  /** May be played for a pot of the players' own coins. */
  stakes?: true;
  /** Moves one at a time on a clock the host can set. */
  turnClock?: true;
  /** Can also be opened as a room for more than one player. */
  roomToo?: true;
  /** How this game's boards read a value. */
  score?: "time" | "word";
  /** A party game with nothing to rank. */
  unranked?: true;
};

export const PLAY_GAMES: readonly PlayGame[] = [
  { id: "rentday", title: "Rent Day", tagline: "Monopoly-inspired. Buy cities around the world, charge rent, trade your way to the top.", players: "2-6 players", kind: "group", stakes: true, turnClock: true, boardLabel: "Game length", boards: [{ id: "20", label: "20 minutes", sub: "The richest player wins when time runs out." }, { id: "10", label: "10 minutes", sub: "The richest player wins when time runs out." }, { id: "30", label: "30 minutes", sub: "The richest player wins when time runs out." }] },
  { id: "lastcard", title: "Last Card", tagline: "Uno-inspired. Match the colour or number, and don't forget to call it.", players: "2-8 players", kind: "group", stakes: true, turnClock: true },
  { id: "liarsdice", title: "Liar's Dice", tagline: "Bid on hidden dice. Call the bluff, or get caught in one.", players: "2-6 players", kind: "group", stakes: true, turnClock: true },
  { id: "wordspy", title: "Word Spy", tagline: "Everyone knows the word except the spy. Talk it out, then vote.", players: "3-10 players", kind: "group", unranked: true },
  { id: "chess", title: "Chess", tagline: "The real thing, on a clock.", players: "2 players", kind: "duel", boardLabel: "Clock", boards: [{ id: "5", label: "5 minutes" }, { id: "3", label: "3 minutes" }, { id: "10", label: "10 minutes" }] },
  { id: "connect4", title: "Connect 4", tagline: "Drop discs and line up four before they do.", players: "2 players", kind: "duel", turnClock: true },
  { id: "reversi", title: "Reversi", tagline: "Flip their discs. Whoever owns the most at the end wins.", players: "2 players", kind: "duel", turnClock: true },
  { id: "checkers", title: "Checkers", tagline: "Jump, crown and clear the board. Captures are forced.", players: "2 players", kind: "duel", turnClock: true },
  { id: "seabattle", title: "Sea Battle", tagline: "Hide your fleet, then hunt theirs.", players: "2 players", kind: "duel", turnClock: true },
  { id: "minesweeper", title: "Minesweeper", tagline: "Clear the board against the clock, or race your friends on the same one.", players: "1-8 players", kind: "solo", score: "time", roomToo: true, boardLabel: "Difficulty", boards: [{ id: "easy", label: "Easy" }, { id: "medium", label: "Medium" }, { id: "hard", label: "Hard" }] },
  { id: "dailyword", title: "Daily Word", tagline: "One word a day. Six guesses. Same puzzle for everyone.", players: "Solo", kind: "solo", score: "word" },
];

/** The host's choices of time per turn, in seconds. The server holds the same list. */
export const TURN_CHOICES = [10, 20, 30, 60] as const;
export const DEFAULT_TURN = 20;

export const playGame = (id: string): PlayGame | undefined => PLAY_GAMES.find((g) => g.id === id);

/** The boards a game is ranked on, for the leaderboard chips. */
export function playBoards(game: PlayGame): { id: string; label: string; period?: true }[] {
  if (game.unranked) return [];
  if (game.kind === "duel") return [{ id: "rating", label: "Rating" }];
  if (game.kind === "group") return [{ id: "wins", label: "Wins this week" }];
  if (game.score === "word") return [{ id: "today", label: "Today" }, { id: "week", label: "This week" }];
  return (game.boards ?? []).map((b) => ({ ...b, period: true }));
}

/** A time run in ms as 1:02.45. */
export function timeText(ms: number): string {
  const whole = Math.max(0, Math.floor(ms));
  const m = Math.floor(whole / 60_000);
  const s = Math.floor((whole % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, "0")}.${String(Math.floor((whole % 1000) / 10)).padStart(2, "0")}`;
}

/** A board's value in words. Daily Word's today value is guesses * 1e6 + ms, so fewer
 * guesses always rank first and the clock only splits a tie. */
export function boardValueText(game: PlayGame, board: string, value: number): string {
  if (game.kind === "duel") return String(value);
  if (game.kind === "group") return value === 1 ? "1 win" : `${value} wins`;
  if (game.score === "word") {
    if (board === "week") return value === 1 ? "1 point" : `${value} points`;
    const guesses = Math.floor(value / 1_000_000);
    return `${guesses} ${guesses === 1 ? "guess" : "guesses"}`;
  }
  return timeText(value);
}

/** The server only checks the number's range, so a phrase can be added here alone, up
 * to QUICK_CHAT_MAX in server/routes/play.ts. Append only: old builds read by index. */
export const QUICK_CHAT = [
  "Nice move", "Good game", "Your turn", "Hurry up", "Oops", "Well played", "One sec", "Rematch?",
  "😂", "😮", "🔥", "👍", "😭", "🎉",
] as const;
