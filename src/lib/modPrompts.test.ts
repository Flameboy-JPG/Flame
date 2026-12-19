import { beforeEach, expect, mock, test } from "bun:test";
import type { FormField, FormValues } from "./formFields";

type FormOpts = { title?: string; message?: string; confirmText?: string; fields: FormField[] };
type ChecklistOpts = {
  title?: string;
  message?: string;
  options: Array<{ value: string; label: string; sub?: string; checked?: boolean }>;
  confirmText?: string;
};

// Each formDialog call is recorded and answered from this queue; an empty
// queue answers null, which is the dialog being cancelled.
let forms: FormOpts[] = [];
let answers: Array<FormValues | null> = [];
let confirms = 0;
let confirmAnswer = true;
let checklists: ChecklistOpts[] = [];
let picks: Array<string[] | null> = [];

// dialog.tsx draws into a DOM that bun does not have. Module mocks are
// process-wide in bun, which is fine while nothing else under test imports it.
mock.module("./dialog", () => ({
  formDialog: async (opts: FormOpts) => {
    forms.push(opts);
    return answers.shift() ?? null;
  },
  confirmDialog: async () => {
    confirms++;
    return confirmAnswer;
  },
  promptDialog: async () => null,
  checklistDialog: async (opts: ChecklistOpts) => {
    checklists.push(opts);
    return picks.shift() ?? null;
  },
  choiceDialog: async () => null,
}));

const {
  askAction,
  askBan,
  askDisclosure,
  askReason,
  askRename,
  askTimeout,
  banChoice,
  deleteHoursOf,
  disclosureOf,
  offerAltBans,
  parseBanDays,
  parseTimeoutMinutes,
  renameChoice,
  timeoutChoice,
} = await import("./modPrompts");

const ALL = { announce: true, audit: true };
const keys = (form: FormOpts) => form.fields.map((f) => f.key);
const field = (form: FormOpts, key: string) => form.fields.find((f) => f.key === key)!;
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
  forms = [];
  answers = [];
  confirms = 0;
  confirmAnswer = true;
  checklists = [];
  picks = [];
});

test("a ban length is days, a unit, or blank for permanent", () => {
  expect(parseBanDays("")).toBeUndefined();
  expect(parseBanDays("   ")).toBeUndefined();
  expect(parseBanDays("7")).toBe(7);
  expect(parseBanDays("12h")).toBe(0.5);
  expect(parseBanDays("2w")).toBe(14);
  expect(parseBanDays(" 30 days ")).toBe(30);
});

test("a ban length that is not one, is zero, or passes the cap is refused", () => {
  expect(parseBanDays("soon")).toBeNull();
  expect(parseBanDays("-3")).toBeNull();
  expect(parseBanDays("0")).toBeNull();
  expect(parseBanDays("3650")).toBe(3650);
  expect(parseBanDays("3651")).toBeNull();
  expect(parseBanDays("522w")).toBeNull();
});

test("a timeout length is minutes or a unit, never blank or zero", () => {
  expect(parseTimeoutMinutes("10m")).toBe(10);
  expect(parseTimeoutMinutes("45")).toBe(45);
  expect(parseTimeoutMinutes("2h")).toBe(120);
  expect(parseTimeoutMinutes("3d")).toBe(4320);
  expect(parseTimeoutMinutes("")).toBeNull();
  expect(parseTimeoutMinutes("0")).toBeNull();
  expect(parseTimeoutMinutes("later")).toBeNull();
});

test("only an owner's pick can hide an action", () => {
  expect(disclosureOf({})).toEqual(ALL);
  expect(disclosureOf({ show: "all" })).toEqual(ALL);
  expect(disclosureOf({ show: "log" })).toEqual({ announce: false, audit: true });
  expect(disclosureOf({ show: "chat" })).toEqual({ announce: true, audit: false });
  expect(disclosureOf({ show: "none" })).toEqual({ announce: false, audit: false });
  expect(disclosureOf({ show: "nonsense" })).toEqual(ALL);
});

