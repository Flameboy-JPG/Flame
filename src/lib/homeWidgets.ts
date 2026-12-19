// The new tab's widgets: which ones exist and the shape of what they keep.
// Their contents live in the settings blob (readSettings/patchSettings), so
// they follow the account to another device the way the rest of it does;
// these functions are what parseSettings uses to clean a stored copy.

export type WidgetId = "clock" | "todo" | "notes";

export const WIDGETS: readonly { id: WidgetId; label: string }[] = [
  { id: "clock", label: "Clock" },
  { id: "todo", label: "To-do list" },
  { id: "notes", label: "Notes" },
];

export const DEFAULT_WIDGETS: WidgetId[] = ["clock"];

export const MAX_TODOS = 30;
export const MAX_TODO_LENGTH = 120;
export const MAX_NOTE_LENGTH = 2000;

export interface Todo {
  id: string;
  text: string;
  done: boolean;
}

const IDS = new Set<string>(WIDGETS.map((w) => w.id));

/** The stored widget list, minus anything unknown or repeated. Absent means
 * the default; an empty list is a choice and is kept. */
export function normalizeWidgets(raw: unknown): WidgetId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_WIDGETS];
  return [...new Set(raw.filter((w): w is WidgetId => typeof w === "string" && IDS.has(w)))];
}

export function normalizeTodos(raw: unknown): Todo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is Todo =>
        typeof t?.id === "string" && typeof t?.text === "string" && typeof t?.done === "boolean",
    )
    .map((t) => ({ id: t.id, text: t.text.slice(0, MAX_TODO_LENGTH), done: t.done }))
    .slice(0, MAX_TODOS);
}

export function normalizeNote(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, MAX_NOTE_LENGTH) : "";
}

/** A new item at the end, or the list unchanged if the text is blank or the
 * list is full. */
export function addTodo(list: Todo[], text: string, id: string): Todo[] {
  const clean = text.trim().slice(0, MAX_TODO_LENGTH);
  if (!clean || list.length >= MAX_TODOS) return list;
  return [...list, { id, text: clean, done: false }];
}

export function toggleWidget(list: WidgetId[], id: WidgetId, on: boolean): WidgetId[] {
  const without = list.filter((w) => w !== id);
  // On the end: the row is in the order its owner dragged it into, and
  // switching one more on must not put the rest back in the default order.
  if (on) return list.includes(id) ? list : [...without, id];
  return without;
}

/** A widget's size in grid units: columns of the three-column row, and rows
 * of one card's height. */
export interface WidgetSize {
  w: 1 | 2 | 3;
  h: 1 | 2;
}

export const WIDGET_COLUMNS = 3;
export const DEFAULT_SIZE: WidgetSize = { w: 1, h: 1 };

const clampW = (n: number) => Math.min(WIDGET_COLUMNS, Math.max(1, Math.round(n))) as WidgetSize["w"];
const clampH = (n: number) => Math.min(2, Math.max(1, Math.round(n))) as WidgetSize["h"];

export function normalizeSizes(raw: unknown): Partial<Record<WidgetId, WidgetSize>> {
  const out: Partial<Record<WidgetId, WidgetSize>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, size] of Object.entries(raw as Record<string, unknown>)) {
    if (!IDS.has(id) || !size || typeof size !== "object") continue;
    const { w, h } = size as { w?: unknown; h?: unknown };
    if (typeof w !== "number" || typeof h !== "number") continue;
    out[id as WidgetId] = { w: clampW(w), h: clampH(h) };
  }
  return out;
}

/** The list with the item at `from` moved to `to`. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * The size a resize handle has been dragged to: the starting size in pixels
 * plus how far the pointer moved, snapped to whole columns and rows. `cols`
 * is how many columns the row has right now (one on a phone, where only the
 * height changes).
 */
export function snapSize(
  start: WidgetSize,
  dx: number,
  dy: number,
  unit: { col: number; row: number; gap: number },
  cols: number,
): WidgetSize {
  const step = (n: number, size: number) => n * size + (n - 1) * unit.gap;
  const w = cols === 1 ? start.w : clampW((step(start.w, unit.col) + dx + unit.gap) / (unit.col + unit.gap));
  const h = clampH((step(start.h, unit.row) + dy + unit.gap) / (unit.row + unit.gap));
  return { w, h };
}
