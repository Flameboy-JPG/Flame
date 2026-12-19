// The fields of a formDialog and the checks that gate its confirm button.
// Apart from dialog.tsx so they can be tested: that file needs a DOM.

export interface FormOption {
  value: string;
  label: string;
  /** Shown under the row while this option is the picked one. */
  sub?: string;
  /** Other fields this pick fills in, by key. */
  sets?: Record<string, string>;
}

export type FormField =
  | {
      kind: "text";
      key: string;
      label: string;
      placeholder?: string;
      defaultValue?: string;
      hint?: string;
      /** Keeps the confirm button disabled until something non-blank is typed. */
      required?: boolean;
      /** What is wrong with the text, shown under the box, or null when it is fine. */
      check?: (value: string) => string | null;
    }
  | {
      kind: "choice";
      key: string;
      label: string;
      options: FormOption[];
      /** The option picked to start with. Without one the form waits for a pick. */
      defaultValue?: string;
    };

export type FormValues = Record<string, string>;

export function initialValues(fields: FormField[]): FormValues {
  return Object.fromEntries(fields.map((f) => [f.key, f.defaultValue ?? ""]));
}

export function pickOption(values: FormValues, key: string, option: FormOption): FormValues {
  return { ...values, [key]: option.value, ...option.sets };
}

/** True while the form can't be submitted: a required box is blank, a text
 * fails its check, or a pick-one row has nothing picked. */
export function formBlocked(fields: FormField[], values: FormValues): boolean {
  return fields.some((f) => {
    const value = values[f.key] ?? "";
    if (f.kind === "choice") return !f.options.some((o) => o.value === value);
    return (!!f.required && !value.trim()) || !!f.check?.(value);
  });
}
