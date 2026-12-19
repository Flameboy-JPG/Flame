import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { type FormField, type FormValues, formBlocked, initialValues, pickOption } from "./formFields";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, FIELD_LABEL, INPUT } from "./ui";
import { FERN } from "./brand";

type ConfirmReq = {
  kind: "confirm";
  title?: string;
  message: string;
  confirmText?: string;
  /** null drops the cancel button, for a notice that only needs OK. */
  cancelText?: string | null;
  /** Prevents dismissing via Escape or clicking the backdrop (for mandatory prompts). */
  locked?: boolean;
  danger?: boolean;
  resolve: (v: boolean) => void;
};
type PromptReq = {
  kind: "prompt";
  title?: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmText?: string;
  /** Keeps the confirm button disabled until something non-blank is typed. */
  required?: boolean;
  resolve: (v: string | null) => void;
};
type ChoiceReq = {
  kind: "choice";
  title?: string;
  message?: string;
  options: Array<{ value: string; label: string; sub?: string }>;
  /** Shown under the options; the text is returned alongside the choice. */
  placeholder?: string;
  confirmText?: string;
  /** False hides the free-text note under the options. */
  note?: boolean;
  resolve: (v: { value: string; text: string } | null) => void;
};
type ChecklistReq = {
  kind: "checklist";
  title?: string;
  message?: string;
  options: Array<{ value: string; label: string; sub?: string; checked?: boolean }>;
  confirmText?: string;
  resolve: (v: string[] | null) => void;
};
type FormReq = {
  kind: "form";
  title?: string;
  message?: string;
  fields: FormField[];
  confirmText?: string;
  resolve: (v: FormValues | null) => void;
};
type DialogReq = ConfirmReq | PromptReq | ChoiceReq | ChecklistReq | FormReq;


let listener: ((d: DialogReq) => void) | null = null;
function emit(d: DialogReq) {
  if (!listener) {
    
    if (d.kind === "confirm") d.resolve(window.confirm(d.message));
    else if (d.kind === "prompt") d.resolve(window.prompt(d.message ?? "", d.defaultValue ?? ""));
    else d.resolve(null);
    return;
  }
  listener(d);
}

function dismiss(d: DialogReq) {
  if (d.kind === "confirm") d.resolve(false);
  else d.resolve(null);
}


export function confirmDialog(opts: {
  message: string;
  title?: string;
  confirmText?: string;
  cancelText?: string | null;
  locked?: boolean;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => emit({ kind: "confirm", ...opts, resolve }));
}


export function promptDialog(opts: {
  message?: string;
  title?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmText?: string;
  required?: boolean;
}): Promise<string | null> {
  return new Promise((resolve) => emit({ kind: "prompt", ...opts, resolve }));
}


/** Pick one of a fixed set of options, with an optional free-text note.
 * Resolves null if dismissed. */
export function choiceDialog(opts: {
  title?: string;
  message?: string;
  options: Array<{ value: string; label: string; sub?: string }>;
  placeholder?: string;
  confirmText?: string;
  note?: boolean;
}): Promise<{ value: string; text: string } | null> {
  return new Promise((resolve) => emit({ kind: "choice", ...opts, resolve }));
}


/** Tick any of a fixed set of options. Every option starts ticked unless it
 * says `checked: false`. Resolves the ticked values, or null if dismissed. */
export function checklistDialog(opts: {
  title?: string;
  message?: string;
  options: Array<{ value: string; label: string; sub?: string; checked?: boolean }>;
  confirmText?: string;
}): Promise<string[] | null> {
  return new Promise((resolve) => emit({ kind: "checklist", ...opts, resolve }));
}


/** Several questions in one panel, so cancelling never throws away an
 * earlier answer: text boxes and pick-one rows. Resolves every field's value
 * by key, or null if dismissed. */
export function formDialog(opts: {
  title?: string;
  message?: string;
  fields: FormField[];
  confirmText?: string;
}): Promise<FormValues | null> {
  return new Promise((resolve) => emit({ kind: "form", ...opts, resolve }));
}


