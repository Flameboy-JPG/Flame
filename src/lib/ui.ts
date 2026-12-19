// The class recipes of docs/design-cherri.md and docs/design-fern.md, byte
// for byte, so a component imports one instead of retyping it: hand-copied,
// most buttons, inputs and modals had drifted from the table. Change a recipe
// here and in its table together; ui.test.ts fails when the two disagree.
//
// Whole literals, not pieces joined at run time: Tailwind finds its classes by
// scanning source text.

export const CHERRI_UI = {
  BTN_PRIMARY:
    "h-9 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none",
  BTN_SECONDARY:
    "h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none",
  BTN_DANGER:
    "h-9 px-3 rounded-xl bg-rose-500/15 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors disabled:opacity-50",

  BTN_ICON:
    "flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors",

  INPUT:
    "w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)",
  TEXTAREA:
    "w-full p-3 resize-none rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)",

  FIELD_LABEL:
    "mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)",
  CARD:
    "rounded-xl border border-(--border-4) bg-(--bg-2) p-3",
  MENU_ROW:
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)",
  ERROR_BANNER:
    "rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300",
  COUNT_BADGE:
    "rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white",
  ACCENT_TAG:
    "rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)",
  MODAL_BACKDROP:
    "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm",
  MODAL_PANEL:
    "w-full max-w-md rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl",
};

export const FERN_UI: Record<keyof typeof CHERRI_UI, string> = {
  BTN_PRIMARY:
    "h-9 px-4 rounded-pill bg-(--accent) text-[13px] font-medium text-black hover:opacity-85 transition-[opacity,scale] active:scale-95 disabled:opacity-50 disabled:pointer-events-none",
  BTN_SECONDARY:
    "h-9 px-4 rounded-pill bg-(--bg-2) border border-(--border-4) text-[13px] font-medium text-(--bright-text) hover:bg-(--bg-3) transition-[background-color,scale] active:scale-95 disabled:opacity-50 disabled:pointer-events-none",
  BTN_DANGER:
    "h-9 px-4 rounded-pill bg-rose-500/15 text-[13px] font-medium text-rose-400 hover:bg-rose-500/25 transition-[background-color,scale] active:scale-95 disabled:opacity-50",

  BTN_ICON:
    "flex size-8 shrink-0 items-center justify-center rounded-chip text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-[background-color,color,scale] active:scale-90",

  INPUT:
    "w-full h-9 px-4 rounded-pill bg-(--bg-2) border border-(--border-4) text-[13px] text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)",
  TEXTAREA:
    "w-full px-4 py-3 resize-none rounded-3xl bg-(--bg-2) border border-(--border-4) text-[13px] text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)",

  FIELD_LABEL:
    "mb-1.5 block px-1 text-xs font-medium text-(--text-muted)",
  CARD:
    "rounded-3xl bg-(--bg-2) p-4",
  MENU_ROW:
    "flex w-full items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-[13px] text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors active:scale-[0.98]",
  ERROR_BANNER:
    "rounded-3xl bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-300",
  COUNT_BADGE:
    "rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white",
  ACCENT_TAG:
    "rounded-md bg-(--accent)/15 px-2 py-0.5 text-[10px] font-semibold text-(--accent)",
  MODAL_BACKDROP:
    "fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm",
  MODAL_PANEL:
    "w-full max-w-md rounded-4xl border border-(--border-4) bg-(--bg) shadow-[0_14px_32px_rgb(0_0_0/0.4)]",
};

// Tested here, not imported from brand.ts: a constant behind an import keeps
// both tables in both builds, while the build-time global lets each drop the
// other. Bun tests have no define, so they run as Cherri.
const F = typeof __FERN__ !== "undefined" && __FERN__;
const ui = F ? FERN_UI : CHERRI_UI;

export const BTN_PRIMARY = ui.BTN_PRIMARY;
export const BTN_SECONDARY = ui.BTN_SECONDARY;
export const BTN_DANGER = ui.BTN_DANGER;
export const BTN_ICON = ui.BTN_ICON;
export const INPUT = ui.INPUT;
export const TEXTAREA = ui.TEXTAREA;
export const FIELD_LABEL = ui.FIELD_LABEL;
export const CARD = ui.CARD;
export const MENU_ROW = ui.MENU_ROW;
export const ERROR_BANNER = ui.ERROR_BANNER;
export const COUNT_BADGE = ui.COUNT_BADGE;
export const ACCENT_TAG = ui.ACCENT_TAG;
export const MODAL_BACKDROP = ui.MODAL_BACKDROP;
export const MODAL_PANEL = ui.MODAL_PANEL;

// Fern page patterns (docs/design-fern.md). Only Fern-only code
// uses these; Cherri's pages keep their own markup.
export const FERN_PAGE =
  "mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 p-6";
export const FERN_PAGE_WIDE =
  "mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 p-6";
export const FERN_PAGE_TITLE =
  "text-2xl font-semibold tracking-tighter text-(--bright-text)";
export const FERN_SEARCH =
  "flex h-10 items-center gap-2.5 rounded-pill bg-(--bg-2) px-4 text-(--text-muted) transition-colors focus-within:bg-(--bg-3)/60";
export const FERN_SECTION =
  "overflow-hidden rounded-3xl bg-(--bg-2)";
export const FERN_CHIP =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-chip bg-(--bg-2) px-3 text-[13px] text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)";
export const FERN_CHIP_ON =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-chip bg-(--accent) px-3 text-[13px] font-semibold text-black";

// Button heights other than the default h-9. The classes they swap in are
// spelled out here, which is what puts them in the stylesheet. Each chain ends
// up a no-op on the other brand's strings (Cherri: px-3 text-xs, Fern: px-4
// text-[13px]).

/** A button recipe at h-8, for a toolbar or a dense row. */
export const btnDense = (button: string): string => button.replace("h-9", "h-8");

/** A button recipe at h-10, for the one call to action of a page. */
export const btnCta = (button: string): string =>
  button
    .replace("h-9 px-3", "h-10 px-4")
    .replace("text-xs", "text-sm")
    .replace("h-9 px-4", "h-10 px-5")
    .replace("text-[13px]", "text-sm");
