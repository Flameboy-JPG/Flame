import { expect, test } from "bun:test";
import type { Settings } from "./settings";
import type { Look } from "./themeShare";

// settings.ts reads these once, when it is first evaluated, and every test
// file shares that one copy: the same values settings.test.ts and
// charMask.test.ts set, so whichever file loads it first, all of them pass.
Object.assign(globalThis, {
  __API_POOL__: [],
  __API_URL__: "",
  __PORTABLE__: false,
  __STORAGE_SALT__: "test",
  __WISP_URL__: btoa([..."wss://baked.test/wi/"].reverse().join("")),
});

const { DEFAULTS } = await import("./settings");
const {
  PRESETS_MAX,
  PRESET_NAME_MAX,
  SHARE_CODE_MAX,
  SHARE_PREFIX,
  addPreset,
  cleanPresetName,
  decodeShareCode,
  encodeShareCode,
  isSafeColor,
  isSafeImageUrl,
  lookFromSettings,
  lookPatch,
  normalizeLook,
  normalizePresets,
  removePreset,
  renamePreset,
} = await import("./themeShare");

const LOOK: Look = {
  theme: "custom",
  customTheme: { mode: "light", accent: "#2b86cc", vars: { "--bg": "#ffffff", "--text": "rgba(0, 0, 0, 0.8)" } },
  glass: { enabled: true, blur: 20, opacity: 60 },
  background: { type: "image", value: "https://example.com/snow.jpg", blur: 4, opacity: 90 },
  googleFont: "Inter",
  snow: true,
  snowStyle: { amount: "heavy", size: "big", speed: "slow", wind: "left" },
};

/** A code with whatever wire object the test wants, as an attacker would build it. */
const forge = (wire: unknown) =>
  SHARE_PREFIX + Buffer.from(JSON.stringify(wire)).toString("base64url");

const WIRE = { t: "winter", c: { m: "d", a: "#b4e1ff" }, g: [0, 18, 72] };

test("a look survives the trip through a share code", () => {
  const code = encodeShareCode(LOOK, "Snow day");
  expect(code.startsWith(SHARE_PREFIX)).toBe(true);
  // Safe to paste anywhere: no padding, no + or /.
  expect(code).toMatch(/^cht1\.[A-Za-z0-9_-]+$/);
  expect(decodeShareCode(code)).toEqual({ ok: true, look: LOOK, name: "Snow day" });
});

test("the smallest look is a short code and comes back with its defaults", () => {
  const look = normalizeLook({ ...lookFromSettings({ ...DEFAULTS, theme: "christmas" }) })!;
  const code = encodeShareCode(look);
  expect(code.length).toBeLessThan(160);
  const back = decodeShareCode(code);
  expect(back.ok && back.look).toEqual(look);
  expect(back.ok && back.name).toBe("");
});

test("a snow style in a code is one of its choices or the code is refused", () => {
  expect(decodeShareCode(forge({ ...WIRE, w: "2021" })).ok).toBe(true);
  for (const w of ["9999", "1110;}", 1110, "", "11101"]) expect(decodeShareCode(forge({ ...WIRE, w })).ok).toBe(false);
  // A code made before snow had options keeps the default.
  const old = decodeShareCode(forge(WIRE));
  expect(old.ok && old.look.snowStyle).toEqual({ amount: "normal", size: "normal", speed: "normal", wind: "none" });
});

test("pasted with spaces and line breaks around it still reads", () => {
  const code = encodeShareCode(LOOK);
  const messy = `  ${code.slice(0, 20)}\n${code.slice(20)}  `;
  expect(decodeShareCode(messy).ok).toBe(true);
});