export function DialogHost() {
  const [req, setReq] = useState<DialogReq | null>(null);
  const [value, setValue] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [form, setForm] = useState<FormValues>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listener = (d) => {
      setReq(d);
      setValue(d.kind === "prompt" ? (d.defaultValue ?? "") : "");
      setChoice(null);
      setChecked(
        d.kind === "checklist" ? d.options.filter((o) => o.checked !== false).map((o) => o.value) : [],
      );
      setForm(d.kind === "form" ? initialValues(d.fields) : {});
    };
    return () => {
      listener = null;
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    // Focus has to leave whatever opened the dialog, or typing and Enter keep
    // landing there (the chat composer, the button that was just clicked).
    // With no input to take it the panel does, so no button is armed.
    const t = setTimeout(() => {
      // A form's first text box, when it has one.
      const input = req.kind === "prompt" || req.kind === "form" ? inputRef.current : null;
      if (input) input.focus();
      else if (!panelRef.current?.matches(":focus-within")) panelRef.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [req]);

  useEffect(() => {
    if (!req) return;
    // On window: focus can sit outside the dialog (see above, and Tab can
    // leave it), where a handler on the backdrop never hears the key. Capture
    // phase and stopped here, so Escape closes this dialog and not the modal
    // it was opened over; those listen in the bubble phase.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (req.kind === "confirm" && req.locked) return;
      dismiss(req);
      setReq(null);
    };
    window.addEventListener("keydown", onKey, true);
    // Chat's type-to-focus and the panic key stand down while this is set.
    // Settings raises the same flag, so only clear it if this dialog set it.
    const raised = document.body.dataset.cherriModalOpen !== "true";
    if (raised) document.body.dataset.cherriModalOpen = "true";
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (raised) delete document.body.dataset.cherriModalOpen;
    };
  }, [req]);

  const finish = (result: boolean | string | null) => {
    if (!req) return;
    if (req.kind === "checklist") req.resolve(result === null ? null : checked);
    else if (req.kind === "form") req.resolve(result === null ? null : form);
    else if (req.kind === "confirm") (req.resolve as (v: boolean) => void)(!!result);
    else if (req.kind === "choice") {
      (req.resolve as ChoiceReq["resolve"])(
        result === null ? null : { value: String(result), text: value.trim() },
      );
    } else (req.resolve as (v: string | null) => void)(result as string | null);
    setReq(null);
  };

  const cancel = () => {
    if (req?.kind === "confirm" && req.locked) return;
    finish(req?.kind === "confirm" ? false : null);
  };
  const accept = () => {
    if (req?.kind === "choice") {
      // Nothing selected yet — the confirm button is disabled in that state,
      // but Enter can still reach here.
      if (!choice) return;
      finish(choice);
      return;
    }
    // Same for a required prompt left blank.
    if (req?.kind === "prompt" && req.required && !value.trim()) return;
    if (req?.kind === "form" && formBlocked(req.fields, form)) return;
    finish(req?.kind === "confirm" ? true : value);
  };
  const blocked =
    (req?.kind === "choice" && !choice) ||
    (req?.kind === "checklist" && checked.length === 0) ||
    (req?.kind === "prompt" && !!req.required && !value.trim()) ||
    (req?.kind === "form" && formBlocked(req.fields, form));

  return (
    <AnimatePresence>
      {req && (
        <motion.div
          className={
            FERN
              ? "fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm"
              : "fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          }
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={cancel}
          // Keys typed in the dialog stop here: Music's shortcuts listen on
          // window and would take Space or a letter from a focused button.
          onKeyDown={(e) => e.stopPropagation()}
        >
          <motion.div
            ref={panelRef}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className={
              FERN
                ? "max-h-full w-full max-w-sm overflow-y-auto rounded-4xl border border-(--border-4) bg-(--bg) p-6 shadow-[0_14px_32px_rgb(0_0_0/0.4)] outline-none"
                : "max-h-full w-80 max-w-full overflow-y-auto rounded-2xl border border-(--border-4) bg-(--bg-1) p-4 shadow-2xl outline-none"
            }
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 10 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
          >
            {req.title && (
              <h2
                className={
                  FERN
                    ? "mb-1.5 text-base font-semibold tracking-tight text-(--bright-text)"
                    : "mb-1 text-base font-semibold text-(--bright-text)"
                }
              >
                {req.title}
              </h2>
            )}
            {req.message && (
              <p
                className={
                  FERN ? "whitespace-pre-line text-[13px] text-(--text)" : "whitespace-pre-line text-sm text-(--text-muted)"
                }
              >
                {req.message}
              </p>
            )}

            {req.kind === "prompt" && (
              <input
                ref={inputRef}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") accept();
                }}
                placeholder={req.placeholder}
                className={
                  FERN
                    ? `mt-3 ${INPUT}`
                    : "mt-3 h-10 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
                }
              />
            )}

            {req.kind === "choice" && (
              <div className="mt-3 flex flex-col gap-1">
                {req.options.map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => setChoice(opt.value)}
                    className={
                      FERN
                        ? `rounded-3xl px-4 py-2 text-left text-[13px] transition-[background-color,color,scale] active:scale-[0.98] ${
                            choice === opt.value
                              ? "bg-(--accent) text-black"
                              : "bg-(--bg-2) text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                          }`
                        : `rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                            choice === opt.value
                              ? "border-(--accent) bg-(--accent)/10 text-(--bright-text)"
                              : "border-(--border-4) bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
                          }`
                    }
                  >
                    <div className="font-medium">{opt.label}</div>
                    {opt.sub && (
                      // Fern dims the row's own colour: the picked row is an
                      // accent fill, where the muted token cannot be read.
                      <div className={FERN ? "text-xs opacity-60" : "text-xs text-(--text-muted)"}>{opt.sub}</div>
                    )}
                  </button>
                ))}
                {req.note !== false && (
                  <input
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") accept();
                    }}
                    placeholder={req.placeholder ?? "Anything else we should know? (optional)"}
                    className={
                      FERN
                        ? `mt-2 ${INPUT}`
                        : "mt-2 h-10 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
                    }
                  />
                )}
              </div>
            )}

            {req.kind === "checklist" && (
              <div className="mt-3 flex flex-col gap-1">
                {req.options.map((opt) => {
                  const on = checked.includes(opt.value);
                  return (
                    <label
                      key={opt.value}
                      // Fern ticks with a tint, not the accent fill of a
                      // picked choice: the checkbox is the accent colour and
                      // would disappear into it.
                      className={
                        FERN
                          ? `flex cursor-pointer items-center gap-2.5 rounded-3xl px-4 py-2 text-left text-[13px] transition-colors ${
                              on
                                ? "bg-(--accent)/15 text-(--bright-text)"
                                : "bg-(--bg-2) text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                            }`
                          : `flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                              on
                                ? "border-(--accent) bg-(--accent)/10 text-(--bright-text)"
                                : "border-(--border-4) bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
                            }`
                      }
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          setChecked((cur) =>
                            on ? cur.filter((v) => v !== opt.value) : [...cur, opt.value],
                          )
                        }
                        className="accent-(--accent)"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">{opt.label}</span>
                        {opt.sub && (
                          <span className="block text-xs text-(--text-muted)">{opt.sub}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            {req.kind === "form" && (
              <div className="mt-3 flex flex-col gap-3">
                {req.fields.map((f, i) => {
                  const current = form[f.key] ?? "";
                  const label = (
                    <span className={FIELD_LABEL}>
                      {f.label}
                    </span>
                  );
                  if (f.kind === "choice") {
                    const sub = f.options.find((o) => o.value === current)?.sub;
                    return (
                      <div key={f.key} role="group" aria-label={f.label}>
                        {label}
                        <div className="flex flex-wrap gap-1">
                          {f.options.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={current === opt.value}
                              onClick={() => setForm((cur) => pickOption(cur, f.key, opt))}
                              className={
                                FERN
                                  ? `rounded-chip px-3 py-1.5 text-xs font-medium transition-[background-color,color,scale] active:scale-95 ${
                                      current === opt.value
                                        ? "bg-(--accent) text-black"
                                        : "bg-(--bg-2) text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                                    }`
                                  : `rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                                      current === opt.value
                                        ? "border-(--accent) bg-(--accent)/10 text-(--bright-text)"
                                        : "border-(--border-4) bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
                                    }`
                              }
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {sub && (
                          <p className={FERN ? "mt-1 px-1 text-xs text-(--text-muted)" : "mt-1 text-xs text-(--text-muted)"}>
                            {sub}
                          </p>
                        )}
                      </div>
                    );
                  }
                  const problem = f.check?.(current) ?? null;
                  return (
                    <label key={f.key} className="block">
                      {label}
                      <input
                        ref={i === req.fields.findIndex((x) => x.kind === "text") ? inputRef : undefined}
                        value={current}
                        onChange={(e) => setForm((cur) => ({ ...cur, [f.key]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") accept();
                        }}
                        placeholder={f.placeholder}
                        aria-invalid={!!problem}
                        className={
                          FERN
                            ? INPUT
                            : "h-10 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none focus:border-(--accent)"
                        }
                      />
                      {(problem ?? f.hint) && (
                        <span
                          className={`${FERN ? "mt-1 block px-1 text-xs" : "mt-1 block text-xs"} ${
                            problem ? "text-rose-400" : "text-(--text-muted)"
                          }`}
                        >
                          {problem ?? f.hint}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}

            <div className={FERN ? "mt-5 flex justify-end gap-2" : "mt-4 flex justify-end gap-2"}>
              {!(req.kind === "confirm" && req.cancelText === null) && (
                <button
                  onClick={cancel}
                  className={
                    FERN
                      ? BTN_SECONDARY
                      : "rounded-lg bg-(--bg-3) px-3 py-2 text-sm font-medium text-(--text-muted) hover:text-(--bright-text)"
                  }
                >
                  {req.kind === "confirm" ? (req.cancelText ?? "Cancel") : "Cancel"}
                </button>
              )}
              <button
                onClick={accept}
                // So Enter confirms. Danger confirms stay unfocused (the panel
                // holds focus instead) so Enter can't delete things.
                autoFocus={req.kind === "confirm" && !req.danger}
                disabled={blocked}
                className={
                  FERN
                    ? req.kind === "confirm" && req.danger
                      ? BTN_DANGER
                      : BTN_PRIMARY
                    : `rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-40 ${
                        req.kind === "confirm" && req.danger
                          ? "bg-rose-500 text-white hover:bg-rose-600"
                          : "bg-(--accent) text-black hover:brightness-110"
                      }`
                }
              >
                {req.confirmText ?? (req.kind === "confirm" ? "Confirm" : "OK")}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
