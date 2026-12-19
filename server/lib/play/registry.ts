import { connect4 } from "./connect4";
import { reversi } from "./reversi";
import { checkers } from "./checkers";
import { liarsdice } from "./liarsdice";
import { wordspy } from "./wordspy";
import { lastcard } from "./lastcard";
import { minesweeper } from "./minesweeper";
import { dailyword } from "./dailyword";
import { seabattle } from "./seabattle";
import { chess } from "./chess";
import { rentday } from "./rentday";
import type { Engine } from "./types";

/** The host's choices of time per turn, in seconds. The page's list is checked against it. */
export const TURN_CHOICES = [10, 20, 30, 60] as const;

export type GameInfo = {
  // The registry holds every game's state type, which only its own engine reads.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  engine: Engine<any>;
  /** A 1v1 that moves a rating. */
  rated?: true;
  /** May be played for a pot of the players' own coins. Only games that turn on luck and
   * hidden hands: where Stockfish, a solver or a chatbot can win it for you, a pot is free
   * coins for whoever uses one. */
  stakes?: true;
  /** Moves one at a time on a clock the host can set. */
  turnClock?: true;
  /** A party game with nothing to rank: no records, no boards. */
  unranked?: true;
  /** Variants the host picks from: a difficulty, a clock. The first is the default. */
  boards?: readonly string[];
  /** A game played for a score on a global board, rather than against a table. */
  solo?: {
    /** Whether a lower value ranks higher: a time, or fewest guesses. */
    lowerIsBetter: boolean;
    /** One board a UTC day, one attempt on it: the same puzzle for everyone. */
    daily?: true;
    /** How a daily game's week board adds up its runs, where everyone gets one go a day. */
    weekPoints?: (value: number) => number;
  };
};

export const GAMES: Record<string, GameInfo> = {
  connect4: { engine: connect4, turnClock: true, rated: true },
  rentday: { engine: rentday, stakes: true, turnClock: true, boards: ["20", "10", "30"] },
  chess: { engine: chess, rated: true, boards: ["5", "3", "10"] },
  seabattle: { engine: seabattle, turnClock: true, rated: true },
  dailyword: { engine: dailyword, solo: { lowerIsBetter: true, daily: true, weekPoints: (value) => 7 - Math.floor(value / 1_000_000) } },
  minesweeper: { engine: minesweeper, boards: ["easy", "medium", "hard"], solo: { lowerIsBetter: true } },
  lastcard: { engine: lastcard, turnClock: true, stakes: true },
  wordspy: { engine: wordspy, unranked: true },
  liarsdice: { engine: liarsdice, turnClock: true, stakes: true },
  checkers: { engine: checkers, turnClock: true, rated: true },
  reversi: { engine: reversi, turnClock: true, rated: true },
};

export function gameInfo(id: string): GameInfo | null {
  return Object.prototype.hasOwnProperty.call(GAMES, id) ? GAMES[id] : null;
}
