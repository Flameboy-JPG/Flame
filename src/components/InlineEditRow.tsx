import { useId, useState, type ReactNode } from "react";
import {
  counterText,
  editorKeys,
  resolveEdit,
  type EditField,
  type EditValues,
} from "../lib/inlineEdit";
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  ERROR_BANNER,
  FIELD_LABEL,
  INPUT,
  TEXTAREA,
} from "../lib/ui";

interface InlineEditRowProps {
  /** The inputs the row opens into, top to bottom. The first takes focus. */
  fields: EditField[];
  /** Resolves to nothing on success, or to the message to show. */
  onSave: (values: EditValues) => Promise<string | void>;
  /** Asked once the draft is valid, before onSave. False leaves the row open. */
  confirm?: (values: EditValues) => Promise<boolean>;
  /** The closed row: its title, the current value and a smaller line under it. */
  label?: string;
  value?: ReactNode;
  hint?: string;
  /** Text of the button that opens the row. */
  action?: string;
  saveText?: string;
  savingText?: string;
  danger?: boolean;
  /** Replaces the value after a save, until the row is opened again. */
  success?: string;
  /** Draws the closed state itself, for a value that is not one line of text. */
  closed?: (open: () => void) => ReactNode;
  /** Told the draft on every change while the row is open, and null when it
   * closes, for a page that previews an unsaved value somewhere else. */
  onDraft?: (draft: EditValues | null) => void;
}

export default function InlineEditRow({
  fields,
  onSave,
  confirm,
  label,
  value,
  hint,
  action = "Change",
  saveText = "Save",
  savingText = "Saving…",
  danger,
  success,
  closed,
  onDraft,
}: InlineEditRowProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EditValues>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const edit = (next: EditValues) => {
    setDraft(next);
    onDraft?.(next);
  };
  const open = () => {
    edit(Object.fromEntries(fields.map((f) => [f.key, f.initial ?? ""])));
    setError("");
    setSaved(false);
    setEditing(true);
  };
  const close = () => {
    setEditing(false);
    onDraft?.(null);
  };

  const save = async () => {
    const outcome = resolveEdit(fields, draft);
    if (outcome.kind === "error") {
      setError(outcome.message);
      return;
    }
    if (outcome.kind === "unchanged") {
      close();
      return;
    }
    // Busy from before the confirm, not only for the request: the Enter that
    // opened the confirm keeps repeating while it is held.
    setSaving(true);
    setError("");
    try {
      if (confirm && !(await confirm(outcome.values))) return;
      const message = await onSave(outcome.values);
      if (message) {
        setError(message);
        return;
      }
      close();
      setSaved(true);
    } catch {
      setError("Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    if (closed) return closed(open);
    return (
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className={`text-xs font-medium ${danger ? "text-rose-400" : "text-(--bright-text)"}`}>
            {label}
          </p>
          {saved && success ? (
            <p role="status" className="mt-0.5 text-xs text-emerald-400">
              {success}
            </p>
          ) : (
            <p className="mt-0.5 break-words text-xs text-(--text-muted)">{value}</p>
          )}
          {hint && <p className="mt-0.5 text-[10px] text-(--text-muted)">{hint}</p>}
        </div>
        <button
          onClick={open}
          className={
            danger
              ? "h-8 px-3 rounded-xl bg-rose-500/15 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors shrink-0"
              : "h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors shrink-0"
          }
        >
          {action}
        </button>
      </div>
    );
  }

  const keys = editorKeys(saving, () => void save(), close);
  const area = fields.find((f) => f.type === "textarea");
  const areaLength = area ? (draft[area.key] ?? "").length : 0;

  return (
    <div className="space-y-2">
      {fields.map((f, i) => {
        const props = {
          id: `${id}-${f.key}`,
          autoFocus: i === 0,
          value: draft[f.key] ?? "",
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            edit({ ...draft, [f.key]: e.target.value }),
          onKeyDown: keys,
          maxLength: f.maxLength,
          placeholder: f.placeholder,
        };
        return (
          <div key={f.key}>
            <label
              htmlFor={props.id}
              className={FIELD_LABEL}
            >
              {f.label}
            </label>
            {f.type === "textarea" ? (
              <textarea rows={3} className={TEXTAREA} {...props} />
            ) : (
              <input type={f.type ?? "text"} className={INPUT} {...props} />
            )}
            {f.swatches && (
              <div className="mt-2 flex flex-wrap gap-2">
                {f.swatches.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    title={color}
                    aria-pressed={props.value === color}
                    onClick={() => edit({ ...draft, [f.key]: color })}
                    // --border-2 is the selected outline everywhere else, but
                    // at 14% it disappears against a saturated swatch.
                    className={`h-8 w-8 rounded-lg border-2 transition-colors ${
                      props.value === color ? "border-(--bright-text)" : "border-transparent"
                    }`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
      {error && (
        <div
          role="alert"
          className={ERROR_BANNER}
        >
          {error}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        {/* The counter only appears near the limit. Until then the slot says
            how to get a new line, because Enter saves. */}
        {area && (
          <span
            className={`mr-auto text-[11px] tabular-nums ${
              area.maxLength && areaLength >= area.maxLength
                ? "text-rose-400"
                : "text-(--text-muted)"
            }`}
          >
            {(area.maxLength && counterText(areaLength, area.maxLength)) ||
              "Shift+Enter for a new line"}
          </span>
        )}
        <button onClick={close} className={BTN_SECONDARY}>
          Cancel
        </button>
        <button onClick={() => void save()} disabled={saving} className={danger ? BTN_DANGER : BTN_PRIMARY}>
          {saving ? savingText : saveText}
        </button>
      </div>
    </div>
  );
}
