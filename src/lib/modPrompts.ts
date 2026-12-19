import { checklistDialog, confirmDialog, formDialog, promptDialog } from "./dialog";
import { parseDurationMinutes } from "./duration";
import type { FormField, FormValues } from "./formFields";

// Owners may leave an action out of the chat notice or the audit log.
export type Disclosure = { announce: boolean; audit: boolean };

const DISCLOSURES: Record<string, Disclosure> = {
  all: { announce: true, audit: true },
  log: { announce: false, audit: true },
  chat: { announce: true, audit: false },
  none: { announce: false, audit: false },
};

// Every moderation action carries a reason: the confirm button stays greyed
// out until one is typed.
const REASON_FIELD: FormField = {
  kind: "text",
  key: "reason",
  label: "Reason",
  placeholder: "What happened?",
  required: true,
};

// Starts on what everyone else's actions get, so an owner who reads nothing
// and confirms has hidden nothing.
const SHOW_FIELD: FormField = {
  kind: "choice",
  key: "show",
  label: "Where it shows up",
  defaultValue: "all",
  options: [
    { value: "all", label: "Announce and log", sub: "CherriBot posts it in chat, and it goes in the audit log." },
    { value: "log", label: "Audit log only", sub: "No chat notice." },
    { value: "chat", label: "Announce only", sub: "Nothing in the audit log." },
    { value: "none", label: "Silent", sub: "No chat notice, nothing in the audit log." },
  ],
};

// Nobody but an owner is asked: the server ignores the choice for them.
const showField = (owner: boolean): FormField[] => (owner ? [SHOW_FIELD] : []);

// Starts on keeping them: a delete is for the burst that earned the action,
// and a wrong timeout must not cost someone their messages.
const DELETE_FIELD: FormField = {
  kind: "choice",
  key: "delete",
  label: "Their messages",
  defaultValue: "0",
  options: [
    { value: "0", label: "Keep messages" },
    { value: "1", label: "Delete the last hour", sub: "From channels, not DMs. Kept in the chat log." },
    { value: "24", label: "Delete the last 24 hours", sub: "From channels, not DMs. Kept in the chat log." },
  ],
};

// Only for staff who may purge: the server refuses the delete for anyone else.
const deleteField = (canDelete: boolean): FormField[] => (canDelete ? [DELETE_FIELD] : []);

/** The window a form's "their messages" row picked, in hours, or undefined
 * to keep them. Mirrors DELETE_WINDOW_HOURS in server/lib/modActions.ts. */
export function deleteHoursOf(values: FormValues): 1 | 24 | undefined {
  return values.delete === "1" ? 1 : values.delete === "24" ? 24 : undefined;
}

/** What a form's "where it shows up" row says. Announce and log when the row
 * was not there (not an owner) or holds anything unexpected. */
export function disclosureOf(values: FormValues): Disclosure {
  return DISCLOSURES[values.show] ?? DISCLOSURES.all;
}

// The reason and, for an owner, where it shows up, as one form. Null when
// cancelled.
export async function askAction(opts: {
  title: string;
  confirmText: string;
  owner: boolean;
  /** Adds the "their messages" row, for a timeout by staff who may purge. */
  canDelete?: boolean;
}): Promise<{ reason: string; show: Disclosure; deleteHours?: 1 | 24 } | null> {
  const values = await formDialog({
    title: opts.title,
    confirmText: opts.confirmText,
    fields: [REASON_FIELD, ...deleteField(!!opts.canDelete), ...showField(opts.owner)],
  });
  const reason = values?.reason?.trim();
  const deleteHours = values ? deleteHoursOf(values) : undefined;
  return values && reason ? { reason, show: disclosureOf(values), ...(deleteHours && { deleteHours }) } : null;
}

