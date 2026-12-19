import { expect, test } from "bun:test";
import { giphyIdFromUrl, giphyStillUrl } from "./giphy";

test("reads the id out of stored Giphy URLs", () => {
  expect(
    giphyIdFromUrl(
      "https://media2.giphy.com/media/v1.Y2lkPWVjZjA1ZTQ3bXZ4/3o7TKSjRrfIPjeiVyM/200w.gif?cid=ecf05e47&rid=200w.gif&ct=g",
    ),
  ).toBe("3o7TKSjRrfIPjeiVyM");
  expect(giphyIdFromUrl("https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif")).toBe(
    "JIX9t2j0ZTN9S",
  );
});

test("anything that isn't a Giphy media URL gives null", () => {
  expect(giphyIdFromUrl("/uploads/abc.png")).toBeNull();
  expect(giphyIdFromUrl("https://evilgiphy.com/media/abc/200w.gif")).toBeNull();
  expect(giphyIdFromUrl("https://media.giphy.com/media/v1.x/not-an-id/200w.gif")).toBeNull();
  expect(giphyIdFromUrl("not a url")).toBeNull();
});

test("a Giphy GIF has a first-frame still next to it", () => {
  expect(
    giphyStillUrl("https://media2.giphy.com/media/v1.Y2lkPWVj/3o7TKSjRrfIPjeiVyM/200w.gif?cid=ecf05e47&ct=g"),
  ).toBe("https://media2.giphy.com/media/v1.Y2lkPWVj/3o7TKSjRrfIPjeiVyM/200w_s.gif?cid=ecf05e47&ct=g");
  expect(giphyStillUrl("https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif")).toBe(
    "https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy_s.gif",
  );
  expect(giphyStillUrl("https://media.giphy.com/media/JIX9t2j0ZTN9S/200.webp")).toBe(
    "https://media.giphy.com/media/JIX9t2j0ZTN9S/200_s.gif",
  );
});

test("no still is named for anything else", () => {
  expect(giphyStillUrl("/uploads/chat/a.gif")).toBeNull();
  expect(giphyStillUrl("https://evilgiphy.com/media/abc/200w.gif")).toBeNull();
  expect(giphyStillUrl("https://media.giphy.com/media/abc/200w.mp4")).toBeNull();
  expect(giphyStillUrl("https://media.giphy.com/media/abc/weird-name.gif")).toBeNull();
  expect(giphyStillUrl("https://media.giphy.com/avatars/x/200h.gif")).toBeNull();
  expect(giphyStillUrl("nope")).toBeNull();
});
