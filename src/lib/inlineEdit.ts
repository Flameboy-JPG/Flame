// The decisions behind InlineEditRow, apart from the component so they can be
// tested without a DOM.
import type { KeyboardEvent } from "react";

export interface EditField {
  key: string;
  label: string;
  type?: "text" | "password" | "email" | "textarea";
  /** What the field holds when the row opens. */
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  /** The message for a blank value. Without one, blank is a valid value. */
  required?: string;
  /** Colours offered under the input. Picking one fills the field with it. */
  swatches?: string[];
}

export type EditValues = Record<string, string>;

export type EditOutcome =
  | { kind: "error"; message: string }
  | { kind: "unchanged" }
  | { kind: "save"; values: EditValues };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What pressing Save should do with a draft: show a message, close without a
 * request because nothing changed, or send `values`. */
export function resolveEdit(fields: EditField[], draft: EditValues): EditOutcome {
  // The server trims before storing, so send and cache the same thing it will;
  // otherwise the page shows untrimmed text until the next reload. A password
  // is sent as typed: its spaces are part of it.
  const values: EditValues = {};
  for (const f of fields) {
    const raw = draft[f.key] ?? "";
    values[f.key] = f.type === "password" ? raw : raw.trim();
  }
  // Blanks before formats, so a row that needs the current password asks for
  // it first whatever else is wrong.
  const blank = fields.find((f) => f.required && !values[f.key]);
  if (blank?.required) return { kind: "error", message: blank.required };
  for (const f of fields) {
    const value = values[f.key];
    if (f.maxLength && value.length > f.maxLength) {
      return { kind: "error", message: `${f.label} must be ${f.maxLength} characters or fewer.` };
    }
    if (f.type === "email" && value && !EMAIL.test(value)) {
      return { kind: "error", message: "That doesn't look like a valid email." };
    }
  }
  if (fields.every((f) => values[f.key] === (f.initial ?? "").trim())) return { kind: "unchanged" };
  return { kind: "save", values };
}

/** "348/350" once a draft is within `margin` of its limit, else null: a counter
 * is noise at the length a normal value actually is. */
export function counterText(length: number, max: number, margin = 60): string | null {
  return length > max - margin ? `${length}/${max}` : null;
}

// Enter saves and Escape cancels in an inline editor. Shift+Enter is left to
// the browser so a textarea can still take a new line, a key that belongs to
// an IME composition is not a submit, and `busy` stops a held Enter from
// sending the same save twice.
export function editorKeys(busy: boolean, save: () => void, cancel: () => void) {
  return (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") cancel();
    else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!busy) save();
    }
  };
}
