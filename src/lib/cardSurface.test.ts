import { beforeAll, expect, test } from "bun:test";

// cardSurface.ts reaches api-origin.ts through mediaUrl, whose build-time
// defines vite would have replaced. Under bun:test they have to exist first.
let bannerStyle: typeof import("./cardSurface").bannerStyle;
let parseCardGradient: typeof import("./cardSurface").parseCardGradient;
let cardBannerStyle: typeof import("./cardSurface").cardBannerStyle;
beforeAll(async () => {
  Object.assign(globalThis, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
  ({ bannerStyle, parseCardGradient, cardBannerStyle } = await import("./cardSurface"));
});

const image = {
  backgroundImage: "url(/uploads/banners/u1-1.webp)",
  backgroundSize: "cover",
  backgroundPosition: "center",
};

test("an uploaded banner draws as the image whatever badges the owner holds", () => {
  // The member directory used to gate this on a PLUS badge while the profile
  // pages did not, so the same banner was an image on one and flat on the other.
  expect(bannerStyle("/uploads/banners/u1-1.webp", "ann", [])).toEqual(image);
  expect(bannerStyle("/uploads/banners/u1-1.webp", "ann", ["PLUS"])).toEqual(image);
  expect(bannerStyle("/uploads/banners/u1-1.webp", "ann")).toEqual(image);
  expect(bannerStyle("https://example.com/b.png", "ann", null).backgroundImage).toBe(
    "url(https://example.com/b.png)",
  );
});

test("a typed banner is a gradient or a colour", () => {
  expect(bannerStyle(" linear-gradient(90deg, red, blue) ", "ann")).toEqual({
    backgroundImage: "linear-gradient(90deg, red, blue)",
  });
  expect(bannerStyle("#ff4d6d", "ann")).toEqual({ backgroundColor: "#ff4d6d" });
});

test("no banner falls back to a gradient that is stable per username", () => {
  const ann = bannerStyle("", "ann");
  expect(ann).toEqual(bannerStyle(undefined, "ann"));
  expect(ann).toEqual(bannerStyle("   ", "ann"));
  // "a" is 97, plus 3 * 43.
  expect(ann.backgroundImage).toBe(
    "linear-gradient(135deg, hsl(226, 76%, 54%), hsl(298, 74%, 46%))",
  );
  expect(bannerStyle("", "bob")).not.toEqual(ann);
  expect(bannerStyle(null, undefined).backgroundImage).toContain("hsl(210,");
});

test("a card gradient is exactly two colour strings, or nothing", () => {
  expect(parseCardGradient('["#ff4d97","#8be9fd"]')).toEqual(["#ff4d97", "#8be9fd"]);
  expect(parseCardGradient(null)).toBeNull();
  expect(parseCardGradient("")).toBeNull();
  expect(parseCardGradient("not json")).toBeNull();
  expect(parseCardGradient('["#ff4d97"]')).toBeNull();
  expect(parseCardGradient('["#ff4d97", 3]')).toBeNull();
  expect(parseCardGradient('{"0":"#fff","1":"#000"}')).toBeNull();
});

test("a card's banner strip stays clear only over the user's own gradient", () => {
  const gradient = '["#ff4d97","#8be9fd"]';
  // Nothing set: the name gradient, as everywhere else.
  expect(cardBannerStyle({ username: "ann" })).toEqual(bannerStyle("", "ann"));
  expect(cardBannerStyle({ username: "ann", cardGradient: "not json" })).toEqual(
    bannerStyle("", "ann"),
  );
  // A card gradient and no banner: the name gradient would cover it.
  expect(cardBannerStyle({ username: "ann", cardGradient: gradient })).toBeUndefined();
  expect(cardBannerStyle({ username: "ann", banner: "  ", cardGradient: gradient })).toBeUndefined();
  // A banner the user chose is drawn either way.
  expect(cardBannerStyle({ username: "ann", banner: "#ff4d6d", cardGradient: gradient })).toEqual({
    backgroundColor: "#ff4d6d",
  });
});
