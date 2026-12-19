import { expect, test } from "bun:test";
import { describe, planSteps, type AssistPerms, type Recommendation } from "./reportAssistant";

const rec = (over: Partial<Recommendation> = {}): Recommendation => ({
  summary: "A new account posted a slur.",
  verdict: "violation",
  action: { kind: "ban", days: 0, reason: "Racial slur on a brand new account", noAppeal: false },
  deleteMessage: true,
  report: "resolve",
  why: ["House rule 1."],
  confidence: "high",
  ...over,
});

const all: AssistPerms = { warn: true, mute: true, ban: true, deleteMessages: true };
const ctx = (perms: AssistPerms = all, otherReportIds: string[] = []) => ({
  username: "newguy22",
  perms,
  otherReportIds,
});

test("describes the suggestion in one line", () => {
  expect(describe(rec())).toBe("Permanent ban · delete message · resolve");
  expect(
    describe(rec({ action: { kind: "timeout", minutes: 60, reason: "x" }, deleteMessage: false })),
  ).toBe("1h timeout · resolve");
  expect(describe(rec({ action: { kind: "none" }, deleteMessage: false, report: "dismiss" }))).toBe(
    "No punishment · dismiss",
  );
  expect(describe(rec({ action: { kind: "ban", days: 7, reason: "x", noAppeal: false } }))).toBe(
    "7-day ban · delete message · resolve",
  );
});

test("lists every step in order, with the reason under the punishment", () => {
  const { steps, notes } = planSteps(rec(), ctx(all, ["r2", "r3"]));
  expect(steps).toEqual([
    { id: "punish", label: "Ban @newguy22 permanently", sub: "Racial slur on a brand new account" },
    { id: "delete", label: "Delete the reported message" },
    { id: "report", label: "Resolve this report" },
    { id: "others", label: "Resolve 2 other pending reports on @newguy22" },
  ]);
  expect(notes).toEqual([]);
});

test("a punishment the mod can't give keeps the report open", () => {
  const { steps, notes } = planSteps(rec(), ctx({ ...all, ban: false }, ["r2"]));
  expect(steps.map((s) => s.id)).toEqual(["delete"]);
  expect(notes).toEqual(["You can't ban members, so the report stays open for someone who can."]);
});

test("without Manage Messages the message stays up, the rest still applies", () => {
  const { steps, notes } = planSteps(rec(), ctx({ ...all, deleteMessages: false }));
  expect(steps.map((s) => s.id)).toEqual(["punish", "report"]);
  expect(notes).toEqual(["You can't delete messages, so the message stays up."]);
});

test("other reports only close alongside a punishment that resolves", () => {
  const dismiss = planSteps(
    rec({ action: { kind: "none" }, deleteMessage: false, report: "dismiss" }),
    ctx(all, ["r2"]),
  );
  expect(dismiss.steps).toEqual([{ id: "report", label: "Dismiss this report" }]);
  const open = planSteps(rec({ verdict: "unclear", action: { kind: "none" }, deleteMessage: false, report: "leave_open" }), ctx());
  expect(open.steps).toEqual([]);
});

test("timeout labels use the short duration", () => {
  const { steps } = planSteps(
    rec({ action: { kind: "timeout", minutes: 1440, reason: "Spam" }, deleteMessage: false }),
    ctx(),
  );
  expect(steps[0]).toEqual({ id: "punish", label: "Time out @newguy22 for 1d", sub: "Spam" });
});
