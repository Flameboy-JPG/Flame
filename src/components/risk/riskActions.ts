import { choiceDialog, confirmDialog, formDialog, promptDialog } from "../../lib/dialog";
import { askBan, offerAltBans, parseBanDays } from "../../lib/modPrompts";

type Headers = Record<string, string>;

/** JSON in and out; throws the server's `{ error }` text. */
export async function riskFetch<T>(
  path: string,
  headers: Headers,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const json = init.body !== undefined;
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: json ? { ...headers, "Content-Type": "application/json" } : headers,
    body: json ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || "Request failed");
  return data as T;
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : "Request failed");

// Each ask-then-post resolves true when it changed something, false when
// cancelled, and throws when the server refused.

export async function askWatch(userId: string, username: string, headers: Headers): Promise<boolean> {
  const values = await formDialog({
    title: `Watch @${username}`,
    message: "Their messages are checked before anyone sees them, and they show in the Watched list.",
    confirmText: "Watch",
    fields: [
      {
        kind: "choice",
        key: "days",
        label: "For",
        defaultValue: "14",
        options: [
          { value: "3", label: "3 days" },
          { value: "7", label: "7 days" },
          { value: "14", label: "14 days" },
          { value: "30", label: "30 days" },
        ],
      },
    ],
  });
  if (!values) return false;
  await riskFetch("/api/mod/watch", headers, { method: "POST", body: { userId, days: Number(values.days) || 14 } });
  return true;
}

export async function askClearWatch(userId: string, username: string, headers: Headers): Promise<boolean> {
  const pick = await choiceDialog({
    title: `Stop watching @${username}?`,
    message: "Their messages go back to the usual checks.",
    options: [
      {
        value: "clear",
        label: "Clear the watch",
        sub: "They are watched again if they link to a banned account later.",
      },
      {
        value: "exempt",
        label: "Clear and stop linking this account",
        sub: "Never watched or device-banned again. For a shared or school device you trust.",
      },
    ],
    confirmText: "Clear watch",
  });
  if (!pick) return false;
  await riskFetch(`/api/mod/watch/${encodeURIComponent(userId)}/clear`, headers, {
    method: "POST",
    body: { exempt: pick.value === "exempt" },
  });
  return true;
}

export async function askUndoAutoban(eventId: number, username: string, headers: Headers): Promise<boolean> {
  const ok = await confirmDialog({
    title: "Undo automatic ban",
    message: `Unbans @${username}, lifts the device bans it placed and stops watching them. They are never watched or device-banned again.`,
    confirmText: "Undo ban",
  });
  if (!ok) return false;
  await riskFetch(`/api/mod/watch/autobans/${eventId}/undo`, headers, { method: "POST", body: {} });
  return true;
}

// The same steps as the member list's Ban: the form, then the offer to ban
// the alts the server names.
export async function askBanUser(
  userId: string,
  username: string,
  owner: boolean,
  headers: Headers,
): Promise<boolean> {
  const ban = await askBan(username, owner);
  if (!ban) return false;
  const data = await riskFetch<{ altSuggestions?: Parameters<typeof offerAltBans>[2] }>("/api/mod/ban", headers, {
    method: "POST",
    body: { userId, days: ban.days, reason: ban.reason, noAppeal: ban.noAppeal || undefined, ...ban.show },
  });
  await offerAltBans(username, ban, data.altSuggestions, headers);
  return true;
}

export async function askAllowAsn(asn: string, headers: Headers): Promise<boolean> {
  const note = await promptDialog({
    title: `Allow ${asn}`,
    message:
      "Signups from this provider stop being refused for its network. For a school or an ISP that was blocked by mistake.",
    placeholder: "Note, e.g. which school (optional)",
    confirmText: "Allow network",
  });
  if (note === null) return false;
  await riskFetch("/api/mod/risk/lists", headers, {
    method: "POST",
    body: { list: "allow", kind: "asn", value: asn, note: note.trim() || undefined },
  });
  return true;
}