test("a ban form becomes the ban it describes", () => {
  expect(banChoice({ length: "", reason: " spam ", appeal: "allow" })).toEqual({
    days: undefined,
    reason: "spam",
    noAppeal: false,
    show: ALL,
  });
  expect(banChoice({ length: "12h", reason: "alt", appeal: "block", show: "log" })).toEqual({
    days: 0.5,
    reason: "alt",
    noAppeal: true,
    show: { announce: false, audit: true },
  });
});

test("a ban form with a bad length, no reason or no appeal pick is no ban", () => {
  expect(banChoice({ length: "soon", reason: "spam", appeal: "allow" })).toBeNull();
  expect(banChoice({ length: "9999", reason: "spam", appeal: "allow" })).toBeNull();
  expect(banChoice({ length: "7", reason: "   ", appeal: "allow" })).toBeNull();
  expect(banChoice({ length: "7", reason: "spam", appeal: "" })).toBeNull();
  expect(banChoice({ length: "7", reason: "spam" })).toBeNull();
});

test("a timeout form needs a length and a reason", () => {
  expect(timeoutChoice({ length: "2h", reason: " flooding " })).toEqual({
    minutes: 120,
    reason: "flooding",
    show: ALL,
  });
  expect(timeoutChoice({ length: "2h", reason: "x", show: "none" })?.show).toEqual({
    announce: false,
    audit: false,
  });
  expect(timeoutChoice({ length: "", reason: "flooding" })).toBeNull();
  expect(timeoutChoice({ length: "0", reason: "flooding" })).toBeNull();
  expect(timeoutChoice({ length: "2h", reason: "" })).toBeNull();
});

test("the messages row is keep unless it names one of the two windows", () => {
  expect(deleteHoursOf({})).toBeUndefined();
  expect(deleteHoursOf({ delete: "0" })).toBeUndefined();
  expect(deleteHoursOf({ delete: "1" })).toBe(1);
  expect(deleteHoursOf({ delete: "24" })).toBe(24);
  expect(deleteHoursOf({ delete: "48" })).toBeUndefined();
  expect(banChoice({ length: "", reason: "raid", appeal: "allow", delete: "24" })?.deleteHours).toBe(24);
  expect(banChoice({ length: "", reason: "raid", appeal: "allow", delete: "0" })).not.toHaveProperty("deleteHours");
  expect(timeoutChoice({ length: "2h", reason: "spam", delete: "1" })?.deleteHours).toBe(1);
  expect(timeoutChoice({ length: "2h", reason: "spam" })).not.toHaveProperty("deleteHours");
});

test("only staff who may purge get the messages row, and it starts on keep", async () => {
  answers = [{ length: "", reason: "raid", appeal: "allow", delete: "1" }];
  expect((await askBan("bob", false, true))?.deleteHours).toBe(1);
  expect(keys(forms[0])).toEqual(["length", "reason", "appeal", "delete"]);
  const row = field(forms[0], "delete");
  if (row.kind !== "choice") throw new Error("delete should be a choice field");
  expect(row.defaultValue).toBe("0");
  expect(row.options.map((o) => [o.value, o.label])).toEqual([
    ["0", "Keep messages"],
    ["1", "Delete the last hour"],
    ["24", "Delete the last 24 hours"],
  ]);

  await askTimeout("bob", true, true);
  expect(keys(forms[1])).toEqual(["length", "reason", "delete", "show"]);
  await askTimeout("bob", true);
  expect(keys(forms[2])).toEqual(["length", "reason", "show"]);

  answers = [{ reason: "spam", delete: "24" }];
  expect(await askAction({ title: "Timeout", confirmText: "Timeout", owner: false, canDelete: true })).toEqual({
    reason: "spam",
    show: ALL,
    deleteHours: 24,
  });
  expect(keys(forms[3])).toEqual(["reason", "delete"]);
});

test("a rename form needs a known name kind and a new name", () => {
  expect(renameChoice({ kind: "display", value: " Bob " })).toEqual({ kind: "display", value: "Bob" });
  expect(renameChoice({ kind: "username", value: "bob" })).toEqual({ kind: "username", value: "bob" });
  expect(renameChoice({ kind: "", value: "bob" })).toBeNull();
  expect(renameChoice({ kind: "display", value: "  " })).toBeNull();
});

