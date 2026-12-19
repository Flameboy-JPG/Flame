import { expect, test } from "bun:test";
import {
  INTERNAL_PAGES,
  PAGES,
  ROUTED_PAGES,
  SCHEME,
  addressForRoute,
  internalPage,
  internalRest,
  isInternalUrl,
  orderPages,
  pagesFor,
  routeForAddress,
  sidebarGroups,
  type InternalPage,
} from "./internalPages";

const ids = (pages: readonly { id: string }[]) => pages.map((p) => p.id);

test("ids are unique", () => {
  expect(new Set(ids(INTERNAL_PAGES)).size).toBe(INTERNAL_PAGES.length);
});

test("every page has a route of its own, bar the settings modal", () => {
  // main.tsx and the shell both build their <Route>s from ROUTED_PAGES, so a
  // path here is a standalone route there.
  expect(ids(INTERNAL_PAGES.filter((p) => !p.path))).toEqual(["settings"]);
  expect(ids(ROUTED_PAGES)).toEqual(ids(INTERNAL_PAGES.filter((p) => p.path)));
  const paths = ROUTED_PAGES.map((p) => p.path);
  expect(paths.every((path) => path.startsWith("/"))).toBe(true);
  expect(new Set(paths).size).toBe(paths.length);
});

test("everything drawn with an icon has one", () => {
  for (const p of INTERNAL_PAGES) {
    if (p.nav) expect(p.navIcon ?? p.icon).toBeDefined();
    if (p.drawer) expect(p.icon).toBeDefined();
    if (p.suggest) expect(p.suggestIcon ?? p.icon).toBeDefined();
  }
  const slots = INTERNAL_PAGES.flatMap((p) => (p.drawer ? [p.drawer] : []));
  expect(new Set(slots).size).toBe(slots.length);
});

test("each surface lists what it did before the registry, in that order", () => {
  expect(ids(INTERNAL_PAGES.filter((p) => p.nav === "top"))).toEqual([
    "home", "g", "music", "chat", "assistant", "shop",
  ]);
  expect(ids(INTERNAL_PAGES.filter((p) => p.nav === "bottom"))).toEqual([
    "play", "members", "profile", "changelog", "mod", "activity",
  ]);
  expect(ids(INTERNAL_PAGES.filter((p) => p.gate))).toEqual(["mod", "activity"]);
  const drawer = INTERNAL_PAGES.filter((p) => p.drawer).sort(
    (a, b) => (a.drawer ?? 0) - (b.drawer ?? 0),
  );
  // The first seven are the old drawer; the next three were unreachable from
  // it, and the leaderboards and Playables came after the registry.
  expect(ids(drawer)).toEqual([
    "g", "music", "assistant", "chat", "profile", "changelog", "tools",
    "shop", "members", "extensions", "leaderboard", "play",
  ]);
  const old = ["home", "g", "music", "chat", "assistant", "settings", "profile", "changelog", "login"];
  const suggested = ids(INTERNAL_PAGES.filter((p) => p.suggest));
  expect(suggested.filter((id) => old.includes(id))).toEqual(old);
  expect(suggested.filter((id) => !old.includes(id)).sort()).toEqual([
    "extensions", "leaderboard", "members", "play", "shop", "tools",
  ]);
});

test("an address resolves to its route, and anything else to home", () => {
  expect(routeForAddress("cherri://launcher")).toBe("/l");
  expect(routeForAddress("cherri://emu?id=7&name=a%20b")).toBe("/emu?id=7&name=a%20b");
  expect(routeForAddress("cherri://profile/view/@ann")).toBe("/profile/view/@ann");
  expect(routeForAddress("cherri://settings")).toBe("/h");
  expect(routeForAddress("cherri://nope?x=1")).toBe("/h?x=1");
  // The pattern with nothing filled in is not a place.
  expect(routeForAddress("cherri://profile/view")).toBe("/h");
  expect(internalPage("chat")?.label).toBe("Chatrooms");
});

test("a route a tab moved to maps back to its page and address", () => {
  expect(addressForRoute("/l?g=x")).toEqual({ id: "launcher", label: "Launcher", url: "cherri://launcher?g=x" });
  expect(addressForRoute("/profile/view/@ann")).toEqual({
    id: "profile/view",
    label: "Profile",
    url: "cherri://profile/view/@ann",
  });
  expect(addressForRoute("/login?next=/chat")?.url).toBe("cherri://login?next=/chat");
  expect(addressForRoute("/")).toBeNull();
  expect(addressForRoute("/nope")).toBeNull();
});

test("every page's address survives the trip to a route and back", () => {
  for (const page of ROUTED_PAGES) {
    const url = `cherri://${page.path.includes(":") ? "profile/view/@ann" : page.id}?a=1`;
    expect(addressForRoute(routeForAddress(url))).toEqual({ id: page.id, label: page.label, url });
  }
});

test("either scheme, in any case, reaches the same route", () => {
  // Links are pasted between the two sites, so both must resolve on both.
  for (const tail of ["chat", "emu?id=7&name=a%20b", "profile/view/@ann", "nope?x=1", "settings"]) {
    const want = routeForAddress(`cherri://${tail}`);
    expect(routeForAddress(`fern://${tail}`)).toBe(want);
    expect(routeForAddress(`FERN://${tail}`)).toBe(want);
  }
  expect(routeForAddress("fern://emu?id=7")).toBe("/emu?id=7");
  expect(routeForAddress("fern://profile/view/@ann")).toBe("/profile/view/@ann");
});