test("a code from another version, or not a code at all, is refused", () => {
  expect(decodeShareCode(forge(WIRE)).ok).toBe(true);
  const newer = forge(WIRE).replace(/^cht1\./, "cht2.");
  expect(decodeShareCode(newer)).toEqual({
    ok: false,
    error: "That code is from a newer version. Reload and try again.",
  });
  for (const junk of ["", "hello", "cht1.", "cht1.!!!!", "cht1.e30", "cht1.bnVsbA", "{\"t\":\"mono\"}", 42, null, undefined, {}]) {
    expect(decodeShareCode(junk).ok).toBe(false);
  }
  // Valid base64url of bytes that are not UTF-8.
  expect(decodeShareCode(SHARE_PREFIX + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64url")).ok).toBe(false);
});

test("a huge paste is refused before anything is decoded", () => {
  const huge = SHARE_PREFIX + "A".repeat(SHARE_CODE_MAX);
  expect(decodeShareCode(huge)).toEqual({ ok: false, error: "That code is too long." });
  // Ten megabytes of whitespace is not stripped first to find out.
  expect(decodeShareCode(" ".repeat(10_000_000)).ok).toBe(false);
  // A name past the cap is cut, not refused.
  const long = decodeShareCode(forge({ ...WIRE, n: "x".repeat(500) }));
  expect(long.ok && long.name.length).toBe(PRESET_NAME_MAX);
});

test("CSS smuggled into a colour is refused, whichever colour it is in", () => {
  const attacks = [
    "red;}",
    "#fff; background: url(https://evil.test/x)",
    "url(https://evil.test/x)",
    "var(--accent)",
    "expression(alert(1))",
    "#fff}body{display:none",
    "rgb(1,2,3);color:red",
    "rgb(1,2,3) url(x)",
    "hsl(1 2% 3%)/**/",
    "red",
    "#ggg",
    "#fff\n;x:y",
  ];
  for (const bad of attacks) {
    expect(isSafeColor(bad)).toBe(false);
    expect(decodeShareCode(forge({ ...WIRE, c: { m: "d", a: bad } })).ok).toBe(false);
    expect(decodeShareCode(forge({ ...WIRE, c: { m: "d", a: "#ffffff", v: { "--bg": bad } } })).ok).toBe(false);
    expect(decodeShareCode(forge({ ...WIRE, b: ["color", bad, 0, 100] })).ok).toBe(false);
  }
  for (const good of ["#fff", "#ffffff80", "rgba(255, 200, 210, 0.05)", "rgb(1 2 3 / 50%)", "hsl(150 34% 3%)", "hsla(10, 20%, 30%, .5)"]) {
    expect(isSafeColor(good)).toBe(true);
  }
});

test("only the theme variables there are may be overridden", () => {
  const wire = (v: unknown) => forge({ ...WIRE, c: { m: "d", a: "#ffffff", v } });
  expect(decodeShareCode(wire({ "--bg": "#000000" })).ok).toBe(true);
  expect(decodeShareCode(wire({ "--bg": "#000000", "--cherri-font": "#000000" })).ok).toBe(false);
  expect(decodeShareCode(wire({ "--bg-base": "#000000" })).ok).toBe(false);
  expect(decodeShareCode(wire({ __proto__: "#000000" })).ok).toBe(true);
  expect(decodeShareCode(wire(JSON.parse('{"__proto__":"#000000"}'))).ok).toBe(false);
  expect(decodeShareCode(wire(["#000000"])).ok).toBe(false);
  expect(decodeShareCode(wire("--bg:#000")).ok).toBe(false);
  expect(decodeShareCode(wire({ "--bg": 5 })).ok).toBe(false);
});

test("a wallpaper link must be plain https that cannot close its url()", () => {
  for (const bad of [
    "http://example.com/a.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    'https://example.com/a.png") ; background: url("https://evil.test',
    "https://example.com/a'b.png",
    "https://example.com/a(b).png",
    "https://example.com/a b.png",
    "https://example.com/a\\b.png",
    "https://example.com/a\nb.png",
    "https://" + "a".repeat(2000) + ".com",
    "//example.com/a.png",
  ]) {
    expect(isSafeImageUrl(bad)).toBe(false);
    expect(decodeShareCode(forge({ ...WIRE, b: ["image", bad, 0, 100] })).ok).toBe(false);
  }
  expect(isSafeImageUrl("https://i.example.com/a%20b.png?w=1&h=2#x")).toBe(true);
});

test("everything else in a code is checked or clamped", () => {
  const ok = (w: unknown) => decodeShareCode(forge(w)).ok;
  expect(ok({ ...WIRE, t: "nope" })).toBe(false);
  expect(decodeShareCode(forge({ ...WIRE, t: "nope" }))).toEqual({
    ok: false,
    error: "That code uses a theme this site doesn't have.",
  });
  expect(ok({ ...WIRE, t: ["mono"] })).toBe(false);
  expect(ok({ ...WIRE, c: { m: "x", a: "#ffffff" } })).toBe(false);
  expect(ok({ ...WIRE, g: [2, 1, 1] })).toBe(false);
  expect(ok({ ...WIRE, g: [1, "18", 72] })).toBe(false);
  expect(ok({ ...WIRE, g: [1, 18] })).toBe(false);
  expect(ok({ ...WIRE, b: ["video", "", 0, 100] })).toBe(false);
  expect(ok({ ...WIRE, b: ["none", "", 0] })).toBe(false);
  expect(ok({ ...WIRE, f: "Inter&family=Evil" })).toBe(false);
  expect(ok({ ...WIRE, f: "x".repeat(65) })).toBe(false);
  expect(ok({ ...WIRE, s: true })).toBe(false);
  expect(ok([WIRE])).toBe(false);

  // Out-of-range numbers are pulled in rather than refused.
  const clamped = decodeShareCode(forge({ ...WIRE, g: [1, 9999, -5], b: ["none", "ignored", -1, 1e9] }));
  expect(clamped.ok && clamped.look.glass).toEqual({ enabled: true, blur: 48, opacity: 40 });
  expect(clamped.ok && clamped.look.background).toEqual({ type: "none", value: "", blur: 0, opacity: 100 });
  expect(ok({ ...WIRE, g: [1, Infinity, 50] })).toBe(false);

  // Keys the format does not have are ignored, not copied.
  const extra = decodeShareCode(forge({ ...WIRE, wisp: "wss://evil.test/", cloak: "x" }));
  expect(extra.ok && Object.keys(extra.look).sort()).toEqual(["customTheme", "glass", "googleFont", "snow", "snowStyle", "theme"]);
});

test("a code from the other site's own theme lands as its colours", () => {
  const back = decodeShareCode(forge({ ...WIRE, t: "fern", c: { m: "l", a: "#c2ffe0" } }));
  expect(back.ok && back.look.theme).toBe("custom");
  expect(back.ok && back.look.customTheme).toEqual({ mode: "dark", accent: "#c2ffe0" });
});

test("a stored look with CSS in a colour or link is refused", () => {
  expect(normalizeLook(LOOK)).toEqual(LOOK);
  for (const bad of ["red;}", "url(https://evil.test/x)", "var(--accent)", "#fff}body{display:none", "red"]) {
    expect(isSafeColor(bad)).toBe(false);
    expect(normalizeLook({ ...LOOK, customTheme: { mode: "dark", accent: bad } })).toBeNull();
    expect(normalizeLook({ ...LOOK, customTheme: { ...LOOK.customTheme, vars: { "--bg": bad } } })).toBeNull();
  }
  expect(normalizeLook({ ...LOOK, customTheme: { ...LOOK.customTheme, vars: { "--nope": "#fff" } } })).toBeNull();
  expect(isSafeImageUrl('https://example.com/a.png") x')).toBe(false);
  expect(normalizeLook({ ...LOOK, theme: "nope" })).toBeNull();
});

test("an uploaded wallpaper never goes into a look", () => {
  const s: Settings = {
    ...DEFAULTS,
    background: { type: "image", value: "data:image/png;base64,AAAA", blur: 0, opacity: 100 },
  };
  const look = lookFromSettings(s);
  expect(look.background).toBeUndefined();
  // So applying the look keeps the upload where it is.
  expect("background" in lookPatch(look)).toBe(false);
  expect(encodeShareCode(look)).not.toContain("data");
});

test("a look patches exactly the appearance settings", () => {
  expect(Object.keys(lookPatch(LOOK)).sort()).toEqual(
    ["background", "customTheme", "glass", "googleFont", "snow", "snowStyle", "theme"],
  );
  expect(normalizeLook(lookFromSettings({ ...DEFAULTS, ...lookPatch(LOOK) } as Settings))).toEqual(LOOK);
});

test("preset names are cleaned and capped", () => {
  expect(cleanPresetName("  Snow\u0000 \n day\u202e ")).toBe("Snow day");
  expect(cleanPresetName("x".repeat(100))).toHaveLength(PRESET_NAME_MAX);
  // Cut by code point: no half an emoji at the end.
  expect(cleanPresetName("❄️".repeat(30) + "🎄".repeat(40)).endsWith("\ud83c")).toBe(false);
  expect(cleanPresetName(42)).toBe("");
});

test("presets are added, renamed and removed, up to the limit", () => {
  let list = normalizePresets([]);
  const added = addPreset(list, "  Cosy ", LOOK, "a1");
  expect(added).toEqual({ ok: true, presets: [{ id: "a1", name: "Cosy", look: LOOK }] });
  if (!added.ok) throw new Error();
  list = added.presets;
  expect(addPreset(list, "   ", LOOK).ok).toBe(false);

  const renamed = renamePreset(list, "a1", "Warm");
  expect(renamed.ok && renamed.presets[0].name).toBe("Warm");
  expect(renamePreset(list, "zz", "Warm").ok).toBe(false);
  expect(renamePreset(list, "a1", "").ok).toBe(false);
  expect(removePreset(list, "a1")).toEqual([]);

  const full = Array.from({ length: PRESETS_MAX }, (_, i) => ({ id: `p${i}`, name: `P${i}`, look: LOOK }));
  expect(addPreset(full, "One more", LOOK)).toEqual({
    ok: false,
    error: `You can keep up to ${PRESETS_MAX} presets. Delete one first.`,
  });
});

test("stored presets that do not check out are dropped", () => {
  const good = { id: "a1", name: "Good", look: LOOK };
  expect(
    normalizePresets([
      good,
      good,
      { id: "a2", name: "Bad look", look: { ...LOOK, theme: "nope" } },
      { id: "a3", name: "Bad colour", look: { ...LOOK, customTheme: { mode: "dark", accent: "red;}" } } },
      { id: "A B", name: "Bad id", look: LOOK },
      { id: "a4", name: "", look: LOOK },
      null,
      "a5",
    ]),
  ).toEqual([good]);
  expect(normalizePresets("nope")).toEqual([]);
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, look: LOOK }));
  expect(normalizePresets(many)).toHaveLength(PRESETS_MAX);
});
