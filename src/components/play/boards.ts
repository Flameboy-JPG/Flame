import type { ComponentType, ReactNode } from "react";
import type { PlayMatch, PlayView } from "../../lib/play";
import Connect4Board from "./Connect4Board";
import RentDayBoard from "./RentDayBoard";
import ChessBoard from "./ChessBoard";
import SeaBattleBoard from "./SeaBattleBoard";
import DailyWordBoard from "./DailyWordBoard";
import MinesweeperBoard from "./MinesweeperBoard";
import LastCardBoard from "./LastCardBoard";
import WordSpyBoard from "./WordSpyBoard";
import LiarsDiceBoard from "./LiarsDiceBoard";
import CheckersBoard from "./CheckersBoard";
import ReversiBoard from "./ReversiBoard";

/** A game's board. It draws `view` and calls `act` with one of `view.legal`; every rule
 * stays on the server. */
export type BoardProps = {
  match: PlayMatch;
  view: PlayView;
  act: (input: unknown) => void;
  /** The room's own controls, before and after the game, for a board that fills the room. */
  lobby?: ReactNode;
};

// Statically imported, so every board is in the one chunk the page loads: each chunk
// carries its own copy of the string decoder (CLAUDE.md, Performance traps).
export const BOARDS: Record<string, ComponentType<BoardProps>> = {
  connect4: Connect4Board,
  rentday: RentDayBoard,
  chess: ChessBoard,
  seabattle: SeaBattleBoard,
  dailyword: DailyWordBoard,
  minesweeper: MinesweeperBoard,
  lastcard: LastCardBoard,
  wordspy: WordSpyBoard,
  liarsdice: LiarsDiceBoard,
  checkers: CheckersBoard,
  reversi: ReversiBoard,
};