test("askBan is one form, with the disclosure row for owners only", async () => {
  answers = [{ length: "7", reason: "spam", appeal: "block" }];
  expect(await askBan("bob")).toEqual({ days: 7, reason: "spam", noAppeal: true, show: ALL });
  expect(forms).toHaveLength(1);
  expect(keys(forms[0])).toEqual(["length", "reason", "appeal"]);
  expect(forms[0].confirmText).toBe("Ban");

  answers = [{ length: "", reason: "spam", appeal: "allow", show: "none" }];
  expect(await askBan("bob", true)).toEqual({
    days: undefined,
    reason: "spam",
    noAppeal: false,
    show: { announce: false, audit: false },
  });
  expect(keys(forms[1])).toEqual(["length", "reason", "appeal", "show"]);
});

test("the ban form starts on announce and log, and on no appeal pick", async () => {
  await askBan("bob", true);
  expect(field(forms[0], "show").defaultValue).toBe("all");
  expect(field(forms[0], "appeal").defaultValue).toBeUndefined();
  expect(field(forms[0], "reason")).toMatchObject({ kind: "text", required: true });
});

test("the ban form's length check speaks up only for a bad length", async () => {
  await askBan("bob");
  const length = field(forms[0], "length");
  if (length.kind !== "text") throw new Error("length should be a text field");
  expect(length.required).toBeFalsy();
  expect(length.check!("")).toBeNull();
  expect(length.check!("2w")).toBeNull();
  expect(length.check!("soon")).toContain("isn't a length");
  expect(length.check!("4000")).toContain("isn't a length");
});

test("cancelling a form is null all the way out", async () => {
  expect(await askBan("bob", true)).toBeNull();
  expect(await askTimeout("bob", true)).toBeNull();
  expect(await askAction({ title: "Kick bob", confirmText: "Kick", owner: true })).toBeNull();
  expect(await askReason("Kick from chat", "Kick")).toBeNull();
  expect(await askDisclosure({ owner: true, title: "Unban", confirmText: "Unban" })).toBeNull();
  expect(await askRename({ username: "bob", display: "Bob" })).toBeNull();
  expect(forms).toHaveLength(6);
});

test("askTimeout is one form", async () => {
  answers = [{ length: "10m", reason: "spam", show: "log" }];
  expect(await askTimeout("bob", true)).toEqual({
    minutes: 10,
    reason: "spam",
    show: { announce: false, audit: true },
  });
  expect(keys(forms[0])).toEqual(["length", "reason", "show"]);
  const length = field(forms[0], "length");
  if (length.kind !== "text") throw new Error("length should be a text field");
  expect(length.required).toBe(true);
  expect(length.check!("")).toBeNull();
  expect(length.check!("0")).toContain("10m, 2h or 3d");
  expect(length.check!("2h")).toBeNull();

  await askTimeout("bob");
  expect(keys(forms[1])).toEqual(["length", "reason"]);
});

test("askAction asks the reason and an owner's disclosure together", async () => {
  answers = [{ reason: " rude ", show: "chat" }];
  expect(await askAction({ title: "Warn bob", confirmText: "Warn", owner: true })).toEqual({
    reason: "rude",
    show: { announce: true, audit: false },
  });
  expect(keys(forms[0])).toEqual(["reason", "show"]);
  expect(forms[0].confirmText).toBe("Warn");

  answers = [{ reason: "rude" }];
  expect(await askAction({ title: "Warn bob", confirmText: "Warn", owner: false })).toEqual({
    reason: "rude",
    show: ALL,
  });
  expect(keys(forms[1])).toEqual(["reason"]);
});

