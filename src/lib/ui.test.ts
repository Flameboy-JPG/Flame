import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ui from "./ui";
import { CHERRI_UI, FERN_UI } from "./ui";

// Table row -> constant name. Textarea has no string of its own in a table: its
// row is a rule applied to the input's.
const ROWS: Record<string, keyof typeof CHERRI_UI> = {
  "Primary button": "BTN_PRIMARY",
  "Secondary button": "BTN_SECONDARY",
  "Danger button": "BTN_DANGER",
  "Ghost / icon button": "BTN_ICON",
  "Text input": "INPUT",
  "Field label": "FIELD_LABEL",
  "Card / panel": "CARD",
  "Menu / list row": "MENU_ROW",
  "Error banner": "ERROR_BANNER",
  "Count badge": "COUNT_BADGE",
  "Accent tag": "ACCENT_TAG",
  "Modal backdrop": "MODAL_BACKDROP",
  "Modal panel": "MODAL_PANEL",
};

const FERN_PATTERNS: Record<string, string> = {
  FERN_PAGE: ui.FERN_PAGE,
  FERN_PAGE_WIDE: ui.FERN_PAGE_WIDE,
  FERN_PAGE_TITLE: ui.FERN_PAGE_TITLE,
  FERN_SEARCH: ui.FERN_SEARCH,
  FERN_SECTION: ui.FERN_SECTION,
  FERN_CHIP: ui.FERN_CHIP,
  FERN_CHIP_ON: ui.FERN_CHIP_ON,
};

// Each site's look is one file, and CLAUDE.md imports both. The same element
// names are in both tables.
const read = (path: string) => readFileSync(join(import.meta.dir, "../..", path), "utf8");
const cherriDoc = read("docs/design-cherri.md");
const fernDoc = read("docs/design-fern.md");
const claude = read("CLAUDE.md");

const tableOf = (text: string) => {
  const table = new Map<string, string>();
  for (const m of text.matchAll(/^\| ([^|]+) \| `([^`]+)` \|$/gm)) table.set(m[1], m[2]);
  return table;
};

// The tables are what people and agents are told to copy, and the constants are
// what the code uses: an edit to one side only is the drift this file exists
// to end. A second copy of a table is the same drift waiting, so CLAUDE.md
// points at the two files and holds no table of its own.
test("CLAUDE.md imports both design files and repeats neither", () => {
  expect(claude).toContain("@docs/design-cherri.md");
  expect(claude).toContain("@docs/design-fern.md");
  expect([...tableOf(claude).keys()]).toEqual([]);
});

test("every Cherri recipe is its row in design-cherri.md, byte for byte", () => {
  const table = tableOf(cherriDoc);
  for (const [row, key] of Object.entries(ROWS)) {
    expect({ row, recipe: table.get(row) }).toEqual({ row, recipe: CHERRI_UI[key] });
  }
  expect(cherriDoc).toContain("| Textarea | same as input, replace `h-9 px-3` with `p-3 resize-none` |");
  expect(CHERRI_UI.TEXTAREA).toBe(CHERRI_UI.INPUT.replace("h-9 px-3", "p-3 resize-none"));
});

test("every Fern recipe is its row in design-fern.md, byte for byte", () => {
  const table = tableOf(fernDoc);
  for (const [row, key] of Object.entries(ROWS)) {
    expect({ row, recipe: table.get(row) }).toEqual({ row, recipe: FERN_UI[key] });
  }
  expect(fernDoc).toContain(
    "| Textarea | same as input, replace `h-9 px-4 rounded-pill` with `px-4 py-3 resize-none rounded-3xl` |",
  );
  expect(FERN_UI.TEXTAREA).toBe(FERN_UI.INPUT.replace("h-9 px-4 rounded-pill", "px-4 py-3 resize-none rounded-3xl"));
});

test("the Fern page patterns are their rows in design-fern.md", () => {
  const table = tableOf(fernDoc);
  for (const [name, pattern] of Object.entries(FERN_PATTERNS)) {
    expect({ name, pattern: table.get(name) }).toEqual({ name, pattern });
  }
});

test("both brands define the same recipes", () => {
  expect(Object.keys(FERN_UI).sort()).toEqual(Object.keys(CHERRI_UI).sort());
  // The same 13 rows (Textarea is a rule, not a string) in the same order.
  expect([...tableOf(fernDoc).keys()].slice(0, 13)).toEqual([...tableOf(cherriDoc).keys()].slice(0, 13));
});

// Bun has no define, so __FERN__ is undefined and the named exports are Cherri's.
test("the named exports are Cherri's recipes under test", () => {
  const named = ui as unknown as Record<string, unknown>;
  for (const key of Object.keys(CHERRI_UI)) expect(named[key]).toBe(CHERRI_UI[key as keyof typeof CHERRI_UI]);
});

test("the two other button heights change the size and nothing else", () => {
  const brands = [
    {
      table: CHERRI_UI,
      prefix: "h-9 px-3 rounded-xl ",
      text: "text-xs",
      swap: { "h-9": "h-10", "px-3": "px-4", "text-xs": "text-sm" } as Record<string, string>,
    },
    {
      table: FERN_UI,
      prefix: "h-9 px-4 rounded-pill ",
      text: "text-[13px]",
      swap: { "h-9": "h-10", "px-4": "px-5", "text-[13px]": "text-sm" } as Record<string, string>,
    },
  ];
  for (const { table, prefix, text, swap } of brands) {
    for (const button of [table.BTN_PRIMARY, table.BTN_SECONDARY, table.BTN_DANGER]) {
      expect(button.startsWith(prefix)).toBe(true);
      expect(button.split(" ")).toContain(text);

      const dense = ui.btnDense(button).split(" ");
      expect(dense).toEqual(button.split(" ").map((c) => (c === "h-9" ? "h-8" : c)));

      expect(ui.btnCta(button).split(" ")).toEqual(button.split(" ").map((c) => swap[c] ?? c));
    }
  }
});
