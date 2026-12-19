import { expect, test } from "bun:test";
import { type FormField, formBlocked, initialValues, pickOption } from "./formFields";

const fields: FormField[] = [
  { kind: "text", key: "length", label: "Length", check: (v) => (v === "bad" ? "Not a length" : null) },
  { kind: "text", key: "reason", label: "Reason", required: true },
  {
    kind: "choice",
    key: "appeal",
    label: "Appeal",
    options: [
      { value: "allow", label: "Allow" },
      { value: "block", label: "Block" },
    ],
  },
  {
    kind: "choice",
    key: "show",
    label: "Show",
    defaultValue: "all",
    options: [
      { value: "all", label: "All" },
      { value: "none", label: "None" },
    ],
  },
];

test("starts from each field's default, blank without one", () => {
  expect(initialValues(fields)).toEqual({ length: "", reason: "", appeal: "", show: "all" });
  expect(initialValues([{ kind: "text", key: "name", label: "Name", defaultValue: "bob" }])).toEqual({
    name: "bob",
  });
});

test("stays blocked until the required text and every pick are filled in", () => {
  const start = initialValues(fields);
  expect(formBlocked(fields, start)).toBe(true);
  expect(formBlocked(fields, { ...start, reason: "spam" })).toBe(true);
  expect(formBlocked(fields, { ...start, appeal: "allow" })).toBe(true);
  expect(formBlocked(fields, { ...start, reason: "   ", appeal: "allow" })).toBe(true);
  expect(formBlocked(fields, { ...start, reason: "spam", appeal: "allow" })).toBe(false);
});

test("a failed check blocks, even on a field that may be blank", () => {
  const ok = { ...initialValues(fields), reason: "spam", appeal: "block" };
  expect(formBlocked(fields, { ...ok, length: "bad" })).toBe(true);
  expect(formBlocked(fields, { ...ok, length: "7" })).toBe(false);
});

test("a pick has to be one of the options", () => {
  const ok = { ...initialValues(fields), reason: "spam", appeal: "allow" };
  expect(formBlocked(fields, { ...ok, show: "everyone" })).toBe(true);
  expect(formBlocked(fields, {})).toBe(true);
});

test("picking an option can fill in other fields", () => {
  const values = { kind: "", value: "typed" };
  expect(pickOption(values, "kind", { value: "display", label: "Display", sets: { value: "Bob" } })).toEqual({
    kind: "display",
    value: "Bob",
  });
  expect(pickOption(values, "kind", { value: "username", label: "Username" })).toEqual({
    kind: "username",
    value: "typed",
  });
});
