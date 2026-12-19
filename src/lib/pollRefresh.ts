/** What a poll_update frame says about a poll. The same for every viewer. */
export interface PollFrame {
  totalVotes?: number;
  closed?: boolean;
}

// Latest frame per poll, written by the chat socket handler and read by the
// PollCard it nudges. A store rather than props, so the frame does not have to
// travel through MessageRow.
const frames = new Map<string, PollFrame>();

/** Takes the socket frame as it arrived; anything that is not a number or a
 * boolean where one is expected is dropped. */
export function notePollFrame(pollId: string, data: object): void {
  const { totalVotes, closed } = data as { totalVotes?: unknown; closed?: unknown };
  frames.set(pollId, {
    totalVotes: typeof totalVotes === "number" ? totalVotes : undefined,
    closed: typeof closed === "boolean" ? closed : undefined,
  });
}

export function lastPollFrame(pollId: string): PollFrame | undefined {
  return frames.get(pollId);
}

type CardState = { myVote: number | null; closed: boolean } | null;

/**
 * Whether the frame alone brings this card up to date. Someone who has not
 * voted on an open poll sees only the running total, and the frame carries it.
 * Anyone who can see the split has to ask, because the server only reveals it
 * per viewer.
 */
export function totalIsEnough(card: CardState, frame: PollFrame | undefined): boolean {
  return (
    !!card &&
    card.myVote === null &&
    !card.closed &&
    frame?.totalVotes !== undefined &&
    frame.closed === false
  );
}

/**
 * How long a card waits before refetching after a poll_update, in ms.
 *
 * Every card in the room gets the frame at the same instant, so refetching at
 * once is a burst of one request per open chat tab per vote. A random delay
 * spreads it, and the caller keeps one pending refetch, so a run of votes costs
 * a card one request. When the frame is enough the refetch is only a reconcile
 * (it is how a vote cast from another tab shows up here), so it can wait longer.
 */
export function pollRefetchDelay(
  card: CardState,
  frame: PollFrame | undefined,
  rand: () => number = Math.random,
): number {
  return totalIsEnough(card, frame) ? 8000 + rand() * 12000 : 300 + rand() * 1700;
}