const LIST_KINDS: Record<string, string> = {
  did: "Browser id",
  hw: "Hardware id",
  ip: "IP address",
  cidr: "IP range (CIDR)",
  asn: "Provider (ASN)",
};

export const listKindLabel = (kind: string): string => LIST_KINDS[kind] ?? kind;

/** A device ban's length: undefined is permanent, null is not a length. Under
 * a day is refused, because the server counts whole days. */
export function parseDenyDays(text: string): number | undefined | null {
  const days = parseBanDays(text);
  return typeof days === "number" && days < 1 ? null : days;
}

const DENY_LENGTH = {
  kind: "text" as const,
  key: "length",
  label: "Length",
  placeholder: "Permanent",
  hint: "Days, or 2w. At least a day. Leave blank to ban permanently.",
  check: (text: string) => (parseDenyDays(text) === null ? "Try 1, 7 or 2w, or leave blank." : null),
};

/** Bans one device from an account's dossier. `value` is the dossier's ref
 * (or the raw key for an owner); the server matches it against that
 * account's own devices. */
export async function askBanDevice(
  userId: string,
  kind: "did" | "hw",
  value: string,
  headers: Headers,
): Promise<boolean> {
  const values = await formDialog({
    title: kind === "did" ? "Ban this browser" : "Ban this hardware",
    message:
      "Nobody can sign up or chat from it. A hardware id shared by many accounts or a fleet of school laptops is refused.",
    confirmText: "Ban device",
    fields: [{ kind: "text", key: "note", label: "Reason", required: true }, DENY_LENGTH],
  });
  if (!values) return false;
  await riskFetch("/api/mod/risk/lists", headers, {
    method: "POST",
    body: {
      list: "deny",
      kind,
      value,
      userId,
      note: values.note.trim(),
      days: parseDenyDays(values.length ?? "") ?? undefined,
    },
  });
  return true;
}

// `kinds` is what the viewer's tier may add; the server checks it again.
export async function askAddListEntry(list: "allow" | "deny", kinds: string[], headers: Headers): Promise<boolean> {
  if (!kinds.length) return false;
  const values = await formDialog({
    title: list === "deny" ? "Ban a device" : "Allow a network",
    message:
      list === "deny"
        ? "A hardware id shared by many accounts or a fleet of school laptops is refused."
        : "Signups from it stop being refused for their network.",
    confirmText: list === "deny" ? "Ban device" : "Allow",
    fields: [
      {
        kind: "choice",
        key: "kind",
        label: "Kind",
        defaultValue: kinds[0],
        options: kinds.map((k) => ({ value: k, label: listKindLabel(k) })),
      },
      { kind: "text", key: "value", label: "Value", required: true },
      { kind: "text", key: "note", label: list === "deny" ? "Reason" : "Note", placeholder: "Optional" },
      ...(list === "deny" ? [DENY_LENGTH] : []),
    ],
  });
  if (!values) return false;
  await riskFetch("/api/mod/risk/lists", headers, {
    method: "POST",
    body: {
      list,
      kind: values.kind,
      value: values.value.trim(),
      note: values.note?.trim() || undefined,
      days: list === "deny" ? (parseDenyDays(values.length ?? "") ?? undefined) : undefined,
    },
  });
  return true;
}

export async function askRemoveListEntry(
  list: "allow" | "deny",
  id: string | number,
  what: string,
  headers: Headers,
): Promise<boolean> {
  const ok = await confirmDialog({
    title: list === "deny" ? "Lift device ban" : "Remove allow entry",
    message:
      list === "deny"
        ? `Lift the ban on ${what}? Accounts on it can sign up and chat again.`
        : `Remove ${what} from the allow list? Its signups go back to the usual checks.`,
    confirmText: list === "deny" ? "Lift" : "Remove",
    danger: list === "allow",
  });
  if (!ok) return false;
  await riskFetch(`/api/mod/risk/lists/${list}/${encodeURIComponent(String(id))}`, headers, { method: "DELETE" });
  return true;
}
