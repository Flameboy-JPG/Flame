import { Suspense, lazy, useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { motion, AnimatePresence, useReducedMotion, type Variants } from "motion/react";
import {
  X,
  Palette,
  Globe,
  EyeOff,
  Database,
  Info,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Upload,
  Check,
  Download,
  FlaskConical,
  Search,
  Scale,
  MessageSquare,
  Music,
  Pencil,
  Share2,
  Trash2,
} from "lucide-react";
import {
  SEARCH_ENGINES,
  DEFAULT_SEARCH_ENGINE_ID,
  resolveSearchTemplate,
  searchEngineById,
} from "../lib/searchEngines";
import {
  isMembraneEnabled,
  setMembraneEnabled,
  UA_PRESETS,
  UA_PRESET_GROUPS,
} from "../lib/riptide";
import { SCRAMJET_DEV_FLAGS, scramjetFlagDefault } from "../lib/proxyConfig";
import {
  THEMES,
  CLOAKS,
  cloakFavicon,
  readSettings,
  patchSettings,
  applySettings,
  applyTheme,
  applyGlass,
  applyGoogleFont,
  applyCloak,
  openInAboutBlank,
  exportAll,
  importAll,
  clearBrowsingData,
  resetAll,
  CUSTOM_THEME_PROPS,
  DEFAULTS,
  GLASS_LIMITS,
  BUNDLED_FONTS,
  ACCENT_THEME,
  FERN_ACCENTS,
  FERN_ACCENT_DEFAULT,
  type CustomThemeMode,
  type CustomThemeVarName,
  type BackgroundType,
  type Settings,
  onSettingsChange,
} from "../lib/settings";
import type { SnowStyle } from "../lib/snow";
import { perfReason, usePerfMode, type PerfSetting } from "../lib/perfMode";
import { WIDGETS, toggleWidget } from "../lib/homeWidgets";
import { CLOUD_SAVE_RESTORED } from "../lib/cloudSave";
import {
  getPreferredStreamSource,
  setPreferredStreamSource,
  MUSIC_SOURCES,
} from "../lib/music";
import { choiceDialog, confirmDialog, promptDialog } from "../lib/dialog";
import { copyText } from "../lib/clipboard";
import { loadStyle } from "../lib/externals";
import LegalSection from "./Legal";
import ElasticSlider from "./ElasticSlider";
import { APP_VERSION, BUILD_ID, BUILD_TIME, VERSION_LABEL } from "../lib/version";
import {
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  ERROR_BANNER,
  FERN_CHIP,
  FERN_CHIP_ON,
  FERN_SEARCH,
  btnDense,
} from "../lib/ui";
import { BRAND, FERN_BRAND, NAME } from "../lib/brand";
import { sidebarGroups } from "../lib/internalPages";
import { ME_REFRESHED, getModAccess } from "../lib/me";
import { Glide } from "../v2/Fx";
import InlineEditRow from "./InlineEditRow";
import {
  PRESET_NAME_MAX,
  addPreset,
  decodeShareCode,
  encodeShareCode,
  lookFromSettings,
  lookPatch,
  normalizeLook,
  normalizePresets,
  removePreset,
  renamePreset,
  type AppearancePreset,
  type Look,
} from "../lib/themeShare";

// Fern's hold-to-confirm button. Lazy and behind the build-time global, so
// Cherri's bundle never carries it.
const Hold = __FERN_BRAND__ ? lazy(() => import("../v2/Hold")) : null;

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

type Section =
  | "appearance"
  | "search"
  | "chat"
  | "music"
  | "proxy"
  | "cloaking"
  | "data"
  | "dev"
  | "legal"
  | "about";

const SECTIONS: {
  id: Section;
  label: string;
  icon: React.ReactNode;
  // What Fern's page search matches besides the label: the names of the
  // settings inside, lower case.
  keywords: string;
}[] = [
  { id: "appearance", label: "Appearance", icon: <Palette size={15} strokeWidth={2} />,
    keywords: "accent theme custom theme color colour glass mode blur tint effects performance mode slow lag low end chromebook falling snow wind flakes presets save look share code import new tab show shortcuts background wallpaper image opacity sidebar order reorder font" },
  { id: "search", label: "Search", icon: <Search size={15} strokeWidth={2} />,
    keywords: "search engine address bar custom url preview" },
  { id: "chat", label: "Chat", icon: <MessageSquare size={15} strokeWidth={2} />,
    keywords: "muted channels mute unmute" },
  { id: "music", label: "Music", icon: <Music size={15} strokeWidth={2} />,
    keywords: "search source" },
  { id: "proxy", label: "Proxy", icon: <Globe size={15} strokeWidth={2} />,
    keywords: "legacy games wisp server transport epoxy libcurl browser identity mirror disguise user agent" },
  { id: "cloaking", label: "Cloaking", icon: <EyeOff size={15} strokeWidth={2} />,
    keywords: "tab disguise cloak auto cover frame confirm before leave character masking open in about:blank panic key panic redirect url" },
  { id: "data", label: "Data", icon: <Database size={15} strokeWidth={2} />,
    keywords: "storage export settings import settings danger zone clear browsing data reset all settings" },
  { id: "dev", label: "Dev", icon: <FlaskConical size={15} strokeWidth={2} />,
    keywords: "experimental flags riptide membrane scramjet flags" },
  { id: "legal", label: "Legal", icon: <Scale size={15} strokeWidth={2} />,
    keywords: "privacy policy terms of service" },
  { id: "about", label: "About", icon: <Info size={15} strokeWidth={2} />,
    keywords: "build version built credits" },
];

const CUSTOM_VAR_LABELS: Record<CustomThemeVarName, string> = {
  "--bg": "Background",
  "--bg-1": "Background (elevated 1)",
  "--bg-2": "Background (elevated 2)",
  "--bg-3": "Background (elevated 3)",
  "--bg-4": "Background (elevated 4)",
  "--accent": "Accent",
  "--accent-2": "Accent (secondary)",
  "--accent-glow": "Accent glow",
  "--text": "Text",
  "--text-muted": "Muted text",
  "--bright-text": "Bright text",
  "--border": "Border",
  "--border-2": "Border (2)",
  "--border-3": "Border (3)",
  "--border-4": "Border (4)",
};

// Fern's vocabulary for a section drawn on its settings page. Each use sits
// beside the modal's own classes, behind __FERN__, so Cherri's build drops
// these. A group of settings is one card, and whatever sits on a card is
// filled a step lighter than it: the modal's controls are outlined for its
// darker surface, and an outline on a card of its own colour is an empty box.
const F_GROUPS = "flex flex-col gap-4";
const F_CARD = "rounded-3xl bg-(--bg-2) p-5";
// A group's heading: straight above its control or rows, or above a sentence.
const F_HEAD = "mb-4 text-sm font-semibold text-(--bright-text)";
const F_HEAD_TIGHT = "mb-1 text-sm font-semibold text-(--bright-text)";
const F_NOTE = "mb-4 text-[13px] text-(--text-muted)";
// A choice with a name and a line about it, or a swatch. 18px corners: the
// 1.5rem that rounded-xl means on Fern turns a two-line button into a stadium.
const F_TILE =
  "relative flex flex-col items-start rounded-[18px] bg-(--bg-3) p-3 text-left transition-colors hover:bg-(--bg-4)";
const F_TILE_ON =
  "relative flex flex-col items-start rounded-[18px] bg-(--bg-3) p-3 text-left ring-1 ring-(--accent)";
const F_TILE_NAME = "text-[13px] font-medium text-(--bright-text)";
const F_TILE_SUB = "text-xs text-(--text-muted)";
// The recipes are drawn for the page. On a card their resting fill is the
// card's own, so each moves one step up the surface ladder.
const onCard = (recipe: string) =>
  recipe.replace("bg-(--bg-2)", "bg-(--bg-3)").replace("hover:bg-(--bg-3)", "hover:bg-(--bg-4)");
// Marked pure: a call at the top of the module is otherwise kept in Cherri's
// build, which never reads what it returns.
const F_CHIP = /* @__PURE__ */ onCard(FERN_CHIP);
const F_BTN = /* @__PURE__ */ onCard(BTN_SECONDARY);
const F_ICON = /* @__PURE__ */ onCard(BTN_ICON);
const F_FIELD =
  "h-9 rounded-pill border border-transparent bg-(--bg-3) px-4 text-[13px] text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)";
// Something to read, not to type in: a preview, an empty state.
const F_WELL = "rounded-[18px] bg-(--bg-3) px-4 py-3 text-[13px] text-(--text-muted)";
// A name and its value, on one line of a list.
const F_LINE = "flex items-center justify-between gap-4 text-[13px]";

const THEME_MODES: { id: CustomThemeMode; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
];
const BACKGROUND_TYPES: { id: BackgroundType; label: string }[] = [
  { id: "none", label: "None" },
  { id: "color", label: "Color" },
  { id: "image", label: "Image" },
];
const SNOW_CHOICES: { key: keyof SnowStyle; label: string; options: { id: string; label: string }[] }[] = [
  { key: "amount", label: "Amount", options: [{ id: "light", label: "Light" }, { id: "normal", label: "Normal" }, { id: "heavy", label: "Heavy" }] },
  { key: "size", label: "Flake size", options: [{ id: "small", label: "Small" }, { id: "normal", label: "Normal" }, { id: "big", label: "Big" }] },
  { key: "speed", label: "Speed", options: [{ id: "slow", label: "Slow" }, { id: "normal", label: "Normal" }, { id: "fast", label: "Fast" }] },
  { key: "wind", label: "Wind", options: [{ id: "left", label: "Left" }, { id: "none", label: "None" }, { id: "right", label: "Right" }] },
];

const PERF_CHOICES: { id: PerfSetting; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
];

/** Three options: the elastic slider on Fern, the segmented row on Cherri
 * (same markup as the Background picker). Snow's, and performance mode's. */
function SnowChoice({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (__FERN__)
    return (
      <div className="w-60 max-w-full">
        <ElasticSlider options={options} value={value} onChange={onChange} label={label} />
      </div>
    );
  return (
    <div className="grid grid-cols-3 gap-1 max-w-full rounded-xl bg-(--bg) border border-(--border-4) p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`h-8 px-3 rounded-xl text-xs font-medium transition-colors ${
            value === o.id
              ? "bg-(--accent) text-black"
              : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2)"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
const ENGINES: { id: Settings["engine"]; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "stomp", label: "STomp" },
];
const TRANSPORTS: { id: Settings["transport"]; label: string }[] = [
  { id: "epoxy", label: "Epoxy" },
  { id: "libcurl", label: "OpenSSL" },
];
const IDENTITIES: { id: Settings["identityMode"]; label: string }[] = [
  { id: "mirror", label: "Mirror" },
  { id: "disguise", label: "Disguise" },
];

// The mark on the selected tile.
function TileCheck() {
  return (
    <Check
      size={14}
      strokeWidth={2.5}
      aria-hidden="true"
      className="absolute top-3 right-3 text-(--accent)"
    />
  );
}

// Fern's colour well: one round swatch that is itself the picker. `shown` is
// what the swatch paints, which for a variable nobody has overridden is not
// what the picker would open on.
function FernColor({
  shown,
  value,
  onChange,
  label,
}: {
  shown: string;
  value: string;
  onChange: (hex: string) => void;
  label: string;
}) {
  return (
    <label
      className="relative block size-8 shrink-0 overflow-hidden rounded-full ring-1 ring-(--bright-text)/25"
      style={{ backgroundColor: shown }}
    >
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      />
    </label>
  );
}

function Toggle({
  value,
  onChange,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      onClick={() => onChange(!value)}
      className={
        __FERN__
          ? `relative h-6 w-11 shrink-0 rounded-full border transition-colors active:scale-95 ${value ? "border-transparent bg-(--accent)" : "border-(--bright-text)/25 bg-transparent"}`
          : `relative w-10 h-5.5 rounded-xl transition-colors duration-200 ${value ? "bg-(--accent)" : "bg-(--bg-4)"}`
      }
    >
      <motion.div
        animate={{ x: value ? 20 : __FERN__ ? 0 : 2 }}
        transition={
          __FERN__
            ? { type: "spring", duration: 0.45, bounce: 0.18 }
            : { type: "spring", stiffness: 500, damping: 30 }
        }
        className={
          // Fern's knob is 16px in a bordered 24px track: 3px in from each
          // edge, black once the track behind it is the accent.
          __FERN__
            ? `absolute top-0.75 left-0.75 size-4 rounded-full transition-colors ${value ? "bg-black" : "bg-(--bright-text)"}`
            : "absolute top-0.5 w-4.5 h-4.5 rounded-xl bg-white shadow-sm"
        }
      />
    </button>
  );
}

function Row({
  label,
  sub,
  children,
}: {
  label: string;
  sub?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={
        // In a Fern card the rows start and end at the card's own spacing, and
        // a control that wraps under its label lines up with it.
        __FERN__
          ? "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-(--border-4) py-3 first-of-type:pt-0 last:border-0 last:pb-0"
          : "flex flex-wrap items-center justify-between gap-2 py-3.5 border-b border-(--border-4) last:border-0"
      }
    >
      <div className="flex flex-col gap-0.5 min-w-0 grow basis-32">
        <span
          className={
            __FERN__ ? F_TILE_NAME : "text-sm font-medium text-(--bright-text)"
          }
        >
          {label}
        </span>
        {sub && (
          <span className={__FERN__ ? F_TILE_SUB : "text-xs text-(--text)"}>{sub}</span>
        )}
      </div>
      <div className={__FERN__ ? "max-w-full shrink-0" : "shrink-0 ml-4 max-w-[calc(100%-1rem)]"}>
        {children}
      </div>
    </div>
  );
}

function useSettingsState() {
  const [settings, setSettings] = useState<Settings>(() => readSettings());
  // The modal stays mounted once opened, and settings are also written outside
  // it: muting a channel in Chat, a cloud-save pull (no settings event), another
  // tab. Shown stale, a patch built from them (the muted list minus one) would
  // undo those writes. Re-read rather than taken from the event: an import
  // hands over a partial object.
  useEffect(() => {
    const refresh = () => setSettings(readSettings());
    const off = onSettingsChange(refresh);
    window.addEventListener(CLOUD_SAVE_RESTORED, refresh);
    return () => {
      off();
      window.removeEventListener(CLOUD_SAVE_RESTORED, refresh);
    };
  }, []);
  const update = useCallback((patch: Partial<Settings>) => {
    const next = patchSettings(patch);
    setSettings(next);
    applySettings(next);
  }, []);
  return [settings, update] as const;
}

function AppearanceSection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  // Redrawn when auto flips the mode, so the line under the choice stays true.
  const perf = usePerfMode();
  const updateCustomTheme = (patch: Partial<Settings["customTheme"]>) => {
    update({
      theme: "custom",
      customTheme: { ...settings.customTheme, ...patch },
    });
  };

  
  
  
  
  const accentRaf = useRef<number | null>(null);
  const accentCommit = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestAccent = useRef(settings.customTheme.accent);
  const previewAccent = (val: string) => {
    latestAccent.current = val;
    if (accentRaf.current == null) {
      accentRaf.current = requestAnimationFrame(() => {
        accentRaf.current = null;
        applyTheme("custom", {
          ...settings.customTheme,
          accent: latestAccent.current,
        });
      });
    }
    if (accentCommit.current) clearTimeout(accentCommit.current);
    accentCommit.current = setTimeout(() => {
      updateCustomTheme({ accent: latestAccent.current });
    }, 200);
  };
  useEffect(
    () => () => {
      if (accentRaf.current != null) cancelAnimationFrame(accentRaf.current);
      if (accentCommit.current) clearTimeout(accentCommit.current);
    },
    [],
  );

  const [bgUploading, setBgUploading] = useState(false);
  const [bgUploadError, setBgUploadError] = useState("");
  const bgFileRef = useRef<HTMLInputElement | null>(null);

  // Backgrounds are never sent to the server — they're read locally into a
  // data URL and stored in localStorage under a key of their own
  // (writeSettings moves it there, and cloud save skips it), so this stays
  // capped well under the ~5-10MB per-origin localStorage quota (a data URL
  // runs ~37% larger than the source file).
  const MAX_BG_UPLOAD_BYTES = 3 * 1024 * 1024;

  const uploadBackground = (file: File) => {
    setBgUploadError("");
    if (file.size > MAX_BG_UPLOAD_BYTES) {
      setBgUploadError("Image too large (max 3 MB).");
      return;
    }
    setBgUploading(true);
    const reader = new FileReader();
    reader.onload = () => {
      setBgUploading(false);
      try {
        update({
          background: {
            ...settings.background,
            type: "image",
            value: String(reader.result),
          },
        });
      } catch {
        setBgUploadError("Couldn't save image. Your browser storage is full, try a smaller one.");
      }
    };
    reader.onerror = () => {
      setBgUploading(false);
      setBgUploadError("Couldn't read that file.");
    };
    reader.readAsDataURL(file);
  };

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const varsRaf = useRef<number | null>(null);
  const varsCommit = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestVars = useRef(settings.customTheme.vars ?? {});
  useEffect(() => {
    latestVars.current = settings.customTheme.vars ?? {};
  }, [settings.customTheme.vars]);
  const previewVar = (prop: CustomThemeVarName, value: string) => {
    latestVars.current = { ...latestVars.current, [prop]: value };
    if (varsRaf.current == null) {
      varsRaf.current = requestAnimationFrame(() => {
        varsRaf.current = null;
        applyTheme("custom", { ...settings.customTheme, vars: latestVars.current });
      });
    }
    if (varsCommit.current) clearTimeout(varsCommit.current);
    varsCommit.current = setTimeout(() => {
      updateCustomTheme({ vars: latestVars.current });
    }, 200);
  };
  useEffect(
    () => () => {
      if (varsRaf.current != null) cancelAnimationFrame(varsRaf.current);
      if (varsCommit.current) clearTimeout(varsCommit.current);
    },
    [],
  );

  // Local mirror of settings.background for instant swatch/slider feedback —
  // the commit to localStorage (and to the New Tab page, which only learns
  // about changes via the cross-document "storage" event) is debounced so
  // dragging a slider doesn't spam writes.
  const [liveBg, setLiveBg] = useState(settings.background);
  useEffect(() => setLiveBg(settings.background), [settings.background]);
  const bgCommit = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Same instant-feedback pattern as previewBackground: paint the change on
  // the root element every frame, commit to localStorage once the user stops
  // dragging.
  const [liveGlass, setLiveGlass] = useState(settings.glass);
  useEffect(() => setLiveGlass(settings.glass), [settings.glass]);
  const glassCommit = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewGlass = (patch: Partial<Settings["glass"]>) => {
    const next = { ...liveGlass, ...patch };
    setLiveGlass(next);
    applyGlass(next);
    if (glassCommit.current) clearTimeout(glassCommit.current);
    glassCommit.current = setTimeout(() => update({ glass: next }), 200);
  };
  useEffect(
    () => () => {
      if (glassCommit.current) clearTimeout(glassCommit.current);
    },
    [],
  );

  const previewBackground = (patch: Partial<Settings["background"]>) => {
    const next = { ...liveBg, ...patch };
    setLiveBg(next);
    if (bgCommit.current) clearTimeout(bgCommit.current);
    bgCommit.current = setTimeout(() => update({ background: next }), 200);
  };
  useEffect(
    () => () => {
      if (bgCommit.current) clearTimeout(bgCommit.current);
    },
    [],
  );

  // An uploaded wallpaper is a multi-MB data URL. As the URL field's key and
  // value it was copied into the DOM for as long as Appearance was open.
  const bgUploaded = settings.background.value.startsWith("data:");
  const bgUrl = bgUploaded ? "" : settings.background.value;

  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      {__FERN__ && <FernAccents settings={settings} update={update} />}
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Theme</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {THEMES.map((t) => {
            const active = settings.theme === t.id;
            return (
              <button
                key={t.id}
                onClick={() => {
                  update({ theme: t.id });
                }}
                className={
                  __FERN__
                    ? `${active ? F_TILE_ON : F_TILE} gap-2`
                    : `group relative flex flex-col items-start gap-2 h-20 p-2.5 rounded-xl border text-left transition-colors ${
                        active
                          ? "border-(--border-2) bg-(--bg-3)"
                          : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3) hover:border-(--border-2)"
                      }`
                }
              >
                <span
                  className="w-7 h-7 rounded-lg border border-(--border-4)"
                  style={{
                    backgroundColor:
                      // Void's tile wears the pick where Void takes one.
                      t.id === "custom" || (__FERN__ && !__FERN_BRAND__ && t.id === "void")
                        ? settings.customTheme.accent
                        : t.swatch,
                  }}
                />
                <span
                  className={__FERN__ ? F_TILE_NAME : "text-xs font-medium text-(--bright-text)"}
                >
                  {t.label}
                </span>
                {active &&
                  (__FERN__ ? (
                    <TileCheck />
                  ) : (
                    <span className="absolute top-2 right-2 text-(--bright-text)">
                      <Check size={12} strokeWidth={2.5} />
                    </span>
                  ))}
              </button>
            );
          })}
        </div>
      </div>

      <PresetsCard settings={settings} update={update} />

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>
          Custom theme
        </h3>
        {__FERN__ && <p className={F_NOTE}>A palette of your own, built from one color.</p>}
        <div
          className={
            // The group is the card on Fern's page, where a second one inside
            // it would be a box in a box. The same goes for the three below.
            __FERN__ ? undefined : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
          }
        >
          {__FERN__ ? (
            // The stored mode, whichever theme is on: picking either turns the
            // custom theme on with it.
            <ElasticSlider
              options={THEME_MODES}
              value={settings.customTheme.mode}
              onChange={(mode) => updateCustomTheme({ mode })}
              label="Custom theme mode"
            />
          ) : (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-(--bg) border border-(--border-4) p-1 mb-3">
              {(["dark", "light"] satisfies CustomThemeMode[]).map((mode) => {
                const active =
                  settings.theme === "custom" && settings.customTheme.mode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateCustomTheme({ mode })}
                    className={`h-8 rounded-xl text-xs font-medium capitalize transition-colors ${
                      active
                        ? "bg-(--accent) text-black"
                        : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2)"
                    }`}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>
          )}

          <Row
            label="Accent color"
            sub="The rest of the palette is generated from this color."
          >
            {__FERN__ ? (
              <FernColor
                shown={settings.customTheme.accent}
                value={settings.customTheme.accent}
                onChange={previewAccent}
                label="Custom accent color"
              />
            ) : (
              <div className="flex items-center gap-2">
                <span
                  className="w-6 h-6 rounded-xl border border-(--border-3)"
                  style={{ backgroundColor: settings.customTheme.accent }}
                />
                <input
                  type="color"
                  value={settings.customTheme.accent}
                  onChange={(e) => previewAccent(e.target.value)}
                  className="w-8 h-8 rounded-xl bg-transparent cursor-pointer"
                  aria-label="Custom accent color"
                />
              </div>
            )}
          </Row>

          <div
            className={
              // The row above already ends in a rule.
              __FERN__ ? "pt-3" : "mt-3 pt-3 border-t border-(--border-4)"
            }
          >
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex items-center gap-1 text-xs font-medium text-(--text) hover:text-(--bright-text)"
            >
              <ChevronRight
                size={12}
                className={`transition-transform ${advancedOpen ? "rotate-90" : ""}`}
              />
              Advanced: edit every variable
            </button>
            {advancedOpen && (
              <div className="mt-3 flex flex-col gap-1">
                {CUSTOM_THEME_PROPS.map((prop) => {
                  const override = settings.customTheme.vars?.[prop];
                  return (
                    <Row key={prop} label={CUSTOM_VAR_LABELS[prop]}>
                      <div className="flex items-center gap-2">
                        {__FERN__ ? (
                          <FernColor
                            shown={`var(${prop})`}
                            value={
                              override && /^#[0-9a-fA-F]{6}$/.test(override) ? override : "#000000"
                            }
                            onChange={(hex) => previewVar(prop, hex)}
                            label={CUSTOM_VAR_LABELS[prop]}
                          />
                        ) : (
                          <>
                            <span
                              className="w-6 h-6 rounded-xl border border-(--border-3)"
                              style={{ backgroundColor: `var(${prop})` }}
                            />
                            <input
                              type="color"
                              value={
                                override && /^#[0-9a-fA-F]{6}$/.test(override)
                                  ? override
                                  : "#000000"
                              }
                              onChange={(e) => previewVar(prop, e.target.value)}
                              className="w-8 h-8 rounded-xl bg-transparent cursor-pointer"
                              aria-label={CUSTOM_VAR_LABELS[prop]}
                            />
                          </>
                        )}
                        {override && (
                          <button
                            type="button"
                            onClick={() => {
                              const nextVars = { ...settings.customTheme.vars };
                              delete nextVars[prop];
                              updateCustomTheme({ vars: nextVars });
                            }}
                            className={
                              __FERN__
                                ? "text-xs text-(--text-muted) underline hover:text-(--bright-text)"
                                : "text-[10px] text-(--text-muted) hover:text-(--bright-text) underline"
                            }
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </Row>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Glass</h3>
        <div
          className={
            __FERN__
              ? undefined
              : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col gap-1"
          }
        >
          <Row
            label="Glass mode"
            sub="Makes the current theme translucent so your wallpaper shows through the whole browser."
          >
            <Toggle
              label="Glass mode"
              value={liveGlass.enabled}
              onChange={(v) => previewGlass({ enabled: v })}
            />
          </Row>

          {liveGlass.enabled && (
            <>
              <Row label="Blur" sub={`${liveGlass.blur}px`}>
                <input
                  type="range"
                  min={GLASS_LIMITS.blur.min}
                  max={GLASS_LIMITS.blur.max}
                  value={liveGlass.blur}
                  onChange={(e) => previewGlass({ blur: Number(e.target.value) })}
                  className="w-32 max-w-full accent-(--accent)"
                />
              </Row>
              <Row label="Tint" sub={`${liveGlass.opacity}%`}>
                <input
                  type="range"
                  min={GLASS_LIMITS.opacity.min}
                  max={GLASS_LIMITS.opacity.max}
                  value={liveGlass.opacity}
                  onChange={(e) => previewGlass({ opacity: Number(e.target.value) })}
                  className="w-32 max-w-full accent-(--accent)"
                />
              </Row>
              {settings.background.type === "none" && (
                <p className="px-1 pt-1 text-[11px] text-(--text-muted)">
                  Set a background below to see it — glass over nothing just
                  looks like the plain theme.
                </p>
              )}
            </>
          )}
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Effects</h3>
        <div
          className={
            __FERN__
              ? undefined
              : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col gap-1"
          }
        >
          <Row
            label="Performance mode"
            sub={`Turns off blurs, glass, snow and most motion, and checks for updates less often. Auto switches it on for slower devices. Right now: ${
              perf ? `on${perfReason() ? ` (${perfReason()})` : ""}` : "off"
            }.`}
          >
            <SnowChoice
              label="Performance mode"
              options={PERF_CHOICES}
              value={settings.perfMode}
              onChange={(v) => update({ perfMode: v as PerfSetting })}
            />
          </Row>
          <Row
            label="Falling snow"
            sub="Snow drifts down over the whole browser. Off when your system asks for reduced motion."
          >
            <Toggle
              label="Falling snow"
              value={settings.snow}
              onChange={(v) => update({ snow: v })}
            />
          </Row>
          {settings.snow &&
            SNOW_CHOICES.map((c) => (
              <Row key={c.key} label={c.label}>
                <SnowChoice
                  label={`Snow ${c.label.toLowerCase()}`}
                  options={c.options}
                  value={settings.snowStyle[c.key]}
                  onChange={(v) => update({ snowStyle: { ...settings.snowStyle, [c.key]: v } })}
                />
              </Row>
            ))}
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>New tab</h3>
        <div
          className={
            __FERN__
              ? undefined
              : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col gap-1"
          }
        >
          <Row label="Show shortcuts">
            <Toggle
              label="Show shortcuts"
              value={settings.showShortcuts}
              onChange={(v) => update({ showShortcuts: v })}
            />
          </Row>
          {/* Fern's new tab has shortcuts but no widgets. */}
          {!__FERN_BRAND__ &&
            WIDGETS.map((w) => (
              <Row key={w.id} label={`Show ${w.label.toLowerCase()}`}>
                <Toggle
                  label={`Show ${w.label.toLowerCase()}`}
                  value={settings.homeWidgets.includes(w.id)}
                  onChange={(v) => update({ homeWidgets: toggleWidget(settings.homeWidgets, w.id, v) })}
                />
              </Row>
            ))}

          <Row
            label="Background"
            sub="Shown behind the New Tab page — and behind the whole browser when glass mode is on."
          >
            {__FERN__ ? (
              <div className="w-60 max-w-full">
                <ElasticSlider
                  options={BACKGROUND_TYPES}
                  value={settings.background.type}
                  onChange={(type) => update({ background: { ...settings.background, type } })}
                  label="New tab background"
                />
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-1 max-w-full rounded-xl bg-(--bg) border border-(--border-4) p-1">
                {(["none", "color", "image"] satisfies BackgroundType[]).map((type) => {
                  const active = settings.background.type === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => update({ background: { ...settings.background, type } })}
                      className={`h-8 px-3 rounded-xl text-xs font-medium capitalize transition-colors ${
                        active
                          ? "bg-(--accent) text-black"
                          : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2)"
                      }`}
                    >
                      {type}
                    </button>
                  );
                })}
              </div>
            )}
          </Row>

          {settings.background.type === "color" && (
            <Row label="Color">
              {__FERN__ ? (
                <FernColor
                  shown={liveBg.value || "#000000"}
                  value={/^#[0-9a-fA-F]{6}$/.test(liveBg.value) ? liveBg.value : "#000000"}
                  onChange={(value) => previewBackground({ value })}
                  label="Background color"
                />
              ) : (
                <div className="flex items-center gap-2">
                  <span
                    className="w-6 h-6 rounded-xl border border-(--border-3)"
                    style={{ backgroundColor: liveBg.value || "#000000" }}
                  />
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(liveBg.value) ? liveBg.value : "#000000"}
                    onChange={(e) => previewBackground({ value: e.target.value })}
                    className="w-8 h-8 rounded-xl bg-transparent cursor-pointer"
                    aria-label="Background color"
                  />
                </div>
              )}
            </Row>
          )}

          {settings.background.type === "image" && (
            <>
              <Row label="Upload image" sub="Stored locally in your browser, up to 3 MB.">
                <input
                  ref={bgFileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadBackground(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => bgFileRef.current?.click()}
                  disabled={bgUploading}
                  className={
                    __FERN__
                      ? `${F_BTN} flex items-center gap-1.5`
                      : "flex items-center gap-1.5 h-8 px-3 rounded-xl bg-(--bg) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:border-(--border-2) disabled:opacity-50"
                  }
                >
                  <Upload size={__FERN__ ? 14 : 13} />
                  {bgUploading ? "Uploading…" : "Choose file"}
                </button>
              </Row>
              {bgUploadError && (
                <p className="text-[11px] text-rose-400 -mt-2">{bgUploadError}</p>
              )}
              <Row label="Image URL" sub="…or paste a direct link instead.">
                {bgUploaded && (
                  <button
                    type="button"
                    onClick={() => update({ background: { ...settings.background, value: "" } })}
                    className={
                      __FERN__
                        ? "mr-3 text-xs text-(--text-muted) underline hover:text-(--bright-text)"
                        : "mr-2 text-[10px] text-(--text-muted) hover:text-(--bright-text) underline"
                    }
                  >
                    Remove
                  </button>
                )}
                <input
                  key={bgUploaded ? "data:" : bgUrl}
                  type="text"
                  defaultValue={bgUrl}
                  onBlur={(e) => {
                    const value = e.target.value.trim();
                    // Left empty over an upload is "untouched", not "take the
                    // image away": that is what Remove is for.
                    if (value !== bgUrl) update({ background: { ...settings.background, value } });
                  }}
                  placeholder={bgUploaded ? "Uploaded image" : "https://…"}
                  className={
                    __FERN__
                      ? `${F_FIELD} w-56 max-w-full`
                      : "w-48 max-w-full h-8 rounded-xl bg-(--bg) border border-(--border-4) px-2 text-xs text-(--bright-text) outline-none focus:border-(--border-2)"
                  }
                />
              </Row>
            </>
          )}

          {settings.background.type !== "none" && (
            <>
              <Row label="Blur" sub={`${liveBg.blur}px`}>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={liveBg.blur}
                  onChange={(e) => previewBackground({ blur: Number(e.target.value) })}
                  className="w-32 max-w-full accent-(--accent)"
                />
              </Row>
              <Row label="Opacity" sub={`${liveBg.opacity}%`}>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={liveBg.opacity}
                  onChange={(e) => previewBackground({ opacity: Number(e.target.value) })}
                  className="w-32 max-w-full accent-(--accent)"
                />
              </Row>
            </>
          )}
        </div>
      </div>

      <SidebarCard settings={settings} update={update} />

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Font</h3>
        <div
          className={
            __FERN__ ? undefined : "px-4 pb-4 rounded-xl bg-(--bg-1) border border-(--border-4)"
          }
        >
          <GoogleFontRow
            value={settings.googleFont}
            update={update}
          />
        </div>
      </div>
    </div>
  );
}

// The sidebar's entries, each with a button to move it up and one to move it
// down. The list is the one this build's shell draws: Cherri's two groups, or
// Fern's links.
function SidebarCard({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  // The shells hide a gated entry from anyone /api/mod/access does not let in,
  // so the list does too: it offers what is in this person's sidebar.
  const [access, setAccess] = useState({ staff: false, activity: false });
  useEffect(() => {
    let stale = false;
    const load = () => {
      getModAccess()
        .then((a) => {
          if (!stale) setAccess({ staff: !!a?.panel, activity: !!a?.activity });
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
  }, []);

  // ponytail: Extensions and Settings on Cherri's rail are drawn by hand after
  // the registry's entries (App.tsx), so they stay last and are not listed.
  // Make them `nav: "bottom"` entries in internalPages.ts if they should move.
  const groups = sidebarGroups(__FERN_SHELL__, settings.sidebarOrder).map((group) =>
    group.filter((p) => !p.gate || access[p.gate]),
  );
  // The whole list as shown is what gets saved, so an entry never moved is
  // pinned where it was seen. Ids saved earlier that are not in this list (the
  // other site's entries, one hidden from this person) are kept after it, or
  // a move here would undo the order made there.
  const move = (g: number, i: number, by: -1 | 1) => {
    const ids = groups.map((group) => group.map((p) => p.id));
    [ids[g][i], ids[g][i + by]] = [ids[g][i + by], ids[g][i]];
    const shown = ids.flat();
    update({ sidebarOrder: [...shown, ...settings.sidebarOrder.filter((id) => !shown.includes(id))] });
  };
  const iconBtn = `${__FERN__ ? F_ICON : BTN_ICON} shrink-0 disabled:opacity-50 disabled:pointer-events-none`;
  return (
    <div className={__FERN__ ? F_CARD : undefined}>
      <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>Sidebar</h3>
      <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
        {__FERN_SHELL__
          ? "Move a link up or down to change where it sits in the sidebar."
          : "Move an entry up or down to change where it sits in the sidebar. The two groups are ordered separately."}
      </p>
      <div className="flex flex-col gap-3">
        {groups.map((group, g) => (
          <ul
            key={g}
            className={
              __FERN__ ? "flex flex-col" : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col"
            }
          >
            {group.map((p, i) => {
              const Icon = p.navIcon ?? p.icon;
              const label = (__FERN_SHELL__ ? p.fern?.label : undefined) ?? p.navLabel ?? p.label;
              return (
                <li
                  key={p.id}
                  className="flex items-center gap-2 border-b border-(--border-4) py-2 first:pt-0 last:border-0 last:pb-0"
                >
                  {Icon && (
                    <Icon size={__FERN__ ? 16 : 14} aria-hidden="true" className="shrink-0 text-(--text-muted)" />
                  )}
                  <span className={`min-w-0 flex-1 truncate ${__FERN__ ? "text-[13px]" : "text-xs"} text-(--text)`}>
                    {label}
                  </span>
                  <button
                    type="button"
                    onClick={() => move(g, i, -1)}
                    disabled={i === 0}
                    aria-label={`Move ${label} up`}
                    title="Move up"
                    className={iconBtn}
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(g, i, 1)}
                    disabled={i === group.length - 1}
                    aria-label={`Move ${label} down`}
                    title="Move down"
                    className={iconBtn}
                  >
                    <ChevronDown size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        ))}
        <button
          type="button"
          onClick={() => update({ sidebarOrder: [] })}
          disabled={settings.sidebarOrder.length === 0}
          className={`${btnDense(__FERN__ ? F_BTN : BTN_SECONDARY)} self-start`}
        >
          Reset order
        </button>
      </div>
    </div>
  );
}

// What a preset's dot shows: the accent it was saved with where that is what
// colours the theme, else the theme's own swatch.
function presetSwatch(p: AppearancePreset): string {
  const { theme, customTheme } = p.look;
  if (theme === "custom" || theme === ACCENT_THEME) return customTheme.accent;
  return THEMES.find((t) => t.id === theme)?.swatch ?? customTheme.accent;
}

function PresetsCard({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [error, setError] = useState("");
  // Which share button last put a code on the clipboard, for its tick.
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const presets = normalizePresets(settings.appearancePresets);
  const current = JSON.stringify(normalizeLook(lookFromSettings(settings)));
  // Read at the moment of the action, not from this render: a dialog stays
  // open across other writes (another tab, a cloud-save pull).
  const latest = () => normalizePresets(readSettings().appearancePresets);

  const save = async () => {
    setError("");
    const name = await promptDialog({
      title: "Save this look",
      message: "Your theme, colors, glass, wallpaper, font and snow, under one name.",
      placeholder: "Preset name",
      confirmText: "Save",
      required: true,
    });
    if (name == null) return;
    const look = normalizeLook(lookFromSettings(readSettings()));
    if (!look) return setError("This look has a color that can't be saved. Reset it in the custom theme and try again.");
    const result = addPreset(latest(), name, look);
    if (!result.ok) return setError(result.error);
    update({ appearancePresets: result.presets });
  };

  const share = async (key: string, look: Look | null, name?: string) => {
    setError("");
    if (!look) return setError("This look has a color that can't be shared. Reset it in the custom theme and try again.");
    const code = encodeShareCode(look, name);
    if (await copyText(code)) {
      setCopied(key);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(null), 2000);
      return;
    }
    // A cloaked about:blank or a frame without clipboard access: the code is
    // in the field, selected, for a manual copy.
    await promptDialog({
      title: "Theme code",
      message: "Copy this code and send it to whoever should get the look.",
      defaultValue: code,
      confirmText: "Done",
    });
  };

  const importCode = async () => {
    setError("");
    const code = await promptDialog({
      title: "Import a theme",
      message: "Paste a theme code someone shared with you.",
      placeholder: "cht1.…",
      confirmText: "Preview",
      required: true,
    });
    if (code == null) return;
    const decoded = decodeShareCode(code);
    if (!decoded.ok) return setError(decoded.error);
    const { look } = decoded;
    // The preview is the page itself behind the dialog, wearing the look.
    // Nothing is written until a choice is made.
    applyTheme(look.theme, look.customTheme);
    applyGlass(look.glass);
    applyGoogleFont(look.googleFont);
    const pick = await choiceDialog({
      title: decoded.name ? `Import "${decoded.name}"` : "Import theme",
      message: "This is the preview. Keep it?",
      options: [
        { value: "apply", label: "Apply", sub: "Wear it now." },
        { value: "save", label: "Save as preset", sub: "Keep your current look and add this one to your presets." },
        { value: "both", label: "Apply and save" },
      ],
      confirmText: "Continue",
      note: false,
    });
    const stored = readSettings();
    // Back to what is stored. "Apply" then writes over it at once.
    applySettings(stored);
    if (!pick) return;
    const patch: Partial<Settings> = pick.value === "save" ? {} : lookPatch(look);
    if (pick.value !== "apply") {
      const result = addPreset(latest(), decoded.name || "Imported theme", look);
      if (!result.ok) {
        setError(result.error);
        if (pick.value === "save") return;
      } else {
        patch.appearancePresets = result.presets;
      }
    }
    update(patch);
  };

  const remove = async (p: AppearancePreset) => {
    const ok = await confirmDialog({
      title: "Delete preset",
      message: `Delete "${p.name}"? The look you have on now stays as it is.`,
      confirmText: "Delete",
      danger: true,
    });
    if (ok) update({ appearancePresets: removePreset(latest(), p.id) });
  };

  const iconBtn = __FERN__ ? F_ICON : BTN_ICON;
  return (
    <div className={__FERN__ ? F_CARD : undefined}>
      <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>Presets</h3>
      {__FERN__ && <p className={F_NOTE}>Save the look you have on and switch back to it in one click.</p>}
      <div
        className={
          __FERN__ ? "flex flex-col gap-3" : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col gap-3"
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void save()} className={btnDense(BTN_PRIMARY)}>
            Save current look
          </button>
          <button
            type="button"
            onClick={() => void share("current", normalizeLook(lookFromSettings(readSettings())))}
            className={`${btnDense(__FERN__ ? F_BTN : BTN_SECONDARY)} flex items-center gap-1.5`}
          >
            {copied === "current" ? <Check size={14} /> : <Share2 size={14} />}
            {copied === "current" ? "Code copied" : "Copy share code"}
          </button>
          <button
            type="button"
            onClick={() => void importCode()}
            className={btnDense(__FERN__ ? F_BTN : BTN_SECONDARY)}
          >
            Import code
          </button>
        </div>
        {error && (
          <div role="alert" className={ERROR_BANNER}>
            {error}
          </div>
        )}
        {presets.length === 0 ? (
          <p className={__FERN__ ? F_WELL : "text-xs text-(--text-muted)"}>
            No presets yet. Uploaded wallpapers stay on this device and are not saved in a preset.
          </p>
        ) : (
          <ul className="flex flex-col">
            {presets.map((p) => {
              const on = JSON.stringify(p.look) === current;
              return (
                <li key={p.id} className="border-b border-(--border-4) py-2 first:pt-0 last:border-0 last:pb-0">
                  <InlineEditRow
                    fields={[
                      {
                        key: "name",
                        label: "Preset name",
                        initial: p.name,
                        maxLength: PRESET_NAME_MAX,
                        required: "Give the preset a name.",
                      },
                    ]}
                    onSave={async ({ name }) => {
                      const result = renamePreset(latest(), p.id, name);
                      if (!result.ok) return result.error;
                      update({ appearancePresets: result.presets });
                    }}
                    closed={(open) => (
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="size-5 shrink-0 rounded-full border border-(--border-4)"
                          // The preset's own colour is data, not a class.
                          style={{ backgroundColor: presetSwatch(p) }}
                        />
                        <span
                          className={`min-w-0 flex-1 truncate ${__FERN__ ? "text-[13px]" : "text-xs"} ${
                            on ? "font-semibold text-(--bright-text)" : "text-(--text)"
                          }`}
                        >
                          {p.name}
                        </span>
                        {on ? (
                          <span className="flex shrink-0 items-center gap-1 px-2 text-xs text-(--text-muted)">
                            <Check size={14} aria-hidden="true" />
                            On
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => update(lookPatch(p.look))}
                            className={`${btnDense(__FERN__ ? F_BTN : BTN_SECONDARY)} shrink-0`}
                          >
                            Apply
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void share(p.id, p.look, p.name)}
                          aria-label={copied === p.id ? "Code copied" : `Copy share code for ${p.name}`}
                          title={copied === p.id ? "Code copied" : "Copy share code"}
                          className={`${iconBtn} shrink-0`}
                        >
                          {copied === p.id ? <Check size={16} /> : <Share2 size={16} />}
                        </button>
                        <button
                          type="button"
                          onClick={open}
                          aria-label={`Rename ${p.name}`}
                          title="Rename"
                          className={`${iconBtn} shrink-0`}
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void remove(p)}
                          aria-label={`Delete ${p.name}`}
                          title="Delete"
                          className={`${iconBtn} shrink-0`}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    )}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function GoogleFontRow({
  value,
  update,
}: {
  value: string;
  update: (patch: Partial<Settings>) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const clean = draft.trim();
    if (clean !== value) update({ googleFont: clean });
  };
  const suggestions = [
    // Bundled families come first; the rest come from Google Fonts.
    ...BUNDLED_FONTS,
    "Roboto",
    "Poppins",
    "JetBrains Mono",
    "Space Grotesk",
    "DM Sans",
    "Fira Code",
    "IBM Plex Sans",
  ];
  return (
    <div>
      {/* The card on Fern's page is already headed "Font". */}
      <Row
        label={__FERN__ ? "Family" : "Font"}
        sub="A bundled family, or any name from fonts.google.com"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          placeholder="Default"
          className={
            __FERN__
              ? `${F_FIELD} w-56 max-w-full`
              : "w-44 max-w-full h-8 bg-(--bg-2) border border-(--border-4) rounded-xl px-3 text-xs text-(--bright-text) outline-none focus:border-(--border-2) focus:bg-(--bg-3) transition-colors"
          }
        />
      </Row>
      <div className="flex flex-wrap gap-2 pt-4">
        {suggestions.map((s) => {
          const active = value.toLowerCase() === s.toLowerCase();
          return (
            <button
              key={s}
              type="button"
              onClick={() => update({ googleFont: s })}
              className={
                __FERN__
                  ? active
                    ? FERN_CHIP_ON
                    : F_CHIP
                  : `px-3 h-7 rounded-xl text-[11px] border transition-colors ${
                      active
                        ? "border-(--accent) text-(--bright-text) bg-(--bg-3)"
                        : "border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
                    }`
              }
            >
              {s}
            </button>
          );
        })}
        {value ? (
          <button
            type="button"
            onClick={() => update({ googleFont: "" })}
            className={
              // Not a font, so not a chip on Fern: a link, as the other resets are.
              __FERN__
                ? "flex h-8 items-center px-2 text-[13px] text-(--text-muted) underline transition-colors hover:text-(--bright-text)"
                : "px-3 h-7 rounded-xl text-[11px] border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2)"
            }
          >
            Reset
          </button>
        ) : null}
      </div>
    </div>
  );
}


function SearchSection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const isCustom = settings.searchEngine === "custom";
  const customValid =
    !isCustom || settings.customSearchTemplate.trim().includes("%s");
  const preview = resolveSearchTemplate(
    settings.searchEngine,
    settings.customSearchTemplate,
  ).replace("%s", "hello%20world");

  return (
    <div className={__FERN__ ? F_GROUPS : "space-y-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>
          Search engine
        </h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          Used for anything typed in the address bar that isn&apos;t a URL.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {SEARCH_ENGINES.map((engine) => (
            <button
              key={engine.id}
              type="button"
              onClick={() => update({ searchEngine: engine.id })}
              className={
                __FERN__
                  ? settings.searchEngine === engine.id
                    ? F_TILE_ON
                    : F_TILE
                  : `flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                      settings.searchEngine === engine.id
                        ? "border-(--accent) bg-(--bg-3)"
                        : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                    }`
              }
            >
              <span className={__FERN__ ? F_TILE_NAME : "text-sm text-(--bright-text)"}>
                {engine.label}
              </span>
              <span className={__FERN__ ? F_TILE_SUB : "text-[10px] text-(--text-muted)"}>
                {engine.hint}
              </span>
              {__FERN__ && settings.searchEngine === engine.id && <TileCheck />}
            </button>
          ))}
        </div>
      </div>

      {isCustom && (
        <div className={__FERN__ ? F_CARD : undefined}>
          <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>
            Custom URL
          </h3>
          <Row
            label="Search URL"
            sub="Use %s where the query goes, e.g. https://example.com/?q=%s"
          >
            <input
              value={settings.customSearchTemplate}
              onChange={(e) =>
                update({ customSearchTemplate: e.target.value })
              }
              placeholder="https://example.com/search?q=%s"
              spellCheck={false}
              className={
                __FERN__
                  ? `${F_FIELD} w-72 max-w-full ${customValid ? "" : "border-rose-500/70!"}`
                  : `w-64 max-w-full rounded-xl border bg-(--bg-2) px-3 py-1.5 text-sm text-(--bright-text) outline-none focus:border-(--accent) ${
                      customValid ? "border-(--border-4)" : "border-rose-500/70"
                    }`
              }
            />
          </Row>
          {!customValid && (
            <p className="mt-2 text-[11px] text-rose-400">
              Needs a %s placeholder — falling back to{" "}
              {searchEngineById(DEFAULT_SEARCH_ENGINE_ID)?.label} until it has
              one.
            </p>
          )}
        </div>
      )}

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Preview</h3>
        <p
          className={
            __FERN__
              ? `${F_WELL} break-all font-mono text-xs`
              : "rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-[11px] break-all text-(--text-muted)"
          }
        >
          {preview}
        </p>
      </div>
    </div>
  );
}

function ChatSection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const muted = settings.mutedChannels;
  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>
          Muted channels
        </h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          A muted channel hides its unread dot. Mentions still notify you. To
          mute one, right-click it (or tap ⋯ on a phone) in the Chat channel
          list and choose Mute channel.
        </p>
        {muted.length === 0 ? (
          <p
            className={
              __FERN__
                ? F_WELL
                : "rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs text-(--text-muted)"
            }
          >
            No muted channels.
          </p>
        ) : (
          muted.map((name) => (
            <Row key={name} label={`#${name}`}>
              <button
                type="button"
                onClick={() =>
                  update({ mutedChannels: muted.filter((n) => n !== name) })
                }
                className={__FERN__ ? F_BTN : btnDense(BTN_SECONDARY)}
              >
                Unmute
              </button>
            </Row>
          ))
        )}
      </div>
    </div>
  );
}

function MusicSection() {
  // Not part of Settings: the Music page and the shell's player read this key
  // directly. Read on mount, which is every time the section is shown.
  const [source, setSource] = useState(() => getPreferredStreamSource() ?? "tidal");
  const [settings, update] = useSettingsState();
  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <div
          className={
            __FERN__ ? undefined : "rounded-xl border border-(--border-4) bg-(--bg-2) p-3 flex flex-col gap-1"
          }
        >
          <Row label="Radio" sub="When the queue runs out, keep playing songs like the last few.">
            <Toggle label="Radio" value={settings.musicRadio} onChange={(v) => update({ musicRadio: v })} />
          </Row>
          {__FERN__ && (
            <Row label="Accurate visualizer" sub="The bars behind the player follow the music. Uses a little more battery.">
              <Toggle
                label="Accurate visualizer"
                value={settings.accurateSpectrum}
                onChange={(v) => update({ accurateSpectrum: v })}
              />
            </Row>
          )}
        </div>
      </div>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>
          Search source
        </h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          Where Music looks when you search. The same choice as the switcher
          beside the search box in Music.
        </p>
        {/* One-line picks, so chips on Fern: four names this long do not fit
            the stops of a slider on a phone. */}
        <div className={__FERN__ ? "flex flex-wrap gap-2" : "grid grid-cols-2 gap-2"}>
          {MUSIC_SOURCES.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={source === opt.id}
              onClick={() => {
                setPreferredStreamSource(opt.id);
                setSource(opt.id);
              }}
              className={
                __FERN__
                  ? source === opt.id
                    ? FERN_CHIP_ON
                    : F_CHIP
                  : `flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                      source === opt.id
                        ? "border-(--accent) bg-(--bg-3)"
                        : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                    }`
              }
            >
              <span className={__FERN__ ? undefined : "text-sm text-(--bright-text)"}>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ProxySection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  // Blank means the baked default, which stays out of the field so it can't be
  // read off the screen or copied.
  const [wisp, setWisp] = useState(
    settings.wisp === DEFAULTS.wisp ? "" : settings.wisp,
  );
  const [ua, setUa] = useState(settings.userAgent);

  const setUserAgent = (next: string) => {
    setUa(next);
    update({ userAgent: next });
  };

  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Games</h3>
        <Row label="Display legacy games" sub="Bring back the old catalogs (GMShelf, CKV, Seraph, Truffled, UGS and GN Math) as sources on the Games page. They are no longer looked after, so some games may not work.">
          <Toggle
            label="Display legacy games"
            value={settings.legacyGames}
            onChange={(v) => update({ legacyGames: v })}
          />
        </Row>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Wisp server</h3>
        <input
          type="text"
          value={wisp}
          placeholder="Default"
          onChange={(e) => setWisp(e.target.value)}
          onBlur={() => update({ wisp: wisp.trim() || DEFAULTS.wisp })}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          className={
            __FERN__
              ? `${F_FIELD} w-full font-mono`
              : "w-full h-9 bg-(--bg-2) border border-(--border-4) rounded-xl px-3 text-sm text-(--bright-text) placeholder:text-(--text-muted) font-mono outline-none focus:border-(--border-2) focus:bg-(--bg-3) transition-colors"
          }
        />
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>Transport</h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          Epoxy sends a slim, browser-like TLS handshake. It's the recommended
          option. The OpenSSL choice is a fallback that uses a vanilla OpenSSL
          handshake: it works almost everywhere, but its TLS fingerprint looks
          more like a bot. Neither perfectly mimics Chrome.
        </p>
        {__FERN__ ? (
          // The sentence above already says what each one is.
          <ElasticSlider
            options={TRANSPORTS}
            value={settings.transport}
            onChange={(transport) => update({ transport })}
            label="Transport"
          />
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: "epoxy" as const,
                  label: "Epoxy",
                  sub: "slim TLS · recommended",
                },
                {
                  id: "libcurl" as const,
                  label: "OpenSSL",
                  sub: "OpenSSL TLS · fallback",
                },
              ]
            ).map((opt) => {
              const active = settings.transport === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => update({ transport: opt.id })}
                  className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? "border-(--accent) bg-(--bg-3)"
                      : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                  }`}
                >
                  <span className="text-sm text-(--bright-text)">
                    {opt.label}
                  </span>
                  <span className="text-[10px] text-(--text-muted)">
                    {opt.sub}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {!__PORTABLE__ && (
        <div className={__FERN__ ? F_CARD : undefined}>
          <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>Engine</h3>
          <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
            The second engine, STomp, is for a site that only works on one of
            the two. It downloads about 15 MB the first time a tab uses it,
            ignores the transport above, and does not run extensions. New tabs
            use it; tabs that are already open keep the one they started on.
          </p>
          {__FERN__ ? (
            <ElasticSlider
              options={ENGINES}
              value={settings.engine}
              onChange={(engine) => update({ engine })}
              label="Engine"
            />
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {ENGINES.map((opt) => {
                const active = settings.engine === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => update({ engine: opt.id })}
                    className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                      active
                        ? "border-(--accent) bg-(--bg-3)"
                        : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                    }`}
                  >
                    <span className="text-sm text-(--bright-text)">{opt.label}</span>
                    <span className="text-[10px] text-(--text-muted)">
                      {opt.id === "stomp" ? "second engine" : "recommended"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>
          Browser identity
        </h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          Mirror keeps your real, consistent fingerprint. Disguise presents a
          synthetic one (matched across JS and request headers).
        </p>
        {__FERN__ ? (
          <ElasticSlider
            options={IDENTITIES}
            value={settings.identityMode}
            onChange={(identityMode) => update({ identityMode })}
            label="Browser identity"
          />
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: "mirror" as const,
                  label: "Mirror",
                  sub: "real · coherent",
                },
                {
                  id: "disguise" as const,
                  label: "Disguise",
                  sub: "synthetic · coherent",
                },
              ]
            ).map((opt) => {
              const active = settings.identityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => update({ identityMode: opt.id })}
                  className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? "border-(--accent) bg-(--bg-3)"
                      : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                  }`}
                >
                  <span className="text-sm text-(--bright-text)">
                    {opt.label}
                  </span>
                  <span className="text-[10px] text-(--text-muted)">
                    {opt.sub}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-1"}>User agent</h3>
        <p className={__FERN__ ? F_NOTE : "text-[11px] text-(--text-muted) mb-3"}>
          Sent with every proxied request and reported to pages through
          <span className="font-mono"> navigator.userAgent</span>. Presets bring
          matching client hints along; a hand-written one is sent as-is. Sites
          often serve a lighter page to TVs and consoles.
        </p>

        <div className="flex flex-col gap-3">
          <button
            onClick={() => setUserAgent("")}
            className={
              __FERN__
                ? settings.userAgent === ""
                  ? F_TILE_ON
                  : F_TILE
                : `flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                    settings.userAgent === ""
                      ? "border-(--accent) bg-(--bg-3)"
                      : "border-(--border-4) bg-(--bg-2) hover:bg-(--bg-3)"
                  }`
            }
          >
            <span className={__FERN__ ? F_TILE_NAME : "text-sm text-(--bright-text)"}>Default</span>
            <span className={__FERN__ ? F_TILE_SUB : "text-[10px] text-(--text-muted)"}>
              follow the browser identity setting above
            </span>
            {__FERN__ && settings.userAgent === "" && <TileCheck />}
          </button>

          {UA_PRESET_GROUPS.map((group) => (
            <div key={group}>
              <div
                className={
                  __FERN__
                    ? "mb-2 text-xs font-medium text-(--text-muted)"
                    : "text-[10px] uppercase tracking-wide text-(--text-muted) mb-1.5"
                }
              >
                {group}
              </div>
              <div className={__FERN__ ? "flex flex-wrap gap-2" : "flex flex-wrap gap-1.5"}>
                {UA_PRESETS.filter((p) => p.group === group).map((p) => {
                  const active = settings.userAgent === p.ua;
                  return (
                    <button
                      key={p.id}
                      title={p.ua}
                      onClick={() => setUserAgent(p.ua)}
                      className={
                        __FERN__
                          ? active
                            ? FERN_CHIP_ON
                            : F_CHIP
                          : `h-8 px-3 rounded-lg border text-xs font-medium transition-colors ${
                              active
                                ? "border-(--accent) bg-(--bg-3) text-(--bright-text)"
                                : "border-(--border-4) bg-(--bg-2) text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3)"
                            }`
                      }
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <textarea
          value={ua}
          onChange={(e) => setUa(e.target.value)}
          onBlur={() => update({ userAgent: ua.trim() })}
          rows={3}
          spellCheck={false}
          placeholder="Custom user agent — leave empty to use the default"
          className={
            __FERN__
              ? "mt-4 w-full resize-y rounded-[18px] border border-transparent bg-(--bg-3) px-4 py-3 font-mono text-xs leading-relaxed text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)"
              : "mt-3 w-full bg-(--bg-2) border border-(--border-4) rounded-xl px-3 py-2 text-[11px] leading-relaxed text-(--bright-text) font-mono resize-y outline-none focus:border-(--border-2) focus:bg-(--bg-3) transition-colors"
          }
        />
      </div>
    </div>
  );
}

function CloakingSection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [panicUrl, setPanicUrl] = useState(settings.panicUrl);
  const [recordingKey, setRecordingKey] = useState(false);

  useEffect(() => {
    if (!recordingKey) return;
    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      const k = e.key;
      if (k === "Escape" || (k && k.length === 1) || k.startsWith("F")) {
        update({ panicKey: k });
        setRecordingKey(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [recordingKey, update]);

  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Tab disguise</h3>
        <div className={__FERN__ ? "flex flex-wrap gap-2" : "grid grid-cols-2 gap-2"}>
          {CLOAKS.map((c) => {
            const active = settings.cloak === c.id;
            return (
              <button
                key={c.id}
                onClick={() => {
                  applyCloak(c.id);
                  update({ cloak: c.id });
                }}
                className={
                  __FERN__
                    ? active
                      ? FERN_CHIP_ON
                      : F_CHIP
                    : `flex items-center gap-2.5 h-10 px-3 rounded-xl border text-sm font-medium transition-colors ${
                        active
                          ? "border-(--border-2) bg-(--bg-3) text-(--bright-text)"
                          : "border-(--border-4) bg-(--bg-2) text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3)"
                      }`
                }
              >
                {c.id === "none" ? (
                  <span className="w-4 h-4 rounded-md bg-(--bg-4) border border-(--border-4) shrink-0" />
                ) : (
                  <img
                    src={cloakFavicon(c.domain)}
                    alt=""
                    className="w-4 h-4 shrink-0 rounded-md"
                  />
                )}
                <span className="truncate">{c.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>Auto cover frame</h3>
        <p className={__FERN__ ? F_NOTE : "text-xs text-(--text-muted) mb-3"}>
          On first click or keypress, opens the site in a disguised about:blank tab and
          sends this tab to your panic URL.
        </p>
        {/* On Fern every on/off setting is the same switch. */}
        {__FERN__ ? (
          <Row label="Enable auto cover frame">
            <Toggle
              label="Enable auto cover frame"
              value={settings.autoCoverFrame}
              onChange={(v) => update({ autoCoverFrame: v })}
            />
          </Row>
        ) : (
          <label className="flex items-center gap-2 text-sm text-(--text)">
            <input
              type="checkbox"
              checked={settings.autoCoverFrame}
              onChange={(e) => update({ autoCoverFrame: e.target.checked })}
              className="accent-(--accent)"
            />
            Enable auto cover frame
          </label>
        )}
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Confirm before leave</h3>
        {__FERN__ ? (
          <Row label="Show browser warning when closing the tab">
            <Toggle
              label="Show browser warning when closing the tab"
              value={settings.confirmBeforeLeave}
              onChange={(v) => update({ confirmBeforeLeave: v })}
            />
          </Row>
        ) : (
          <label className="flex items-center gap-2 text-sm text-(--text)">
            <input
              type="checkbox"
              checked={settings.confirmBeforeLeave}
              onChange={(e) => update({ confirmBeforeLeave: e.target.checked })}
              className="accent-(--accent)"
            />
            Show browser warning when closing the tab
          </label>
        )}
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>Character masking</h3>
        <p className={__FERN__ ? F_NOTE : "text-xs text-(--text-muted) mb-3"}>
          Replaces text in the page with lookalike Unicode characters. Looks normal but
          appears obfuscated in the DOM inspector.
        </p>
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={settings.charMaskLevel}
            onChange={(e) => update({ charMaskLevel: Number(e.target.value) })}
            className="flex-1 accent-(--accent)"
          />
          <span className="text-xs text-(--text-muted) w-8 text-right font-mono">
            {settings.charMaskLevel}%
          </span>
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD_TIGHT : "text-xs font-semibold text-(--text) mb-3"}>
          Open in about:blank
        </h3>
        <p className={__FERN__ ? F_NOTE : "text-xs text-(--text-muted) mb-3"}>
          Re-opens the site in a blank tab (shown as{" "}
          <span className="font-mono">about:blank</span>, kept out of history) and
          sends this tab to your panic URL.
        </p>
        <button
          onClick={async () => {
            const ok = openInAboutBlank(
              location.href,
              settings.panicUrl || undefined,
            );
            if (!ok)
              await confirmDialog({
                title: "Popup blocked",
                message:
                  "Your browser blocked the new tab. Allow popups for this site, then try again.",
                confirmText: "OK",
              });
          }}
          className={
            __FERN__
              ? F_BTN
              : "h-9 px-3 bg-(--bg-3) border border-(--border-4) rounded-xl text-xs text-(--text) hover:text-(--bright-text) hover:bg-(--bg-4) transition-colors"
          }
        >
          Open in about:blank
        </button>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>Panic key</h3>
        <div className="flex items-center gap-2">
          <div
            className={
              __FERN__
                ? "flex h-9 min-w-20 items-center justify-center rounded-pill bg-(--bg-3) px-4 font-mono text-[13px] text-(--bright-text)"
                : "h-9 px-3 bg-(--bg-2) border border-(--border-4) rounded-xl flex items-center text-sm text-(--bright-text) font-mono min-w-20"
            }
          >
            {recordingKey ? (
              <span className="text-(--text-muted) text-xs">Press a key…</span>
            ) : (
              settings.panicKey
            )}
          </div>
          <button
            onClick={() => setRecordingKey((r) => !r)}
            className={
              __FERN__
                ? F_BTN
                : "h-9 px-3 bg-(--bg-3) border border-(--border-4) rounded-xl text-xs text-(--text) hover:text-(--bright-text) hover:bg-(--bg-4) transition-colors"
            }
          >
            {recordingKey ? "Cancel" : "Change"}
          </button>
        </div>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-3"}>
          Panic redirect URL
        </h3>
        <input
          type="text"
          value={panicUrl}
          onChange={(e) => setPanicUrl(e.target.value)}
          onBlur={() => update({ panicUrl })}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          className={
            __FERN__
              ? `${F_FIELD} w-full`
              : "w-full h-9 bg-(--bg-2) border border-(--border-4) rounded-xl px-3 text-sm text-(--bright-text) outline-none focus:border-(--border-2) focus:bg-(--bg-3) transition-colors"
          }
        />
      </div>
    </div>
  );
}

function DataSection() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const flash = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 1800);
  };

  const handleExport = () => {
    const blob = new Blob([exportAll()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${BRAND}-settings-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    flash("Exported");
  };

  const handleImport = (file: File) => {
    file.text().then((text) => {
      try {
        importAll(text);
        applySettings();
        flash("Imported. Reload the page to finish applying everything.");
      } catch (e) {
        flash(e instanceof Error ? e.message : "Failed to import");
      }
    });
  };

  // The two actions themselves. Cherri asks in a dialog before each; on
  // Fern the button is held down, which is the asking.
  const clearNow = () => {
    clearBrowsingData();
    flash("Cleared");
  };
  const resetNow = () => {
    resetAll();
    location.reload();
  };

  const handleClear = async () => {
    const ok = await confirmDialog({
      title: "Clear browsing data",
      message: "Clear bookmarks, recent games, and saved titles?",
      confirmText: "Clear",
      danger: true,
    });
    if (!ok) return;
    clearNow();
  };

  const handleReset = async () => {
    const ok = await confirmDialog({
      title: `Reset ${NAME}`,
      message: `Reset all ${NAME} settings and data? This can't be undone.`,
      confirmText: "Reset everything",
      danger: true,
    });
    if (!ok) return;
    resetNow();
  };

  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-4"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-1"}>Storage</h3>
        <Row label="Export settings">
          <button
            onClick={handleExport}
            className={
              __FERN__
                ? `${F_BTN} flex items-center gap-1.5`
                : "flex items-center gap-1.5 h-8 px-3 bg-(--bg-3) border border-(--border-4) rounded-xl text-xs text-(--bright-text) hover:bg-(--bg-4) transition-colors"
            }
          >
            <Download size={__FERN__ ? 14 : 11} strokeWidth={2.2} />
            Export
          </button>
        </Row>
        <Row label="Import settings">
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImport(f);
              e.target.value = "";
            }}
          />
          <button
            onClick={() => fileRef.current?.click()}
            className={
              __FERN__
                ? `${F_BTN} flex items-center gap-1.5`
                : "flex items-center gap-1.5 h-8 px-3 bg-(--bg-3) border border-(--border-4) rounded-xl text-xs text-(--bright-text) hover:bg-(--bg-4) transition-colors"
            }
          >
            <Upload size={__FERN__ ? 14 : 11} strokeWidth={2.2} />
            Import
          </button>
        </Row>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-2"}>Danger zone</h3>
        <div
          className={
            // Its own card on Fern, where the buttons carry the warning.
            __FERN__
              ? undefined
              : "rounded-xl py-1 px-4 border border-rose-500/20 bg-rose-500/5 overflow-hidden"
          }
        >
          <Row label="Clear browsing data">
            {__FERN_BRAND__ && Hold ? (
              <Suspense fallback={null}>
                <Hold
                  tone="danger"
                  doneLabel="Cleared"
                  onHold={clearNow}
                  className="h-9 rounded-pill px-4 text-[13px] font-medium"
                >
                  Hold to clear
                </Hold>
              </Suspense>
            ) : (
              <button
                onClick={handleClear}
                className="h-8 px-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs font-medium text-rose-400 hover:bg-rose-500/20 transition-colors"
              >
                Clear
              </button>
            )}
          </Row>
          <Row label="Reset all settings">
            {__FERN_BRAND__ && Hold ? (
              <Suspense fallback={null}>
                {/* Twice as long as the others: this one takes everything. */}
                <Hold
                  tone="danger"
                  holdMs={2000}
                  onHold={resetNow}
                  className="h-9 rounded-pill px-4 text-[13px] font-medium"
                >
                  Hold to reset
                </Hold>
              </Suspense>
            ) : (
              <button
                onClick={handleReset}
                className="h-8 px-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs font-medium text-rose-400 hover:bg-rose-500/20 transition-colors"
              >
                Reset
              </button>
            )}
          </Row>
        </div>
      </div>

      <AnimatePresence>
        {feedback && (
          <motion.p
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="text-xs text-(--text-muted) text-center"
          >
            {feedback}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

function DevSection({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [membrane, setMembrane] = useState(isMembraneEnabled());

  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div
        className={
          __FERN__
            ? "rounded-3xl bg-amber-500/10 px-5 py-3 text-[13px] text-amber-200"
            : "rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
        }
      >
        Experimental flags. Most apply on the next page reload.
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-1"}>Riptide</h3>
        <Row
          label="Membrane"
          sub="Virtualizes browser identity at the prototype level so sites can't fingerprint their way past it. On by default. Turn it off if a site breaks."
        >
          <Toggle
            label="Membrane"
            value={membrane}
            onChange={(v) => {
              setMembraneEnabled(v);
              setMembrane(v);
            }}
          />
        </Row>
      </div>

      <div className={__FERN__ ? F_CARD : undefined}>
        <h3 className={__FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-1"}>
          Proxy engine flags
        </h3>
        {SCRAMJET_DEV_FLAGS.map((f) => {
          const value = settings.rewriterFlags[f.key] ?? scramjetFlagDefault(f.key);
          return (
            <Row key={f.key} label={f.label} sub={f.sub}>
              <Toggle
                label={f.label}
                value={value}
                onChange={(v) =>
                  update({
                    rewriterFlags: { ...settings.rewriterFlags, [f.key]: v },
                  })
                }
              />
            </Row>
          );
        })}
      </div>
    </div>
  );
}

function AboutSection() {
  return (
    <div className={__FERN__ ? F_GROUPS : "flex flex-col gap-6"}>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3
          className={
            __FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-2"
          }
        >
          Build
        </h3>
        <ul className="flex flex-col gap-2.5">
          <li
            className={
              __FERN__ ? F_LINE : "flex items-center justify-between text-xs"
            }
          >
            <span className="font-medium text-(--bright-text)">Version</span>
            {/* Baked in from the git checkout at build time — see buildId() in
                vite.config.ts. Ask anyone reporting a bug for this. */}
            <span className="text-(--text-muted) font-mono">
              {VERSION_LABEL}
            </span>
          </li>
          <li
            className={
              __FERN__ ? F_LINE : "flex items-center justify-between text-xs"
            }
          >
            <span className="font-medium text-(--bright-text)">Built</span>
            <span className="text-(--text-muted) font-mono">
              {new Date(BUILD_TIME).toLocaleString()}
            </span>
          </li>
        </ul>
      </div>
      <div className={__FERN__ ? F_CARD : undefined}>
        <h3
          className={
            __FERN__ ? F_HEAD : "text-xs font-semibold text-(--text) mb-2"
          }
        >
          Credits
        </h3>
        <ul className="flex flex-col gap-2.5">
          {[
            // Each site names its own owner first. The brand and not the look:
            // Cherri wears the look too.
            ...(__FERN_BRAND__
              ? [
                  ["akane", "Owner"],
                  ["x8rr", "Owner"],
                  ["a", "UI Help"],
                  ["ascent", "UI Help & Inspiration"],
                ]
              : [
                  ["x8rr", "Owner"],
                  ["akane", "Owner"],
                ]),
            ["Proxy engine", "Proxy"],
            ["OpenRouter", "AI Provider"],
            ["api.navy", "AI Provider (Alt)"],
            ["Games", "(gh) x8rr/games"],
            ["GN Math", "Game Source 1"],
            ["Truffled", "Game Source 2"],
            ["UGS", "Game Source 3"],
            ["CKV", "Game Source 4"],
            ["Seraph", "Game Source 5"],
            ["GMShelf", "Game Source 6"],
            ["Discord", "Shop Assets"],
            ["Extensions", "(gh) x8rr/sapphire"],
            ["Staff", "Moderation"],
          ].map(([k, v]) => (
            <li
              key={k}
              className={
                __FERN__ ? F_LINE : "flex items-center justify-between text-xs"
              }
            >
              <span className="font-medium text-(--bright-text)">{k}</span>
              <span className="text-(--text-muted) font-mono">{v}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// Shared by the modal and by Fern's page.
function renderSection(
  active: Section,
  settings: Settings,
  update: (patch: Partial<Settings>) => void,
) {
  switch (active) {
    case "appearance":
      return <AppearanceSection settings={settings} update={update} />;
    case "search":
      return <SearchSection settings={settings} update={update} />;
    case "chat":
      return <ChatSection settings={settings} update={update} />;
    case "music":
      return <MusicSection />;
    case "proxy":
      return <ProxySection settings={settings} update={update} />;
    case "cloaking":
      return <CloakingSection settings={settings} update={update} />;
    case "data":
      return <DataSection />;
    case "dev":
      return <DevSection settings={settings} update={update} />;
    case "legal":
      // One long text, so one card. The other sections draw their own.
      return __FERN__ ? (
        <div className={F_CARD}>
          <LegalSection />
        </div>
      ) : (
        <LegalSection />
      );
    case "about":
      return <AboutSection />;
  }
}

export default function SettingsModal({ open, onClose }: SettingsModalProps) {
  const [active, setActive] = useState<Section>("appearance");
  const [dir, setDir] = useState(0);
  const [settings, update] = useSettingsState();

  const changeSection = (id: Section) => {
    const fromIdx = SECTIONS.findIndex((s) => s.id === active);
    const toIdx = SECTIONS.findIndex((s) => s.id === id);
    setDir(toIdx > fromIdx ? 1 : -1);
    setActive(id);
  };

  useEffect(() => {
    if (open) {
      document.body.dataset.cherriModalOpen = "true";
    } else {
      delete document.body.dataset.cherriModalOpen;
    }
    return () => {
      delete document.body.dataset.cherriModalOpen;
    };
  }, [open]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none"
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 10 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
          >
            <div className="pointer-events-auto w-full max-w-2xl h-130 max-h-full max-sm:flex-col max-sm:h-[calc(100dvh-2rem)] bg-(--bg-1) border border-(--border-4) rounded-xl shadow-2xl flex overflow-hidden">
              <div className="w-44 shrink-0 flex flex-col bg-(--bg) border-r border-(--border-4) p-2 gap-0.5 max-sm:w-full max-sm:flex-row max-sm:overflow-x-auto scrollbar-none max-sm:border-r-0 max-sm:border-b">
                <div className="flex items-center gap-2 px-2 py-2.5 mb-1 max-sm:hidden">
                  <span className="text-sm font-semibold text-(--bright-text)">
                    Settings
                  </span>
                </div>
                {SECTIONS.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => changeSection(s.id)}
                    className={`relative flex items-center gap-2.5 h-9 px-3 rounded-xl text-left transition-colors max-sm:shrink-0 ${
                      active === s.id
                        ? "text-(--bright-text)"
                        : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2)"
                    }`}
                  >
                    {active === s.id && (
                      <motion.div
                        layoutId="settings-active-bg"
                        className="absolute inset-0 rounded-xl bg-(--bg-3)"
                        transition={{ type: "spring", duration: 0.3, bounce: 0.2 }}
                      />
                    )}
                    <span className="relative shrink-0 text-(--text-muted)">
                      {s.icon}
                    </span>
                    <span className="relative text-xs font-medium">{s.label}</span>
                  </button>
                ))}

                <div className="mt-auto px-2 pb-1 max-sm:hidden">
                  <p className="text-[10px] text-(--text)">
                    {NAME}{" "}
                    <span className="font-semibold">v{APP_VERSION}</span>
                    <br />
                    <span className="font-mono opacity-60">{BUILD_ID}</span>
                  </p>
                </div>
              </div>

              <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-(--border-4) shrink-0">
                  <AnimatePresence mode="wait">
                    <motion.h2
                      key={active}
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 6 }}
                      transition={{ duration: 0.15 }}
                      className="text-sm font-semibold text-(--bright-text)"
                    >
                      {SECTIONS.find((s) => s.id === active)?.label}
                    </motion.h2>
                  </AnimatePresence>
                  <button
                    onClick={onClose}
                    aria-label="Close settings"
                    title="Close settings"
                    className="w-7 h-7 flex items-center justify-center rounded-xl text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                  >
                    <X size={13} strokeWidth={2.5} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 scrollbar-none">
                  <AnimatePresence mode="wait" custom={dir}>
                    <motion.div
                      key={active}
                      custom={dir}
                      initial={{ opacity: 0, x: dir * 18 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: dir * -18 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                    >
                      {renderSection(active, settings, update)}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

// Fern only from here down. Each use tests __FERN__, so Cherri's build drops
// all of it.

// The pick is kept in customTheme.accent, which applyTheme() draws over
// ACCENT_THEME and over no other: Fern's own theme, or Void on Cherri. Mint is
// the fern theme's own accent, so storing it there takes the pick off again.
function FernAccents({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const onFern = settings.theme === ACCENT_THEME;
  const picked = (settings.customTheme.accent || FERN_ACCENT_DEFAULT).toLowerCase();
  return (
    <div className={F_CARD}>
      <h3 className={F_HEAD_TIGHT}>Accent</h3>
      <p className={F_NOTE}>
        {__FERN_BRAND__
          ? "The color of buttons, highlights and the tab you are on."
          : "The color of buttons and highlights on the Void theme. Picking one switches to it."}
      </p>
      {/* Dimmed on every other theme, which has an accent of its own. A pick
          still works there: it brings the accent's theme back with it. */}
      <div className={`grid grid-cols-2 gap-2 sm:grid-cols-4 ${onFern ? "" : "opacity-50"}`}>
        {FERN_ACCENTS.map((a) => {
          const on = onFern && picked === a.hex;
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={on}
              onClick={() =>
                update({
                  theme: ACCENT_THEME,
                  customTheme: { ...settings.customTheme, accent: a.hex },
                })
              }
              // Each pill wears its own accent, which is data, not a class.
              style={{ backgroundColor: a.hex }}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-pill text-[13px] text-black transition-[scale,box-shadow] active:scale-95 ${
                on ? "font-semibold ring-2 ring-(--bright-text)" : "font-medium"
              }`}
            >
              {/* A check, and a ring drawn against the pill. A ring standing
                  off from it reads as two outlines, and on the palest pills
                  only the check tells. */}
              {on && <Check size={14} strokeWidth={3} aria-hidden="true" />}
              {a.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The page enter of docs/fern-v2-brief.md.
const PAGE_ENTER: Variants = {
  hidden: { opacity: 0, y: -10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.45,
      ease: [0.2, 0, 0, 1],
      staggerChildren: 0.065,
      delayChildren: 0.03,
    },
  },
};

const PAGE_ITEM: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

// text= cuts the download to the six letters of the title. display=block keeps
// a fallback face from standing in for the script while it loads.
const TITLE_FONT =
  "https://fonts.googleapis.com/css2?family=Euphoria+Script&text=eginst&display=block";

function FernSettingsPage() {
  const [settings, update] = useSettingsState();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const still = useReducedMotion();

  useEffect(() => {
    if (FERN_BRAND) void loadStyle(TITLE_FONT);
  }, []);

  // The open section is in the tab's own router (?s=proxy), so a reload, the
  // back button and a pasted address all land on it.
  const wanted = params.get("s");
  const open = SECTIONS.find((s) => s.id === wanted)?.id ?? "appearance";
  const go = (id: Section) => {
    if (id !== open) setParams({ s: id });
  };

  const q = query.trim().toLowerCase();
  // ponytail: a search narrows the list to the sections whose label or
  // keywords match. Pointing at the row that matched inside one takes a query
  // context read by each Row.
  const hits = q
    ? SECTIONS.filter((s) => `${s.label} ${s.keywords}`.toLowerCase().includes(q))
    : SECTIONS;
  // While a search is on, the first hit is shown, unless the open section is a
  // hit itself. Nothing is written to the router, so clearing the field goes
  // back to the section that was open.
  const shown = hits.some((s) => s.id === open) ? open : (hits[0]?.id ?? open);

  // Below sm the list is a row that scrolls sideways, and the section an
  // address opens on may start outside it.
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [shown]);

  return (
    <motion.div
      variants={PAGE_ENTER}
      // With reduced motion the page starts at "shown", and so do its children.
      initial={still ? false : "hidden"}
      animate="shown"
      // As tall as the tab and no taller: the list stays put and the section
      // scrolls beside it. Below sm it is one column that the tab scrolls.
      className="mx-auto flex h-full w-full max-w-5xl flex-col gap-5 px-6 pt-6 max-sm:h-auto max-sm:min-h-full max-sm:gap-4 max-sm:px-4 max-sm:pt-4"
    >
      {/* The line height is fixed, so the row keeps its height when the script
          face takes over from the fallback. Important, because the app resets
          font-family on every element outside any layer, which outranks a
          utility however specific. */}
      <motion.h1
        variants={PAGE_ITEM}
        // The script face is Fern's. Cherri's title is in the app's own.
        className={
          FERN_BRAND
            ? "h-12 shrink-0 select-none font-[family-name:'Euphoria_Script',cursive]! text-5xl leading-[3rem] font-normal text-(--bright-text)"
            : "h-12 shrink-0 select-none text-4xl leading-[3rem] font-semibold text-(--bright-text)"
        }
      >
        {FERN_BRAND ? "settings" : "Settings"}
      </motion.h1>

      <div className="flex min-h-0 flex-1 gap-8 max-sm:flex-col max-sm:gap-4">
        <motion.div
          variants={PAGE_ITEM}
          className="flex w-[220px] shrink-0 flex-col gap-3 pb-6 max-sm:w-full max-sm:pb-0"
        >
          <label className={FERN_SEARCH}>
            <Search size={16} className="shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter keeps the section the search found; Escape gives it up.
                if (e.key === "Enter") go(shown);
                if (e.key === "Enter" || e.key === "Escape") setQuery("");
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                title="Clear search"
                className={`${BTN_ICON} -mr-3`}
              >
                <X size={16} />
              </button>
            )}
          </label>

          {/* Below sm the list is a row of chips that scrolls sideways, out to
              the edges of the screen. */}
          <nav
            ref={list}
            aria-label="Settings sections"
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto scrollbar-none max-sm:-mx-4 max-sm:flex-none max-sm:flex-row max-sm:overflow-x-auto max-sm:px-4"
          >
            {hits.map((s) => {
              const on = s.id === shown;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={on ? "page" : undefined}
                  onClick={() => go(s.id)}
                  className={`relative flex h-9 shrink-0 items-center gap-2.5 rounded-chip px-3 text-left text-[13px] transition-colors ${
                    on
                      ? "font-medium text-(--bright-text)"
                      : "text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                  }`}
                >
                  {on && <Glide id="settings-section" className="bg-(--bg-3)!" />}
                  <span className="relative z-10 flex shrink-0 text-(--text-muted)">{s.icon}</span>
                  <span className="relative z-10">{s.label}</span>
                </button>
              );
            })}
            {hits.length === 0 && (
              <p className="px-3 py-2 text-[13px] text-(--text-muted)">No settings match.</p>
            )}
          </nav>

          <p className="px-3 text-[11px] text-(--text-muted) max-sm:hidden">
            {NAME} <span className="font-semibold">v{APP_VERSION}</span>
            <br />
            <span className="font-mono">{BUILD_ID}</span>
          </p>
        </motion.div>

        <motion.div
          variants={PAGE_ITEM}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-none max-sm:overflow-visible"
        >
          {/* Keyed, so each section arrives at the top of the pane with its
              own state. */}
          <motion.section
            key={shown}
            aria-label={SECTIONS.find((s) => s.id === shown)?.label}
            initial={still ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.32, ease: [0.2, 0, 0, 1] }}
            className="max-w-2xl pb-6"
          >
            {renderSection(shown, settings, update)}
          </motion.section>
        </motion.div>
      </div>
    </motion.div>
  );
}

// Fern's Settings is this page in a tab; Cherri's stays the modal and has no
// route. The test is the bare global, so Cherri's build folds this to null and
// drops the page with it.
export function SettingsPage() {
  return __FERN__ ? <FernSettingsPage /> : null;
}