// Chat asks for the reason and then, in a second call, where an owner wants
// it shown. Both are one form now, so askReason holds the second answer here
// for the askDisclosure that follows. It is dropped when the current task
// ends: a caller that never asks must not leave a pick behind for a later,
// unrelated action to take without showing anything.
let carried: { show: Disclosure } | null = null;

// Null when cancelled.
export async function askReason(title: string, confirmText: string): Promise<string | null> {
  carried = null;
  // "Next" is how a caller says the owner's disclosure step comes after this
  // one. The form is the last step now, and the verb is not known here.
  const owner = confirmText === "Next";
  const out = await askAction({ title, confirmText: owner ? "Confirm" : confirmText, owner });
  if (!out) return null;
  if (owner) {
    const held = { show: out.show };
    carried = held;
    setTimeout(() => {
      if (carried === held) carried = null;
    }, 0);
  }
  return out.reason;
}

// Where an owner wants a mod action shown. Nobody else is asked: the server
// ignores the choice for them. `confirm` is the yes/no a non-owner sees
// instead, for actions that already asked one.
// Null when cancelled.
export async function askDisclosure(opts: {
  owner: boolean;
  title: string;
  confirmText: string;
  message?: string;
  confirm?: boolean;
  danger?: boolean;
}): Promise<Disclosure | null> {
  const { owner, title, confirmText, message, confirm, danger } = opts;
  const held = carried;
  carried = null;
  if (!owner) {
    if (confirm && !(await confirmDialog({ title, message: message ?? "", confirmText, danger })))
      return null;
    return DISCLOSURES.all;
  }
  // A message is something to read before confirming, so it is always shown.
  if (held && !message) return held.show;
  const values = await formDialog({ title, message, confirmText, fields: [SHOW_FIELD] });
  return values ? disclosureOf(values) : null;
}

export interface BanChoice {
  /** Undefined is permanent. */
  days?: number;
  reason: string;
  noAppeal: boolean;
  show?: Disclosure;
  /** Hours of their channel messages to delete with the ban; undefined keeps them. */
  deleteHours?: 1 | 24;
}

// Mirrors the server's cap on ban length.
const MAX_BAN_DAYS = 3650;

/** A typed ban length in days: undefined for blank (permanent), null when it
 * is not a length, is zero, or runs past the cap. A bare number is days. */
export function parseBanDays(text: string): number | undefined | null {
  if (!text.trim()) return undefined;
  const mins = parseDurationMinutes(text, "d");
  return mins && mins / 1440 <= MAX_BAN_DAYS ? mins / 1440 : null;
}

const banLengthProblem = (text: string) =>
  parseBanDays(text) === null
    ? `"${text.trim()}" isn't a length. Try 7, 12h or 2w, or leave blank for permanent.`
    : null;

/** The ban a filled-in form describes. Null when it should not have been
 * submitted: a bad length, no reason, or no appeal pick. */
export function banChoice(values: FormValues): BanChoice | null {
  const days = parseBanDays(values.length ?? "");
  const reason = (values.reason ?? "").trim();
  if (days === null || !reason || (values.appeal !== "allow" && values.appeal !== "block")) return null;
  const deleteHours = deleteHoursOf(values);
  return {
    days,
    reason,
    noAppeal: values.appeal === "block",
    show: disclosureOf(values),
    ...(deleteHours && { deleteHours }),
  };
}

// Length, reason, whether they may appeal and (owners only) where it shows
// up, in one form. Null when cancelled.
export async function askBan(username: string, owner = false, canDelete = false): Promise<BanChoice | null> {
  const values = await formDialog({
    title: `Ban ${username}`,
    // The device only follows once most accounts on it are banned, which a first
    // ban never meets; saying so keeps staff from assuming the device is gone.
    message:
      "Bans the account. Their device is banned too only once most accounts on it are; use Hardware ban on their profile for that.",
    confirmText: "Ban",
    fields: [
      {
        kind: "text",
        key: "length",
        label: "Length",
        placeholder: "Permanent",
        hint: "Days, or 12h / 2w. Leave blank to ban permanently.",
        check: banLengthProblem,
      },
      REASON_FIELD,
      {
        // No option to start on: whether they may appeal stays a decision
        // staff make each time, as it was when it had a dialog to itself.
        kind: "choice",
        key: "appeal",
        label: "Appeal",
        options: [
          { value: "allow", label: "Allow appeal", sub: "They can ask staff to lift this ban from the ban screen." },
          { value: "block", label: "No appeal", sub: "The ban screen hides the appeal form." },
        ],
      },
      ...deleteField(canDelete),
      ...showField(owner),
    ],
  });
  return values ? banChoice(values) : null;
}