test("a non-owner's askReason then askDisclosure is one form", async () => {
  answers = [{ reason: "rude" }];
  expect(await askReason("Kick from chat", "Kick")).toBe("rude");
  expect(await askDisclosure({ owner: false, title: "Kick from chat", confirmText: "Kick" })).toEqual(ALL);
  expect(forms).toHaveLength(1);
  expect(keys(forms[0])).toEqual(["reason"]);
  expect(forms[0].confirmText).toBe("Kick");
  expect(confirms).toBe(0);
});

test("an owner's askReason then askDisclosure is one form, and the pick carries over", async () => {
  answers = [{ reason: "rude", show: "none" }];
  expect(await askReason("Kick from chat", "Next")).toBe("rude");
  expect(await askDisclosure({ owner: true, title: "Kick from chat", confirmText: "Kick" })).toEqual({
    announce: false,
    audit: false,
  });
  expect(forms).toHaveLength(1);
  expect(keys(forms[0])).toEqual(["reason", "show"]);
  // "Next" would promise a step that no longer exists.
  expect(forms[0].confirmText).toBe("Confirm");
});

test("a carried pick is used once", async () => {
  answers = [{ reason: "rude", show: "none" }, { show: "log" }];
  await askReason("Kick from chat", "Next");
  await askDisclosure({ owner: true, title: "Kick from chat", confirmText: "Kick" });
  expect(await askDisclosure({ owner: true, title: "Unban", confirmText: "Unban" })).toEqual({
    announce: false,
    audit: true,
  });
  expect(forms).toHaveLength(2);
  expect(keys(forms[1])).toEqual(["show"]);
});

test("a carried pick does not outlive the task it was made in", async () => {
  answers = [{ reason: "rude", show: "none" }, { show: "all" }];
  await askReason("Kick from chat", "Next");
  await nextTask();
  expect(await askDisclosure({ owner: true, title: "Unban", confirmText: "Unban" })).toEqual(ALL);
  expect(forms).toHaveLength(2);
});

test("a carried pick is dropped by a cancelled or a newer askReason", async () => {
  answers = [{ reason: "rude", show: "none" }, null, { show: "all" }];
  await askReason("Kick from chat", "Next");
  expect(await askReason("Warn user", "Next")).toBeNull();
  expect(await askDisclosure({ owner: true, title: "Warn user", confirmText: "Warn" })).toEqual(ALL);
  expect(forms).toHaveLength(3);
});

test("a carried pick never skips a disclosure that has a message to read", async () => {
  answers = [{ reason: "rude", show: "none" }, { show: "all" }];
  await askReason("Kick from chat", "Next");
  expect(
    await askDisclosure({ owner: true, title: "Unban bob?", message: "This lifts their ban.", confirmText: "Unban" }),
  ).toEqual(ALL);
  expect(forms).toHaveLength(2);
  expect(forms[1].message).toBe("This lifts their ban.");
});

test("a non-owner never takes a carried pick", async () => {
  answers = [{ reason: "rude", show: "none" }];
  await askReason("Kick from chat", "Next");
  expect(await askDisclosure({ owner: false, title: "Kick from chat", confirmText: "Kick" })).toEqual(ALL);
});

test("askDisclosure alone: owners get the row, others a confirm only when asked", async () => {
  answers = [{ show: "log" }];
  expect(await askDisclosure({ owner: true, title: "Unban", confirmText: "Unban" })).toEqual({
    announce: false,
    audit: true,
  });
  expect(field(forms[0], "show").defaultValue).toBe("all");

  expect(await askDisclosure({ owner: false, title: "Unban", confirmText: "Unban" })).toEqual(ALL);
  expect(confirms).toBe(0);
  expect(await askDisclosure({ owner: false, title: "Unban?", confirmText: "Unban", confirm: true })).toEqual(ALL);
  expect(confirms).toBe(1);
  confirmAnswer = false;
  expect(await askDisclosure({ owner: false, title: "Unban?", confirmText: "Unban", confirm: true })).toBeNull();
  expect(forms).toHaveLength(1);
});