test("a page's address is spelled with this site's own scheme", () => {
  expect(SCHEME).toBe("cherri://"); // bun tests run as Cherri
  expect(addressForRoute("/chat")?.url).toBe(`${SCHEME}chat`);
});

test("internalRest and isInternalUrl read both schemes and nothing else", () => {
  expect(internalRest("cherri://chat?x=1")).toBe("chat?x=1");
  expect(internalRest("fern://profile/view/@ann")).toBe("profile/view/@ann");
  expect(internalRest("Fern://g")).toBe("g");
  expect(internalRest("fern://")).toBe("");
  expect(internalRest("https://example.com/fern://x")).toBeNull();
  expect(internalRest("fern:/chat")).toBeNull();
  expect(internalRest("")).toBeNull();
  expect(isInternalUrl("cherri://g")).toBe(true);
  expect(isInternalUrl("fern://g")).toBe(true);
  expect(isInternalUrl("example.com")).toBe(false);
});

test("a page marked for one site is skipped on the other", () => {
  const list = [
    { id: "both", label: "Both" },
    { id: "c", label: "C", only: "cherri" as const },
    { id: "f", label: "F", only: "fern" as const },
  ];
  expect(ids(pagesFor(list, "cherri"))).toEqual(["both", "c"]);
  expect(ids(pagesFor(list, "fern"))).toEqual(["both", "f"]);
  expect(pagesFor(INTERNAL_PAGES, "cherri")).toEqual([...INTERNAL_PAGES]);
});

test("fern's sidebar positions are unique and in the agreed order", () => {
  const fern = INTERNAL_PAGES.filter((p) => p.fern).sort((a, b) => (a.fern?.nav ?? 0) - (b.fern?.nav ?? 0));
  expect(ids(fern)).toEqual(["assistant", "chat", "music", "g", "play", "shop", "settings", "mod"]);
  expect(fern.map((p) => p.fern?.nav)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(fern.map((p) => p.fern?.label)).toEqual(["Cherri AI", undefined, undefined, undefined, undefined, "Marketplace", undefined, "Mod"]);
});

test("cherri in fern's look keeps its own name for the shop", () => {
  const live = (brand: "cherri" | "fern", site?: "cherri" | "fern"): InternalPage[] =>
    pagesFor(PAGES, brand, site);
  const label = (brand: "cherri" | "fern", site?: "cherri" | "fern") =>
    live(brand, site).find((p) => p.id === "shop")?.label;
  expect(label("fern")).toBe("Marketplace");
  expect(label("fern", "cherri")).toBe("Shop");
  expect(label("cherri")).toBe("Shop");
  // A label that belongs to the look still comes through.
  expect(live("fern", "cherri").find((p) => p.id === "mod")?.label).toBe("Mod");
});

test("settings has a route on fern and stays the routeless modal on cherri", () => {
  for (const brand of ["cherri", "fern"] as const) {
    const live: InternalPage[] = pagesFor(PAGES, brand);
    expect(new Set(ids(live)).size).toBe(live.length);
    expect(live.filter((p) => p.id === "settings").map((p) => p.path)).toEqual([
      brand === "fern" ? "/settings" : undefined,
    ]);
  }
  // The same seven links, whichever of the two entries is live.
  const links: InternalPage[] = pagesFor(PAGES, "fern");
  expect(ids(links.filter((p) => p.fern))).toEqual(ids(INTERNAL_PAGES.filter((p) => p.fern)));
});

test("the person's order comes first and the rest keep their built-in order", () => {
  const pages = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  expect(ids(orderPages(pages, []))).toEqual(["a", "b", "c", "d"]);
  expect(ids(orderPages(pages, ["c", "a"]))).toEqual(["c", "a", "b", "d"]);
  // An id that is no page here, and one named twice, change nothing.
  expect(ids(orderPages(pages, ["gone", "d", "d", "b"]))).toEqual(["d", "b", "a", "c"]);
  // A page added after the order was saved lands behind the arranged ones.
  expect(ids(orderPages([{ id: "new" }, ...pages], ["d", "c", "b", "a"]))).toEqual(["d", "c", "b", "a", "new"]);
  // The list handed in is not the one sorted.
  expect(ids(pages)).toEqual(["a", "b", "c", "d"]);
});

test("one saved order arranges each shell's own sidebar", () => {
  const cherri: InternalPage[] = pagesFor(PAGES, "cherri");
  const fern: InternalPage[] = pagesFor(PAGES, "fern");
  expect(sidebarGroups(false, [], cherri).map(ids)).toEqual([
    ["home", "g", "music", "chat", "assistant", "shop"],
    ["play", "members", "profile", "changelog", "mod", "activity"],
  ]);
  expect(sidebarGroups(true, [], fern).map(ids)).toEqual([
    ["assistant", "chat", "music", "g", "play", "shop", "settings", "mod"],
  ]);
  const order = ["profile", "shop", "chat", "play"];
  // On Cherri an entry moves inside its group and never across the rule.
  expect(sidebarGroups(false, order, cherri).map(ids)).toEqual([
    ["shop", "chat", "home", "g", "music", "assistant"],
    ["profile", "play", "members", "changelog", "mod", "activity"],
  ]);
  expect(sidebarGroups(true, order, fern).map(ids)).toEqual([
    ["shop", "chat", "play", "assistant", "music", "g", "settings", "mod"],
  ]);
});
