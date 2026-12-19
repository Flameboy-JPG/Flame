import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let applyGoogleFont: (family: string) => void;
beforeAll(async () => {
  // A salted key, like a built app, so nothing here passes only because the
  // dev key happens to be cherri_settings.
  Object.assign(globalThis, {
    __API_POOL__: [],
    __API_URL__: "",
    __PORTABLE__: false,
    __STORAGE_SALT__: "test",
    __WISP_URL__: btoa([..."wss://baked.test/wi/"].reverse().join("")),
  });
  ({ applyGoogleFont } = await import("./settings"));
});

function withFontDocument(
  run: (properties: Map<string, string>, appended: { href?: string }[]) => void,
) {
  const properties = new Map<string, string>();
  const appended: { href?: string }[] = [];
  const fakeDocument = {
    getElementById: () => null,
    createElement: () => ({}),
    head: { appendChild: (node: { href?: string }) => appended.push(node) },
    documentElement: {
      dataset: {} as Record<string, string>,
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    },
  };
  const originalDocument = globalThis.document;
  Object.assign(globalThis, { document: fakeDocument });
  try {
    run(properties, appended);
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
}

test("bundled font choices never request a Google stylesheet", () => {
  withFontDocument((properties, appended) => {
    // Adwaita Sans included: Google does not carry it, so it has to stay here.
    for (const family of ["Adwaita Sans", "gg sans", "Netflix Sans", "Helvetica Neue"]) {
      applyGoogleFont(family);
      expect(properties.get("--cherri-font")).toBe(
        `"${family}", ui-sans-serif, system-ui, sans-serif`,
      );
    }
    expect(appended).toHaveLength(0);
  });
});

test("Inter is linked from Google at the UI's weights, whatever casing was stored", () => {
  withFontDocument((properties, appended) => {
    // "inter" is what a setting saved while Inter was bundled may hold, and
    // css2 answers 400 for that spelling.
    for (const stored of ["Inter", "inter"]) {
      applyGoogleFont(stored);
      expect(appended.at(-1)?.href).toBe(
        "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap",
      );
      expect(properties.get("--cherri-font")).toBe('"Inter", ui-sans-serif, system-ui, sans-serif');
    }
    applyGoogleFont("Space Grotesk");
    expect(appended.at(-1)?.href).toBe(
      "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;400;500;600;700&display=swap",
    );
  });
});

test("an accent picked on the fern theme re-derives the whole theme from it", async () => {
  const { CUSTOM_THEME_PROPS, FERN_ACCENTS, applyTheme } = await import("./settings");
  const mint = FERN_ACCENTS.find((a) => a.id === "mint")!.hex;
  expect(FERN_ACCENTS).toHaveLength(12);
  withFontDocument((properties) => {
    // "light" is what the custom theme's editor may have left behind.
    applyTheme("fern", { mode: "light", accent: "#FECACA" });
    expect(properties.size).toBe(CUSTOM_THEME_PROPS.length);
    expect(properties.get("--accent")).toBe("#fecaca");
    expect(properties.get("--border")).toBe("rgba(254, 202, 202, 0.24)");
    expect(properties.get("--accent-2")).toBe("color-mix(in srgb, #fecaca 72%, black)");
    // Dark whatever the editor's mode, and under the name glass mode reads.
    expect(properties.get("--bg-base")).toBe("hsl(0 33% 3%)");
    expect(properties.has("--bg")).toBe(false);

    // White has no hue to keep: its secondary and glow stay grey, where the
    // custom theme's saturation floor would make the secondary pink.
    applyTheme("fern", { mode: "dark", accent: "#ffffff" });
    expect(properties.get("--accent-2")).toBe("color-mix(in srgb, #ffffff 72%, black)");
    expect(properties.get("--accent-glow")).toBe("rgba(255, 255, 255, 0.74)");

    // The default accent is the theme block's own: the pick comes off.
    applyTheme("fern", { mode: "dark", accent: mint });
    expect(properties.size).toBe(0);

    // And a pick does not follow the user onto another theme.
    applyTheme("fern", { mode: "dark", accent: "#fecaca" });
    expect(properties.size).toBe(CUSTOM_THEME_PROPS.length);
    applyTheme("mono", { mode: "dark", accent: "#fecaca" });
    expect(properties.size).toBe(0);
  });
});

test("void takes a picked accent onto neutral surfaces", async () => {
  const { CUSTOM_THEME_PROPS, voidThemeVars } = await import("./settings");
  const vars: Record<string, string> = voidThemeVars("#FECACA");
  // Every token, or a pick would leave some of the last theme behind.
  expect(Object.keys(vars).sort()).toEqual([...CUSTOM_THEME_PROPS].sort());
  expect(vars["--accent"]).toBe("#fecaca");
  expect(vars["--accent-2"]).toBe("color-mix(in srgb, #fecaca 72%, black)");
  expect(vars["--accent-glow"]).toBe("rgba(254, 202, 202, 0.74)");
  // Nothing of the pick in the surfaces or the text: it is a plain dark theme.
  const rest = Object.entries(vars).filter(([k]) => !k.startsWith("--accent"));
  expect(rest.some(([, v]) => /254|202|fecaca/.test(v))).toBe(false);
  expect(voidThemeVars("#bfdbfe")["--bg"]).toBe(vars["--bg"]);
});

// Picking Mint writes nothing, so what Mint looks like is the block's doing.
// It has to be what any other accent gets, or Mint is the odd one out.
test("the fern theme block in App.css is the theme derived from the default accent", async () => {
  const { FERN_ACCENT_DEFAULT, FERN_THEME_ATTR, fernThemeVars } = await import("./settings");
  const css = readFileSync(join(import.meta.dir, "../App.css"), "utf8");
  // The site's name is not a theme name anywhere a page or stylesheet shows it.
  expect(css).not.toContain('data-theme="fern"');
  const block = new RegExp(`\\[data-theme="${FERN_THEME_ATTR}"\\] \\{([^}]+)\\}`).exec(css)![1];
  const written = Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1].replace(/^(--bg(?:-[1-4])?)-base$/, "$1"), m[2]]),
  );
  expect(written).toEqual(fernThemeVars(FERN_ACCENT_DEFAULT));
});