test("askRename is one form, and picking a name fills in the current one", async () => {
  answers = [{ kind: "username", value: "bobby" }];
  expect(await askRename({ username: "bob", display: "Bob B" })).toEqual({ kind: "username", value: "bobby" });
  expect(forms).toHaveLength(1);
  const kind = field(forms[0], "kind");
  if (kind.kind !== "choice") throw new Error("kind should be a choice field");
  expect(kind.defaultValue).toBeUndefined();
  expect(kind.options.map((o) => [o.value, o.sets])).toEqual([
    ["display", { value: "Bob B" }],
    ["username", { value: "bob" }],
  ]);
  expect(field(forms[0], "value")).toMatchObject({ kind: "text", required: true });
});

const BAN = { days: 7, reason: "spam", noAppeal: false, show: ALL };
const WATCH_LINE =
  "Accounts with a strong link that you don't ban are watched: their messages are checked before anyone sees them.";

async function withBanCalls<T>(run: (calls: Array<{ userId: string; reason: string }>) => Promise<T>) {
  const real = globalThis.fetch;
  const calls: Array<{ userId: string; reason: string }> = [];
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body));
    return { ok: true };
  }) as unknown as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = real;
  }
}

test("offerAltBans asks nothing when the server names no alts", async () => {
  expect(await offerAltBans("bob", BAN, undefined, {})).toEqual([]);
  expect(await offerAltBans("bob", BAN, [], {})).toEqual([]);
  expect(checklists).toHaveLength(0);
});

test("an old server's alts all start ticked, with the display name as the hint", async () => {
  await offerAltBans("bob", BAN, [
    { id: "1", username: "alt1", display: "Alt One" },
    { id: "2", username: "alt2", display: "alt2" },
  ], {});
  expect(checklists).toHaveLength(1);
  expect(checklists[0].options).toEqual([
    { value: "1", label: "@alt1", sub: "Alt One", checked: true },
    { value: "2", label: "@alt2", sub: undefined, checked: true },
  ]);
  expect(checklists[0].message).toContain("share a device and a network");
  expect(checklists[0].message).toContain(WATCH_LINE);
});

test("graded alts tick definitive and strong, leave medium, and show why", async () => {
  await offerAltBans("bob", BAN, [
    { id: "1", username: "a", strength: "definitive", why: ["same browser id"] },
    { id: "2", username: "b", strength: "strong", why: ["same computer", "same network"] },
    { id: "3", username: "c", strength: "medium", why: ["same home network"] },
    { id: "4", username: "d", display: "Dee" },
  ], {});
  expect(checklists[0].options.map((o) => [o.value, o.checked, o.sub])).toEqual([
    ["1", true, "same browser id"],
    ["2", true, "same computer, same network"],
    ["3", false, "same home network"],
    ["4", false, "Dee"],
  ]);
  expect(checklists[0].message).toContain("Strong matches are ticked");
  expect(checklists[0].message).toContain(WATCH_LINE);
});

test("in a graded list only definitive and strong start ticked: a missing or unknown grade is a lead", async () => {
  await offerAltBans("bob", BAN, [
    { id: "1", username: "a", strength: "definitive" },
    { id: "2", username: "b", strength: "strong" },
    { id: "3", username: "c", strength: "medium" },
    { id: "4", username: "d", strength: "weak" as "medium" },
    { id: "5", username: "e", strength: "" as "medium" },
    { id: "6", username: "f" },
  ], {});
  expect(checklists[0].options.map((o) => o.checked)).toEqual([true, true, false, false, false, false]);
});

test("offerAltBans bans only the ticked alts, and none when the dialog is dismissed", async () => {
  const alts = [
    { id: "1", username: "a", strength: "strong" as const, why: ["x"] },
    { id: "3", username: "c", strength: "medium" as const, why: ["y"] },
  ];
  await withBanCalls(async (calls) => {
    picks = [["1"]];
    expect(await offerAltBans("bob", BAN, alts, {})).toEqual(["a"]);
    expect(calls).toEqual([expect.objectContaining({ userId: "1", reason: "Alt of @bob: spam" })]);

    picks = [null];
    expect(await offerAltBans("bob", BAN, alts, {})).toEqual([]);
    picks = [[]];
    expect(await offerAltBans("bob", BAN, alts, {})).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