// How long a hardware ban lasts. Same grammar as askBan's length step, which
// is what staff already know: days, or 12h / 2w, blank for permanent. Returns
// undefined for permanent and null when they cancel.
export async function askHwBanDays(username: string): Promise<number | undefined | null> {
  let hint = "How long the device stays banned. Days, or 12h / 2w. Leave blank to ban it permanently.";
  for (;;) {
    const length = await promptDialog({
      title: `Ban @${username}'s device`,
      message: hint,
      placeholder: "Permanent",
      confirmText: "Next",
    });
    if (length === null) return null;
    const days = parseBanDays(length);
    if (days !== null) return days;
    hint = banLengthProblem(length)!;
  }
}

export interface TimeoutChoice {
  minutes: number;
  reason: string;
  show: Disclosure;
  deleteHours?: 1 | 24;
}

/** Minutes for a typed timeout length, null when it is not one. A bare number
 * is minutes. Zero is not a length: lifting a timeout is its own action. */
export function parseTimeoutMinutes(text: string): number | null {
  return parseDurationMinutes(text) || null;
}

/** The timeout a filled-in form describes, or null when it should not have
 * been submitted. */
export function timeoutChoice(values: FormValues): TimeoutChoice | null {
  const minutes = parseTimeoutMinutes(values.length ?? "");
  const reason = (values.reason ?? "").trim();
  const deleteHours = deleteHoursOf(values);
  return minutes && reason ? { minutes, reason, show: disclosureOf(values), ...(deleteHours && { deleteHours }) } : null;
}

// Length, reason and (owners only) where it shows up, in one form. Null when
// cancelled.
export async function askTimeout(username: string, owner = false, canDelete = false): Promise<TimeoutChoice | null> {
  const values = await formDialog({
    title: `Timeout ${username}`,
    confirmText: "Timeout",
    fields: [
      {
        kind: "text",
        key: "length",
        label: "Length",
        placeholder: "10m, 2h, 3d",
        required: true,
        check: (text) =>
          text.trim() && parseTimeoutMinutes(text) === null
            ? "Timeout length looks like 10m, 2h or 3d."
            : null,
      },
      REASON_FIELD,
      ...deleteField(canDelete),
      ...showField(owner),
    ],
  });
  return values ? timeoutChoice(values) : null;
}

export interface VcMuteChoice {
  /** Undefined is permanent. */
  minutes?: number;
  reason: string;
}

// Mirrors MAX_VC_MUTE_MINUTES in server/lib/voiceMute.ts.
const MAX_VC_MUTE_MINUTES = 60 * 24 * 365;

// A VC mute is also a chat timeout and an infraction, so it takes a length
// and a reason like one. Blank length is permanent.
export async function askVcMute(username: string): Promise<VcMuteChoice | null> {
  let hint =
    "Takes their microphone and their chat together, and counts as an infraction. 30m, 12h, 2w. Leave blank for permanent.";
  let minutes: number | undefined;
  for (;;) {
    const length = await promptDialog({
      title: `VC mute ${username}`,
      message: hint,
      placeholder: "Permanent",
      confirmText: "Next",
    });
    if (length === null) return null;
    if (!length.trim()) {
      minutes = undefined;
      break;
    }
    const mins = parseDurationMinutes(length, "m");
    if (mins && mins <= MAX_VC_MUTE_MINUTES) {
      minutes = mins;
      break;
    }
    hint = `"${length.trim()}" isn't a length. Try 30m, 12h or 2w, or leave blank for permanent.`;
  }
  const reason = await askReason(`VC mute ${username}`, "Mute");
  if (!reason) return null;
  return { minutes, reason };
}