test("every listed theme has a block in App.css that sets all the tokens", async () => {
  const { CUSTOM_THEME_PROPS, THEMES } = await import("./settings");
  const css = readFileSync(join(import.meta.dir, "../App.css"), "utf8");
  for (const { id } of THEMES) {
    if (id === "custom" || id === "fern") continue;
    const block = new RegExp(`\\[data-theme="${id}"\\] \\{([^}]+)\\}`).exec(css)?.[1] ?? "";
    // Surfaces under their -base names, or glass mode cannot tint them.
    const names = [...block.matchAll(/(--[\w-]+):/g)].map((m) => m[1].replace(/-base$/, ""));
    expect([id, ...names.sort()]).toEqual([id, ...[...CUSTOM_THEME_PROPS].sort()]);
  }
});

// Every accent fill carries black text (CLAUDE.md), so a seasonal accent too
// dark for it would make every primary button unreadable.
test("the seasonal themes' accents stay readable under black text", () => {
  const css = readFileSync(join(import.meta.dir, "../App.css"), "utf8");
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  for (const id of ["christmas", "winter", "frost", "mistletoe", "candycane"]) {
    const hex = new RegExp(`\\[data-theme="${id}"\\] \\{[^}]*--accent: #([0-9a-f]{6});`).exec(css)![1];
    const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect((luminance + 0.05) / 0.05).toBeGreaterThanOrEqual(4.5);
  }
});

// A build gives each stylesheet key a nonce; the page must get that, never the
// name. Without a map (dev, bun) the key comes back, so nothing else changes.
test("themeAttr hands a theme its build nonce, and the key when there is none", async () => {
  const { FERN_THEME_ATTR, themeAttr } = await import("./settings");
  expect(themeAttr("midnight")).toBe("midnight");
  Object.assign(globalThis, { __THEME_ATTRS__: { midnight: "k3x9q2", [FERN_THEME_ATTR]: "b7d0ya" } });
  try {
    expect(themeAttr("midnight")).toBe("k3x9q2");
    expect(themeAttr(FERN_THEME_ATTR)).toBe("b7d0ya");
    expect(themeAttr("custom")).toBe("custom");
  } finally {
    Object.assign(globalThis, { __THEME_ATTRS__: undefined });
  }
});

