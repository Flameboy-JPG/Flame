import { afterEach, expect, test } from "bun:test";
import {
  MAX_PARTY_QUEUE,
  PARTY_IDLE_TTL_MS,
  boundPartyQueue,
  createParty,
  endParty,
  getParty,
  sweepExpiredParties,
} from "./parties";

const ids: string[] = [];

afterEach(() => {
  for (const id of ids.splice(0)) endParty(id);
});

function makeParty(queueLength: number) {
  const id = crypto.randomUUID();
  ids.push(id);
  return createParty(
    id,
    { userId: "host", username: "host", avatarUrl: "", joinedAt: Date.now() },
    {
      current: null,
      queue: Array.from({ length: queueLength }, (_, id) => ({ id })),
      index: 0,
      playing: false,
      progress: 0,
      duration: 0,
    },
  );
}

test("party music queues have a hard cap", () => {
  const party = makeParty(MAX_PARTY_QUEUE + 25);
  expect(party.music.queue).toHaveLength(MAX_PARTY_QUEUE);
  expect(boundPartyQueue([{ id: 1 }])).toEqual([{ id: 1 }]);
});

test("idle orphan parties expire while active parties remain", () => {
  const stale = makeParty(0);
  const active = makeParty(0);
  const now = Date.now();
  stale.lastActiveAt = now - PARTY_IDLE_TTL_MS - 1;
  active.lastActiveAt = now;

  expect(sweepExpiredParties(now)).toBe(1);
  expect(getParty(stale.id)).toBeUndefined();
  expect(getParty(active.id)).toBe(active);
});