export interface AltSuggestion {
  id: string;
  username: string;
  display?: string | null;
  /** How firmly the server links it. A server that doesn't grade sends none. */
  strength?: "definitive" | "strong" | "medium";
  why?: string[];
}

// After a ban, the server names accounts linked to the one banned. Staff tick
// which to ban the same way; nothing is banned without that click. Only a
// definitive or strong link starts ticked (or every one, from a server too old
// to grade them). Anything else is a lead, and banning on a lead is the false
// positive, so a missing or unknown grade in a graded list starts unticked too.
// Resolves the usernames that were banned.
const PRE_TICKED = new Set(["definitive", "strong"]);

export async function offerAltBans(
  main: string,
  ban: BanChoice,
  suggestions: AltSuggestion[] | undefined,
  headers: Record<string, string>,
  room?: string | null,
  /** Carries the report assistant's audit label onto the alt bans too. */
  via?: string,
): Promise<string[]> {
  if (!suggestions?.length) return [];
  const graded = suggestions.some((s) => s.strength);
  const picked = await checklistDialog({
    title: `Also ban likely alts of @${main}?`,
    message:
      (graded
        ? "These accounts are linked to them. Strong matches are ticked. The ban is the same length."
        : "These accounts share a device and a network with them. The ban is the same length.") +
      "\nAccounts with a strong link that you don't ban are watched: their messages are checked before anyone sees them.",
    options: suggestions.map((s) => ({
      value: s.id,
      label: `@${s.username}`,
      sub: s.why?.length
        ? s.why.join(", ")
        : s.display && s.display !== s.username
          ? s.display
          : undefined,
      checked: !graded || PRE_TICKED.has(s.strength ?? ""),
    })),
    confirmText: "Ban selected",
  });
  if (!picked?.length) return [];
  const banned: string[] = [];
  for (const id of picked) {
    const res = await fetch("/api/mod/ban", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: id,
        days: ban.days,
        reason: `Alt of @${main}: ${ban.reason}`,
        noAppeal: ban.noAppeal,
        room,
        ...ban.show,
        ...(via ? { via } : {}),
      }),
    }).catch(() => null);
    const alt = suggestions.find((s) => s.id === id);
    if (res?.ok && alt) banned.push(alt.username);
  }
  return banned;
}

export interface RenameChoice {
  kind: "username" | "display";
  value: string;
}

/** The rename a filled-in form describes, or null when it should not have
 * been submitted. */
export function renameChoice(values: FormValues): RenameChoice | null {
  const value = (values.value ?? "").trim();
  if (!value || (values.kind !== "username" && values.kind !== "display")) return null;
  return { kind: values.kind, value };
}

// Staff pick which name to force-change and type the new one in the same
// form. Picking fills the box with the current name, so a small fix is a
// small edit.
export async function askRename(user: {
  username: string;
  display: string;
}): Promise<RenameChoice | null> {
  const values = await formDialog({
    title: `Rename ${user.username}`,
    confirmText: "Rename",
    fields: [
      {
        kind: "choice",
        key: "kind",
        label: "Which name",
        options: [
          {
            value: "display",
            label: "Display name",
            sub: "Up to 32 characters.",
            sets: { value: user.display },
          },
          {
            value: "username",
            label: "@ username",
            sub: "Letters, numbers and underscores, up to 24.",
            sets: { value: user.username },
          },
        ],
      },
      { kind: "text", key: "value", label: "New name", required: true },
    ],
  });
  return values ? renameChoice(values) : null;
}