test("the custom theme still writes every token, surfaces under their -base names", async () => {
  const { CUSTOM_THEME_PROPS, applyTheme } = await import("./settings");
  withFontDocument((properties) => {
    applyTheme("custom", { mode: "dark", accent: "#fecaca" });
    expect(properties.size).toBe(CUSTOM_THEME_PROPS.length);
    // The fern theme's darkened secondary is not the custom theme's.
    expect(properties.get("--accent-2")).toBe("hsl(0 90% 70%)");
    expect(properties.has("--bg-2-base")).toBe(true);
    expect(properties.has("--bg-2")).toBe(false);
  });
});

test("a stored theme the list does not have reads back as the default", async () => {
  const { DEFAULTS, THEMES, readSettings, writeSettings } = await import("./settings");
  // Tests run as Cherri, whose list has no "fern": what a copy of the other
  // site's settings holds.
  expect(THEMES.some((t) => t.id === "fern")).toBe(false);
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    writeSettings({ ...DEFAULTS, theme: "fern" });
    expect(readSettings().theme).toBe("cherri");
    writeSettings({ ...DEFAULTS, theme: "nope" as never });
    expect(readSettings().theme).toBe("cherri");
    writeSettings({ ...DEFAULTS, theme: "mono" });
    expect(readSettings().theme).toBe("mono");
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("uncloaking restores the icon the page shipped with, not a fetched file", async () => {
  const { applyCloak } = await import("./settings");
  const shipped = "data:image/svg+xml;base64,AAAA";
  const link = {
    rel: "icon",
    href: shipped,
    getAttribute: (name: string) => (name === "href" ? shipped : null),
  };
  const originalDocument = globalThis.document;
  Object.assign(globalThis, { document: { title: "", querySelector: () => link } });

  try {
    applyCloak("google-docs");
    expect(link.href).not.toBe(shipped);
    applyCloak("none");
    expect(link.href).toBe(shipped);
  } finally {
    Object.assign(globalThis, { document: originalDocument });
  }
});

test("a corrupted sidebarOrder value reads back as a string array", async () => {
  const { readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    expect(readSettings().sidebarOrder).toEqual([]);
    writeSettings({ sidebarOrder: "chat" } as never);
    expect(readSettings().sidebarOrder).toEqual([]);
    writeSettings({ sidebarOrder: ["chat", 4, null, "music"] } as never);
    expect(readSettings().sidebarOrder).toEqual(["chat", "music"]);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("a corrupted mutedChannels value reads back as a string array", async () => {
  const { readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    writeSettings({ mutedChannels: "general" } as never);
    expect(readSettings().mutedChannels).toEqual([]);
    writeSettings({ mutedChannels: ["memes", 4, null] } as never);
    expect(readSettings().mutedChannels).toEqual(["memes"]);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("a stored copy still carrying a retired setting reads as usual", async () => {
  const { readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    // proxyFlags was defaulted and merged until 2026-10, and read by nothing.
    writeSettings({ theme: "mono", wisp: "wss://a/", proxyFlags: { strictRewrites: false } } as never);
    expect(readSettings().theme).toBe("mono");
    expect(readSettings().wisp).toBe("wss://a/");
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("gif favorites keep only well-formed entries, capped", async () => {
  const { GIF_FAV_MAX, readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    writeSettings({ gifFavorites: "abc" } as never);
    expect(readSettings().gifFavorites).toEqual([]);
    writeSettings({ gifFavorites: [{ id: "a", url: "u" }, { id: 1 }, null, "x"] } as never);
    expect(readSettings().gifFavorites).toEqual([{ id: "a", url: "u" }]);
    const many = Array.from({ length: GIF_FAV_MAX + 5 }, (_, i) => ({ id: `g${i}`, url: "u" }));
    writeSettings({ gifFavorites: many } as never);
    expect(readSettings().gifFavorites).toHaveLength(GIF_FAV_MAX);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

// `quota` is the most characters the values may add up to, as a browser's
// per-origin limit is: a write past it throws and leaves the old value.
function fakeStorage(entries: Record<string, string>, quota = Infinity) {
  const m = new Map(Object.entries(entries));
  const storage = {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let used = String(v).length;
      for (const [key, value] of m) if (key !== k) used += value.length;
      if (used > quota) throw new Error("QuotaExceededError");
      m.set(k, String(v));
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
  return { storage: storage as Storage, m };
}

const oldSchema = JSON.stringify({ theme: "fall", wisp: "wss://a/" });
const newSchema = JSON.stringify({ theme: "mono", wisp: "wss://a/", mutedChannels: [] });

test("a new build adopts the newest settings a past build left and drops the rest", async () => {
  const { migrateSettingsKey } = await import("./settings");
  const { storage, m } = fakeStorage({
    abc1: oldSchema,
    abc2: newSchema,
    cherri_settings: oldSchema,
    cherri_eq_v1: "{}",
    q9: JSON.stringify({ theme: 3 }),
    x7: "not json",
  });
  migrateSettingsKey(storage, "zzz1");
  expect(m.get("zzz1")).toBe(newSchema);
  expect(m.has("abc1")).toBe(false);
  expect(m.has("abc2")).toBe(false);
  expect([...m.keys()].sort()).toEqual(["cherri_eq_v1", "cherri_settings", "q9", "x7", "zzz1"]);
});

test("existing settings on the current key are kept and stale copies still cleared", async () => {
  const { migrateSettingsKey } = await import("./settings");
  const { storage, m } = fakeStorage({ zzz1: oldSchema, abc2: newSchema });
  migrateSettingsKey(storage, "zzz1");
  expect(m.get("zzz1")).toBe(oldSchema);
  expect(m.has("abc2")).toBe(false);
});

test("with no past build copy the legacy key is copied, not moved", async () => {
  const { migrateSettingsKey } = await import("./settings");
  const { storage, m } = fakeStorage({ cherri_settings: oldSchema });
  migrateSettingsKey(storage, "zzz1");
  expect(m.get("zzz1")).toBe(oldSchema);
  expect(m.get("cherri_settings")).toBe(oldSchema);
});

test("settings under the salted key survive export, import and reset", async () => {
  const { DEFAULTS, exportAll, importAll, readSettings, resetAll, writeSettings } =
    await import("./settings");
  const { storage, m } = fakeStorage({});
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: storage });

  try {
    writeSettings({ ...DEFAULTS, theme: "mono" });
    m.set("cherri_settings", JSON.stringify({ theme: "light" }));
    const file = exportAll();
    expect(JSON.parse(file).cherri_settings.theme).toBe("mono");

    m.clear();
    importAll(file);
    expect(readSettings().theme).toBe("mono");

    resetAll();
    expect(m.size).toBe(0);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

const DEVICE_KEYS = {
  cherri_dev: "id.sig",
  cherri_dev_hello: "1",
  cherri_dev_sync: "2",
  cherri_device: "legacy",
  cherri_device_synced: "1",
  cherri_visitor_token: "v.sig",
};

test("export leaves device ids out, import ignores them and reset keeps them", async () => {
  const { exportAll, importAll, resetAll } = await import("./settings");
  const { storage, m } = fakeStorage({ ...DEVICE_KEYS, cherri_bookmarks: "[1]" });
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: storage });

  try {
    const file = exportAll();
    const exported = JSON.parse(file);
    expect(exported.cherri_bookmarks).toEqual([1]);
    for (const k of Object.keys(DEVICE_KEYS)) expect(k in exported).toBe(false);

    // A file from another device (or an older export) that carries ids.
    importAll(JSON.stringify({ ...DEVICE_KEYS, cherri_dev: "theirs.sig", cherri_bookmarks: [2] }));
    expect(m.get("cherri_dev")).toBe("id.sig");
    expect(m.get("cherri_visitor_token")).toBe("v.sig");
    expect(m.get("cherri_bookmarks")).toBe("[2]");

    resetAll();
    expect(Object.fromEntries(m)).toEqual(DEVICE_KEYS);

    // Importing onto a device that has none must not create them either.
    m.clear();
    importAll(JSON.stringify(DEVICE_KEYS));
    expect(m.size).toBe(0);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("the baked wisp default is never written to storage", async () => {
  const { DEFAULTS, readSettings, writeSettings } = await import("./settings");
  expect(DEFAULTS.wisp).toBe("wss://baked.test/wi/");
  const originalStorage = globalThis.localStorage;
  const { storage, m } = fakeStorage({});
  Object.assign(globalThis, { localStorage: storage });
  try {
    writeSettings({ ...DEFAULTS });
    expect([...m.values()].join()).not.toContain("baked.test");
    expect(readSettings().wisp).toBe(DEFAULTS.wisp);
    writeSettings({ ...DEFAULTS, wisp: "wss://mine.test/" });
    expect(readSettings().wisp).toBe("wss://mine.test/");
    writeSettings({ ...DEFAULTS, wisp: "wss://southpadreislandkiteboarding.com/socket/" });
    expect(readSettings().wisp).toBe(DEFAULTS.wisp);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

// Written as plain strings on purpose: a decoded value that lost its trailing
// slash would stop matching what people have stored, and this is what catches it.
test("a stored retired wisp default resets to the current one, and none is plain text in the source", async () => {
  const { DEFAULTS, readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  const { storage, m } = fakeStorage({});
  Object.assign(globalThis, { localStorage: storage });
  try {
    writeSettings({ ...DEFAULTS, theme: "mono" });
    const [key] = [...m.keys()];
    for (const retired of ["wss://fern.best/wisp/", "wss://fern.best/socket/"]) {
      m.set(key, JSON.stringify({ theme: "mono", wisp: retired }));
      expect(readSettings().wisp).toBe(DEFAULTS.wisp);
    }
    m.set(key, JSON.stringify({ theme: "mono", wisp: "wss://fern.best/other/" }));
    expect(readSettings().wisp).toBe("wss://fern.best/other/");
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
  expect(readFileSync(join(import.meta.dir, "settings.ts"), "utf8")).not.toContain("fern.best");
});

test("a stored blob is parsed once, and a write from outside this module is still seen", async () => {
  const { DEFAULTS, readSettings, writeSettings } = await import("./settings");
  const { storage, m } = fakeStorage({});
  const originalStorage = globalThis.localStorage;
  const originalParse = JSON.parse;
  let parses = 0;
  Object.assign(globalThis, { localStorage: storage });
  JSON.parse = (...args: Parameters<typeof originalParse>) => (parses++, originalParse(...args));

  try {
    writeSettings({ ...DEFAULTS, theme: "mono" });
    const first = readSettings();
    expect(first.theme).toBe("mono");
    expect(readSettings()).toBe(first);
    expect(parses).toBe(1);

    // Another tab, or a cloud-save pull: the key changes with no write here.
    const [key] = [...m.keys()];
    m.set(key, JSON.stringify({ theme: "light", wisp: "" }));
    expect(readSettings().theme).toBe("light");
    expect(first.theme).toBe("mono");

    m.delete(key);
    expect(readSettings()).toBe(DEFAULTS);
  } finally {
    JSON.parse = originalParse;
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

test("a write while logged in is marked for cloud save, and the mark stays out of an export", async () => {
  const { DEFAULTS, exportAll, writeSettings } = await import("./settings");
  const { UNPUSHED_SETTINGS_KEY, unpushedSettingsKey } = await import("./settingsSync");
  const { storage, m } = fakeStorage({});
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: storage });

  try {
    writeSettings({ ...DEFAULTS, theme: "mono" });
    expect(m.has(UNPUSHED_SETTINGS_KEY)).toBe(false);

    m.set("session_token", "abc");
    writeSettings({ ...DEFAULTS, theme: "light" });
    const key = unpushedSettingsKey();
    expect(JSON.parse(m.get(key ?? "") ?? "{}").theme).toBe("light");
    expect(exportAll()).not.toContain(UNPUSHED_SETTINGS_KEY);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});

const IMAGE = `data:image/png;base64,${"A".repeat(4000)}`;
const OTHER_IMAGE = `data:image/png;base64,${"B".repeat(4000)}`;
const WALLPAPER = "cherri_wallpaper";

// The settings module against a storage of its own, logged out.
async function withStorage(
  made: ReturnType<typeof fakeStorage>,
  run: (settings: typeof import("./settings"), key: string) => void,
) {
  const settings = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: made.storage });
  try {
    // Whichever key this run of the module reads: salted here, plain when
    // another test file loaded it first.
    settings.resetAll();
    settings.writeSettings({ ...settings.DEFAULTS });
    const [key] = [...made.m.keys()];
    made.m.clear();
    run(settings, key);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
}

test("an uploaded wallpaper is kept out of the settings blob and reads back as before", async () => {
  const made = fakeStorage({});
  await withStorage(made, ({ DEFAULTS, patchSettings, readSettings }, key) => {
    const background = { ...DEFAULTS.background, type: "image" as const, value: IMAGE };
    patchSettings({ background });
    expect(made.m.get(WALLPAPER)).toBe(IMAGE);
    expect(made.m.get(key)).not.toContain("AAAA");
    expect(readSettings().background).toEqual(background);

    // Any other change writes and reads the small blob only.
    const touched: string[] = [];
    const { getItem, setItem } = made.storage;
    made.storage.getItem = (k) => (touched.push(k), getItem(k));
    made.storage.setItem = (k, v) => (touched.push(k), setItem(k, v));
    patchSettings({ theme: "mono" });
    patchSettings({ background: { ...readSettings().background, blur: 8 } });
    expect(readSettings().background).toEqual({ ...background, blur: 8 });
    expect(touched).not.toContain(WALLPAPER);

    // A second upload replaces the image, and what the blob holds in its
    // place changes with it, so other tabs hear about it.
    const placeholder = () => JSON.parse(made.m.get(key) ?? "{}").background.value;
    const before = placeholder();
    patchSettings({ background: { ...readSettings().background, value: OTHER_IMAGE } });
    expect(made.m.get(WALLPAPER)).toBe(OTHER_IMAGE);
    expect(placeholder()).not.toBe(before);
    expect(readSettings().background.value).toBe(OTHER_IMAGE);

    patchSettings({ background: { ...background, value: "https://example.test/a.png" } });
    expect(made.m.has(WALLPAPER)).toBe(false);
    expect(readSettings().background.value).toBe("https://example.test/a.png");
  });
});

test("an upload the store has no room for throws and changes nothing", async () => {
  const made = fakeStorage({}, 6000);
  await withStorage(made, ({ DEFAULTS, patchSettings, readSettings }, key) => {
    const background = { ...DEFAULTS.background, type: "image" as const, value: IMAGE };
    patchSettings({ background });
    const before = made.m.get(key);
    const tooBig = `data:image/png;base64,${"C".repeat(7000)}`;
    expect(() => patchSettings({ background: { ...background, value: tooBig } })).toThrow();
    expect(made.m.get(key)).toBe(before);
    expect(readSettings().background.value).toBe(IMAGE);
  });
});

test("a wallpaper inside an existing blob moves out on first read, in a store it does not fit in twice", async () => {
  const made = fakeStorage({}, 6000);
  await withStorage(made, ({ readSettings }, key) => {
    const old = JSON.stringify({ theme: "mono", wisp: "", background: { type: "image", value: IMAGE, blur: 4 } });
    made.m.set(key, old);
    const read = readSettings();
    expect(read.theme).toBe("mono");
    expect(read.background).toEqual({ type: "image", value: IMAGE, blur: 4, opacity: 100 });
    expect(made.m.get(WALLPAPER)).toBe(IMAGE);
    expect(made.m.get(key)?.length).toBeLessThan(200);
    expect(readSettings()).toBe(read);

  });
});

test("a wallpaper that cannot be moved out stays in the blob, and settings still save", async () => {
  const made = fakeStorage({});
  await withStorage(made, ({ patchSettings, readSettings }, key) => {
    const { setItem } = made.storage;
    made.storage.setItem = (k, v) => {
      if (k === WALLPAPER) throw new Error("QuotaExceededError");
      setItem(k, v);
    };
    const old = JSON.stringify({ theme: "mono", wisp: "", background: { type: "image", value: IMAGE } });
    made.m.set(key, old);
    expect(readSettings().background.value).toBe(IMAGE);
    expect(made.m.get(key)).toBe(old);

    patchSettings({ theme: "light" });
    expect(readSettings().theme).toBe("light");
    expect(readSettings().background.value).toBe(IMAGE);
    expect(made.m.get(key)).toContain("AAAA");
  });
});

test("a browser without the image shows none and does not take it from the one that has it", async () => {
  const made = fakeStorage({});
  await withStorage(made, ({ patchSettings, readSettings }, key) => {
    // What a pull leaves on the account's second device.
    const sentinel = "data:,device-wallpaper-abc";
    made.m.set(key, JSON.stringify({ theme: "mono", wisp: "", background: { type: "image", value: sentinel } }));
    expect(readSettings().background).toEqual({ type: "image", value: "", blur: 0, opacity: 100 });

    patchSettings({ theme: "light" });
    patchSettings({ background: { ...readSettings().background, type: "none" } });
    expect(JSON.parse(made.m.get(key) ?? "{}").background).toEqual({
      type: "none",
      value: sentinel,
      blur: 0,
      opacity: 100,
    });
    expect(readSettings().background.value).toBe("");

    // Its own upload shows here, and still reaches the other device as a sentinel.
    patchSettings({ background: { ...readSettings().background, type: "image", value: IMAGE } });
    expect(readSettings().background.value).toBe(IMAGE);
    expect(made.m.get(key)).not.toContain("AAAA");
  });
});

test("the wallpaper survives export and import in the settings, and reset removes it", async () => {
  const made = fakeStorage({});
  await withStorage(made, ({ DEFAULTS, exportAll, importAll, patchSettings, readSettings, resetAll }) => {
    patchSettings({ background: { ...DEFAULTS.background, type: "image", value: IMAGE } });
    const file = exportAll();
    expect(JSON.parse(file).cherri_settings.background.value).toBe(IMAGE);
    expect(Object.keys(JSON.parse(file))).not.toContain(WALLPAPER);

    resetAll();
    expect(made.m.size).toBe(0);
    expect(readSettings().background.value).toBe("");

    importAll(file);
    expect(made.m.get(WALLPAPER)).toBe(IMAGE);
    expect(readSettings().background.value).toBe(IMAGE);
  });
});

test("the pre-salt copy loses its wallpaper without replacing the current one", async () => {
  const { migrateSettingsKey } = await import("./settings");
  const legacy = JSON.stringify({ theme: "fall", wisp: "", background: { type: "image", value: IMAGE } });

  // A salted copy exists, so the old one is dead weight in every cloud save.
  const dead = fakeStorage({ zzz1: newSchema, cherri_settings: legacy, [WALLPAPER]: OTHER_IMAGE });
  migrateSettingsKey(dead.storage, "zzz1");
  expect(dead.m.get("cherri_settings")).not.toContain("AAAA");
  expect(dead.m.get(WALLPAPER)).toBe(OTHER_IMAGE);
  expect(dead.m.get("zzz1")).toBe(newSchema);

  // Nothing newer: it is adopted, in a store its copy would not have fit in.
  const only = fakeStorage({ cherri_settings: legacy }, 6000);
  migrateSettingsKey(only.storage, "zzz1");
  expect(only.m.get(WALLPAPER)).toBe(IMAGE);
  expect(only.m.get("zzz1")).toBe(only.m.get("cherri_settings"));
  expect(only.m.get("zzz1")).toContain("data:,device-wallpaper-");
});

test("no settings key contains a literal the postbuild fingerprint scrub rewrites", async () => {
  const { DEFAULTS } = await import("./settings");
  // @ts-expect-error -- plain .mjs build script, no declaration file
  const { FINGERPRINT_LITERALS } = await import("../../build/runtime-manifest.mjs");
  const hit = Object.keys(DEFAULTS).filter((key) =>
    FINGERPRINT_LITERALS.some((literal: string) => key.includes(literal)),
  );
  expect(hit).toEqual([]);
});

test("the accurate visualizer is off until switched on, and stays as set", async () => {
  const { DEFAULTS, readSettings, writeSettings } = await import("./settings");
  const originalStorage = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: fakeStorage({}).storage });

  try {
    // Routing playback through Web Audio is for good, so nobody gets it unasked.
    expect(DEFAULTS.accurateSpectrum).toBe(false);
    expect(readSettings().accurateSpectrum).toBe(false);
    writeSettings({ ...DEFAULTS, accurateSpectrum: true });
    expect(readSettings().accurateSpectrum).toBe(true);
  } finally {
    Object.assign(globalThis, { localStorage: originalStorage });
  }
});
