import type { Rng } from "../casino";

export type { Rng };

/** Time per turn when the host doesn't choose: games are often public, so a slow player
 * holds up strangers. The choices are TURN_CHOICES in registry.ts. */
export const DEFAULT_TURN_MS = 20_000;

/** How a match ended. `places[seat]`: 1 is best, and ties share a place. `score`
 * is a solo run's value on its board. `aborted` means it never really started: stakes
 * come back as in a tie, but it counts for nobody's rating or record. */
export type Result = { places: number[]; score?: number; aborted?: true };

export type Step<S> = { state: S; deadlineAt: number | null; result?: Result };

/** What one seat may see. `legal` is every input `act` would accept from that seat
 * right now, so the browser only draws it and no rules or secrets ship. */
export type View = { legal: unknown[]; [k: string]: unknown };

/** One game. Pure: no database, no clock and no randomness but what is passed in.
 * The route owns the row, the money and the sockets. */
export interface Engine<S> {
  seats: readonly [min: number, max: number];
  /** `turnMs` is the host's time per turn, for a game with `turnClock` in the registry. */
  start(n: number, rng: Rng, now: number, opts: { board?: string; turnMs?: number }): Step<S>;
  /** A refusal comes back as the string to show. */
  act(s: S, seat: number, input: unknown, rng: Rng, now: number): Step<S> | string;
  /** The deadline passed: auto-play whoever is idle, or forfeit them. Must always
   * change the state, or the sweeper would call it again every pass. */
  tick(s: S, rng: Rng, now: number): Step<S>;
  /** A seat is gone for good. */
  drop(s: S, seat: number, rng: Rng, now: number): Step<S>;
  /** `seat` null is a spectator. */
  view(s: S, seat: number | null, now: number): View;
  /** What to draw in the lobby, for a game whose board is on show before it starts. */
  preview?(n: number): View;
}
