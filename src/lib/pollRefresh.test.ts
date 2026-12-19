import { expect, test } from "bun:test";
import { lastPollFrame, notePollFrame, pollRefetchDelay, totalIsEnough } from "./pollRefresh";

const notVoted = { myVote: null, closed: false };
const voted = { myVote: 1, closed: false };

test("only someone who has not voted on an open poll can live off the frame", () => {
  const open = { totalVotes: 4, closed: false };
  expect(totalIsEnough(notVoted, open)).toBe(true);
  expect(totalIsEnough(voted, open)).toBe(false);
  expect(totalIsEnough({ myVote: null, closed: true }, open)).toBe(false);
  // The poll just closed: results are now visible to everyone, so ask.
  expect(totalIsEnough(notVoted, { totalVotes: 4, closed: true })).toBe(false);
  // A delete, or an old server, sends no total.
  expect(totalIsEnough(notVoted, {})).toBe(false);
  expect(totalIsEnough(notVoted, undefined)).toBe(false);
  expect(totalIsEnough(null, open)).toBe(false);
});

test("a card that needs the split refetches soon, one that does not waits", () => {
  const open = { totalVotes: 4, closed: false };
  expect(pollRefetchDelay(voted, open, () => 0)).toBe(300);
  expect(pollRefetchDelay(voted, open, () => 1)).toBe(2000);
  expect(pollRefetchDelay(notVoted, open, () => 0)).toBe(8000);
  expect(pollRefetchDelay(notVoted, open, () => 1)).toBe(20000);
  expect(pollRefetchDelay(notVoted, { totalVotes: 4, closed: true }, () => 1)).toBe(2000);
});

test("frames keep only well-typed fields", () => {
  notePollFrame("p1", { totalVotes: 7, closed: false });
  expect(lastPollFrame("p1")).toEqual({ totalVotes: 7, closed: false });
  notePollFrame("p1", { totalVotes: "7", closed: 0 });
  expect(lastPollFrame("p1")).toEqual({ totalVotes: undefined, closed: undefined });
  expect(lastPollFrame("nope")).toBeUndefined();
});
