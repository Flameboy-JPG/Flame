import { expect, test } from "bun:test";
import { clockText, joinPlay, playChatLink, playLinkCode, resultLine, type PlayMatch, type PlaySeat } from "./play";
import { boardValueText, playBoards } from "./playGames";

const seat = (n: number, name: string): PlaySeat => ({ seat: n, name, username: null, pfp: null, guest: true, left: false, place: null, ratingDelta: null });
const match = (places: number[] | null, you: number | null): PlayMatch => ({
  id: "m",
  game: "connect4",
  status: "done",
  visibility: "private",
  board: null,
  stake: 0,
  version: 1,
  code: null,
  seats: places ? places.map((_, i) => seat(i, `P${i}`)) : [seat(0, "P0")],
  you,
  thread: null,
  ranked: false,
  limits: [2, 2],
  turnSeconds: null,
  view: null,
  deadlineAt: null,
  result: places ? { places } : null,
  winnings: 0,
});

test("a result reads from where you sit", () => {
  expect(resultLine(match([1, 2], 0))).toBe("You won");
  expect(resultLine(match([1, 2], 1))).toBe("P0 won");
  expect(resultLine(match([1, 2], null))).toBe("P0 won");
  expect(resultLine(match([1, 1], 0))).toBe("It's a draw");
  expect(resultLine(match([1, 1, 3], 0))).toBe("You tied for first");
  expect(resultLine(match([1, 1, 3], 2))).toBe("P0 and P1 tied");
  expect(resultLine(match(null, 0))).toBe("This game was called off");
  expect(resultLine(match([1], 0))).toBe("No score this time");
  expect(resultLine({ ...match([1, 1, 3], 0), view: { legal: [], headline: "The spy was caught" } })).toBe("The spy was caught");
});

test("joining a staked room asks first, saying no spends nothing, and a refusal isn't swallowed", async () => {
  const { fetch: realFetch, localStorage: realStorage } = globalThis;
  const sent: { id?: string; stake?: number }[] = [];
  globalThis.localStorage = { getItem: () => "token" } as unknown as Storage;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    if (body.id === "barred") return Response.json({ error: "The host removed you" }, { status: 403 });
    return body.stake === 100 ? Response.json({ match: { id: body.id } }) : Response.json({ error: "Coins", stake: 100 }, { status: 409 });
  }) as typeof fetch;
  try {
    const asked: string[] = [];
    const no = await joinPlay({ id: "m" }, async (question) => {
      asked.push(question);
      return false;
    });
    expect(no).toBeNull();
    expect(asked[0]).toContain("100 coins");
    expect(sent.map((b) => b.stake)).toEqual([undefined]);

    expect((await joinPlay({ id: "m" }, async () => true))?.id).toBe("m");
    expect(sent.at(-1)?.stake).toBe(100);

    await expect(joinPlay({ id: "barred" }, async () => true)).rejects.toThrow("The host removed you");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.localStorage = realStorage;
  }
});

test("a clock rounds up and never goes negative", () => {
  expect(clockText(0)).toBe("0:00");
  expect(clockText(-5)).toBe("0:00");
  expect(clockText(1)).toBe("0:01");
  expect(clockText(61_000)).toBe("1:01");
});

test("a board's value reads the way its game counts", () => {
  const duel = { id: "d", title: "D", tagline: "", players: "", kind: "duel" } as const;
  const group = { id: "g", title: "G", tagline: "", players: "", kind: "group" } as const;
  const timed = { id: "m", title: "M", tagline: "", players: "", kind: "solo", score: "time" } as const;
  const word = { id: "w", title: "W", tagline: "", players: "", kind: "solo", score: "word" } as const;
  expect(boardValueText(duel, "rating", 1016)).toBe("1016");
  expect(boardValueText(group, "wins", 1)).toBe("1 win");
  expect(boardValueText(timed, "easy", 62_450)).toBe("1:02.45");
  expect(boardValueText(word, "today", 3_012_345)).toBe("3 guesses");
  expect(boardValueText(word, "week", 12)).toBe("12 points");
});

test("a solo game's boards can look back a week, and a duel's rating can't", () => {
  const timed = { id: "m", title: "M", tagline: "", players: "", kind: "solo", score: "time", boards: [{ id: "easy", label: "Easy" }] } as const;
  expect(playBoards(timed)).toEqual([{ id: "easy", label: "Easy", period: true }]);
  expect(playBoards({ id: "d", title: "D", tagline: "", players: "", kind: "duel" })).toEqual([{ id: "rating", label: "Rating" }]);
});

test("a room's link is recognised from either site, a mirror or a pasted share link", () => {
  expect(playLinkCode(playChatLink("KTRXM"))).toBe("KTRXM");
  for (const link of [
    "cherri://play?c=KTRXM",
    "fern://play?c=KTRXM",
    "FERN://play?c=ktrxm",
    "https://cherrion.top/p?c=KTRXM",
    "https://fern.best/p?c=KTRXM",
    "https://cdn.jsdelivr.net/gh/frnlol/frn@main/index.svg#/p?c=KTRXM",
  ])
    expect(playLinkCode(link)).toBe("KTRXM");
  for (const link of [
    "cherri://play",
    "cherri://play?m=KTRXM",
    "cherri://chat?c=KTRXM",
    "https://cherrion.top/p?c=TOOLONG",
    "https://cherrion.top/app?c=KTRXM",
    "https://cherrion.top/p?c=KTRXM&x=1",
    "https://example.com/",
  ])
    expect(playLinkCode(link)).toBeNull();
});
