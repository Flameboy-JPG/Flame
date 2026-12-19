import { expect, test } from "bun:test";
import {
  invalidateEquipped,
  loadEquipped,
  setEquipped,
  subscribeEquipped,
  usernameFontStyle,
  usernameStyleCss,
} from "./equipped";

test("invalidate refetches a cached user and ignores one nobody asked for", async () => {
  let color = "#111111";
  const asked: string[][] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const { usernames } = JSON.parse(String(init?.body)) as { usernames: string[] };
    asked.push(usernames);
    return new Response(
      JSON.stringify(
        Object.fromEntries(
          usernames.map((u) => [u, { username_color: { itemId: "custom", payload: { color } } }]),
        ),
      ),
    );
  }) as unknown as typeof fetch;

  expect((await loadEquipped("ann")).username_color?.payload.color).toBe("#111111");

  color = "#222222";
  invalidateEquipped("nobody");
  invalidateEquipped("ann");
  // The old bug: the entry was deleted and nothing re-requested it. The stale
  // value has to stay readable until the refetch lands, then be replaced.
  expect((await loadEquipped("ann")).username_color?.payload.color).toBe("#111111");
  await new Promise((r) => setTimeout(r, 60));

  expect(asked).toEqual([["ann"], ["ann"]]);
  expect((await loadEquipped("ann")).username_color?.payload.color).toBe("#222222");
});

test("username font style sanitises the family and tames outlier faces", () => {
  // Halfway to the UI font's x-height: 0.766 * sqrt(0.52 / 0.766), a 0.82x
  // render. A full match (0.52) made the pixel fonts too small to read.
  expect(usernameFontStyle("Press Start 2P")).toEqual({
    fontFamily: "'Press Start 2P', sans-serif",
    fontSizeAdjust: "0.631",
  });
  // Small faces are pulled up, not down.
  expect(Number(usernameFontStyle("Caveat").fontSizeAdjust)).toBeGreaterThan(0.374);
  // Already close to the UI font, or unknown: size left alone.
  expect(usernameFontStyle("Space Mono")).toEqual({ fontFamily: "'Space Mono', sans-serif" });
  // A quote would break out of the font-family string.
  expect(usernameFontStyle("Bungee'; color: red")?.fontFamily).toBe("'Bungee color red', sans-serif");
  expect(usernameFontStyle(undefined)).toEqual({});
  expect(usernameFontStyle(" '' ")).toEqual({});
});

test("a user's refetch wakes only that user's subscribers", async () => {
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const { usernames } = JSON.parse(String(init?.body)) as { usernames: string[] };
    return new Response(JSON.stringify(Object.fromEntries(usernames.map((u) => [u, {}]))));
  }) as unknown as typeof fetch;
  await Promise.all([loadEquipped("bea"), loadEquipped("cal")]);

  const woke: string[] = [];
  const offBea = subscribeEquipped("bea", () => woke.push("bea"));
  const offCal = subscribeEquipped("cal", () => woke.push("cal"));
  invalidateEquipped("bea");
  await new Promise((r) => setTimeout(r, 60));
  expect(woke).toEqual(["bea"]);

  offBea();
  invalidateEquipped("bea");
  await new Promise((r) => setTimeout(r, 60));
  expect(woke).toEqual(["bea"]);
  offCal();
});

test("setEquipped applies a pushed entry without a request, only for cached users", async () => {
  const asked: string[][] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const { usernames } = JSON.parse(String(init?.body)) as { usernames: string[] };
    asked.push(usernames);
    return new Response(JSON.stringify({}));
  }) as unknown as typeof fetch;

  await loadEquipped("dee");
  let woke = 0;
  const off = subscribeEquipped("dee", () => woke++);
  setEquipped("dee", { username_color: { itemId: "custom", payload: { color: "#333333" } } });
  setEquipped("eve", { username_color: { itemId: "custom", payload: { color: "#444444" } } });
  off();

  expect(woke).toBe(1);
  expect((await loadEquipped("dee")).username_color?.payload.color).toBe("#333333");
  await new Promise((r) => setTimeout(r, 60));
  // dee's first load only; nothing refetched, and eve was never cached.
  expect(asked).toEqual([["dee"]]);
});

test("username style css covers colour, gradient, glow and font from one payload", () => {
  expect(usernameStyleCss({})).toEqual({});
  expect(usernameStyleCss({ color: "#ff4d97" })).toEqual({ color: "#ff4d97" });
  // A gradient wins over a colour stored beside it, and is drawn through the
  // text, so the colour itself has to go transparent.
  expect(usernameStyleCss({ color: "#ff4d97", gradient: ["#111111", "#222222"] })).toEqual({
    backgroundImage: "linear-gradient(90deg, #111111, #222222)",
    WebkitBackgroundClip: "text",
    backgroundClip: "text",
    WebkitTextFillColor: "transparent",
    color: "transparent",
  });
  expect(usernameStyleCss({ color: "#ff4d97", glow: "#00ff00", font: "Space Mono" })).toEqual({
    color: "#ff4d97",
    textShadow: "0 0 6px #00ff00, 0 0 14px #00ff0080",
    fontFamily: "'Space Mono', sans-serif",
  });
});

test("a name whose colour is owned elsewhere keeps only the glow and font", () => {
  expect(
    usernameStyleCss(
      { gradient: ["#111111", "#222222"], glow: "#00ff00", font: "Bungee" },
      { color: false },
    ),
  ).toEqual({
    textShadow: "0 0 6px #00ff00, 0 0 14px #00ff0080",
    ...usernameFontStyle("Bungee"),
  });
  expect(usernameStyleCss({ color: "#ff4d97" }, { color: false })).toEqual({});
});
