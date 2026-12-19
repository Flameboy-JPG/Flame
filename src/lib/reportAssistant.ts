import { formatMinutes } from "./duration";

// Mirrors server/lib/reportAssistant.ts. The server has already validated the
// suggestion; this only turns it into words and a list of steps.

export type AssistAction =
  | { kind: "none" }
  | { kind: "warn"; reason: string }
  | { kind: "timeout"; minutes: number; reason: string }
  | { kind: "ban"; days: number; reason: string; noAppeal: boolean };

export interface Recommendation {
  summary: string;
  verdict: "violation" | "no_violation" | "unclear";
  action: AssistAction;
  deleteMessage: boolean;
  report: "resolve" | "dismiss" | "leave_open";
  why: string[];
  confidence: "low" | "medium" | "high";
}

export type Assistant =
  | { status: "ready"; rec: Recommendation; model: string; otherReportIds: string[]; at: string }
  | { status: "failed"; at: string }
  | { status: "skipped"; reason: "dm" | "nothing_to_judge" | "disabled" };

export interface AssistPerms {
  warn: boolean;
  mute: boolean;
  ban: boolean;
  deleteMessages: boolean;
}

export type StepId = "punish" | "delete" | "report" | "others";

export interface Step {
  id: StepId;
  label: string;
  sub?: string;
}

const banLength = (days: number) => (days > 0 ? `for ${days} day${days === 1 ? "" : "s"}` : "permanently");

/** The one-line summary on the card: "Permanent ban · delete message · resolve". */
export function describe(rec: Recommendation): string {
  const a = rec.action;
  const parts = [
    a.kind === "none"
      ? "No punishment"
      : a.kind === "warn"
        ? "Warn"
        : a.kind === "timeout"
          ? `${formatMinutes(a.minutes)} timeout`
          : a.days > 0
            ? `${a.days}-day ban`
            : "Permanent ban",
  ];
  if (rec.deleteMessage) parts.push("delete message");
  parts.push(rec.report === "leave_open" ? "leave open" : rec.report);
  return parts.join(" · ");
}

function punishStep(a: Exclude<AssistAction, { kind: "none" }>, username: string): Step {
  const label =
    a.kind === "warn"
      ? `Warn @${username}`
      : a.kind === "timeout"
        ? `Time out @${username} for ${formatMinutes(a.minutes)}`
        : `Ban @${username} ${banLength(a.days)}${a.noAppeal ? ", no appeal" : ""}`;
  return { id: "punish", label, sub: a.reason };
}

const VERB = { warn: "warn", timeout: "time out", ban: "ban" } as const;

/**
 * What Apply would do for this staff member, in order. A punishment they
 * can't give is left out and so is closing the report: it stays open for
 * someone who can. `notes` says what was left out and why.
 */
export function planSteps(
  rec: Recommendation,
  ctx: { username: string; perms: AssistPerms; otherReportIds: string[] },
): { steps: Step[]; notes: string[] } {
  const steps: Step[] = [];
  const notes: string[] = [];
  const a = rec.action;
  let blocked = false;
  if (a.kind !== "none") {
    const allowed =
      a.kind === "warn" ? ctx.perms.warn : a.kind === "timeout" ? ctx.perms.mute : ctx.perms.ban;
    if (allowed) steps.push(punishStep(a, ctx.username));
    else {
      blocked = true;
      notes.push(`You can't ${VERB[a.kind]} members, so the report stays open for someone who can.`);
    }
  }
  if (rec.deleteMessage) {
    if (ctx.perms.deleteMessages) steps.push({ id: "delete", label: "Delete the reported message" });
    else notes.push("You can't delete messages, so the message stays up.");
  }
  if (!blocked && rec.report !== "leave_open") {
    steps.push({
      id: "report",
      label: rec.report === "resolve" ? "Resolve this report" : "Dismiss this report",
    });
    const n = ctx.otherReportIds.length;
    if (n && rec.report === "resolve" && a.kind !== "none")
      steps.push({
        id: "others",
        label: `Resolve ${n} other pending report${n === 1 ? "" : "s"} on @${ctx.username}`,
      });
  }
  return { steps, notes };
}
