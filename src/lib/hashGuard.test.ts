import { expect, test } from "bun:test";
import { guardHashRoutes, isRouteHash, type HashWindow } from "./hashGuard";

test("only an empty hash or a path is a route", () => {
  for (const hash of ["", "#", "#/", "#/games", "#/u/someone?tab=1"]) expect(isRouteHash(hash)).toBe(true);
  for (const hash of ["#goog_rewarded", "#google_vignette", "#top"]) expect(isRouteHash(hash)).toBe(false);
});

/** A window with just enough history for the guard, and a router listening after it. */
function fakeWindow(hash: string) {
  const target = new EventTarget();
  const replaced: string[] = [];
  const win = {
    location: { hash, pathname: "/gh/a/b@main/index.svg", search: "" },
    history: { state: { idx: 0 }, replaceState: (_state: unknown, _title: string, url: string) => void replaced.push(url) },
    addEventListener: target.addEventListener.bind(target),
  };
  const pop = (next: string) => {
    win.location.hash = next;
    target.dispatchEvent(new Event("popstate"));
  };
  return { win: win as unknown as HashWindow, target, replaced, pop };
}

test("the router never hears of an ad script's hash, and still hears of routes", () => {
  const { win, target, pop } = fakeWindow("#/games");
  guardHashRoutes(win);
  const heard: string[] = [];
  target.addEventListener("popstate", () => heard.push(win.location.hash));
  pop("#goog_rewarded");
  expect(heard).toEqual([]);
  // The ad script going back to where the app was.
  pop("#/games");
  pop("#/chat");
  expect(heard).toEqual(["#/games", "#/chat"]);
});

test("a page opened with an ad script's hash starts without it", () => {
  const stale = fakeWindow("#goog_rewarded");
  guardHashRoutes(stale.win);
  expect(stale.replaced).toEqual(["/gh/a/b@main/index.svg"]);
  const fine = fakeWindow("#/games");
  guardHashRoutes(fine.win);
  expect(fine.replaced).toEqual([]);
});
