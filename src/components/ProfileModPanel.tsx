import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  Ban,
  CircleUser,
  Clock,
  Eye,
  EyeOff,
  Fingerprint,
  ImageOff,
  MessageSquare,
  MessageSquareOff,
  ImagePlus,
  KeyRound,
  Megaphone,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  RotateCcw,
  Shield,
  ShieldCheck,
  UserX,
  X,
} from "lucide-react";
import { BADGE_ICON_OPTIONS, readableTextColor } from "./Badges";
import AltAccounts from "./AltAccounts";
import { ActivityButton, SeenLine, type Seen } from "./UserActivityLog";
import {
  describeBanUntil,
  describeTimeoutUntil,
  formatMinutes,
  isPermanentBan,
  parseDurationMinutes,
} from "../lib/duration";
import { PERMISSIONS, can } from "../lib/permissions";
import { BTN_ICON } from "../lib/ui";
import { choiceDialog, confirmDialog, promptDialog } from "../lib/dialog";
import { appUrl } from "../lib/assetUrl";
import { openViewAs } from "../lib/viewAs";
import {
  type BanChoice,
  type Disclosure,
  askAction,
  askBan,
  askDisclosure,
  askReason,
  askHwBanDays,
  askRename,
  offerAltBans,
} from "../lib/modPrompts";

// Lazy for the reason it was in Chat.tsx: most staff cards are opened without
// ever needing the infraction history's bundle up front.
const InfractionList = lazy(() => import("./InfractionList"));

interface ModStatus {
  // Only sent to MANAGE_TRUST: whether they are trusted (images, GIFs and
  // trusted-only channels) and whether staff have overridden it.
  trust?: { trusted: boolean; via: "staff" | "granted" | "earned" | null; override: "granted" | "revoked" | null };
  // Only sent to MANAGE_NETWORK_BANS: their device has a live ban, whatever their account's state.
  deviceBanned?: boolean;
  // Only sent to MANAGE_NETWORK_BANS: staff have excluded this account from device bans.
  deviceBanExempt?: boolean;
  muted: boolean;
  mutedUntil: string | null;
  muteReason?: string | null;
  // Who set the timeout; null for an automatic one.
  mutedBy?: string | null;
  banned: boolean;
  bannedUntil: string | null;
  banReason?: string | null;
  mediaRevoked?: boolean;
  // Only sent to the manager tier: a manager turned their direct messages off.
  dmsDisabled?: boolean;
  // Set while the account waits out a self-deletion.
  deletionDueAt?: string | null;
  // Only sent to VIEW_ACTIVITY.
  seen?: Seen;
  // Only sent to owners, for staff who would otherwise have the activity console.
  activityAccess?: { blocked: boolean };
}

// Rounded up, so the tag never reads "0d" on the last day.
const deletionDaysLeft = (dueAt: string) =>
  Math.max(1, Math.ceil((new Date(dueAt).getTime() - Date.now()) / 86_400_000));

interface Props {
  profile: { id: string; username: string; display: string };
  me: { id: string } | null;
  myPerms: number;
  authHeaders: Record<string, string>;
  flash: (msg: string) => void;
  // The channel the moderator has open, read when a request is sent (after
  // the dialogs), so the notice lands where they are by then.
  activeRoomRef: { readonly current: string | null };
  openProfile: (username: string) => void;
  // The account behind this card no longer exists.
  onDeleted: () => void;
  // Owned by the page: this panel is remounted for every card, and a typed
  // length has always carried over to the next one.
  modMuteLength: string;
  setModMuteLength: (value: string) => void;
  // Chat's card only: the switch for the record pill beside this one. The mod
  // panel always shows the record, so it passes neither.
  recordOpen?: boolean;
  onToggleRecord?: () => void;
  /** After an action lands, so a Record pill beside it reads the server again. */
  onChanged?: () => void;
}

// The moderation side of a profile card. The parent decides whether to
// render it at all (staff, and not their own card unless they are an owner)
// and keys it by profile: the remount is what clears the last person's
// status, tags and half-typed tag.
export default function ProfileModPanel({
  profile,
  me,
  myPerms,
  authHeaders,
  flash,
  activeRoomRef,
  openProfile,
  onDeleted,
  modMuteLength,
  setModMuteLength,
  recordOpen,
  onToggleRecord,
  onChanged,
}: Props) {
  const isOwner = can(myPerms, PERMISSIONS.ADMINISTRATOR);
  const [profileTags, setProfileTags] = useState<
    { id: number; title: string; icon: string | null; color: string | null }[]
  >([]);
  const [tagDraft, setTagDraft] = useState<{
    title: string;
    icon: string | null;
    color: string;
  } | null>(null);
  const [modStatus, setModStatus] = useState<ModStatus | null>(null);
  // Bumped after a warn or timeout from the profile card: both add a row to
  // the target's infraction history, which the list fetches for itself.
  const [infractionsVersion, setInfractionsVersion] = useState(0);

  // Loaded when the panel mounts for a card. Chat's openProfile used to ask
  // for both behind these same permission tests.
  const loadsStatus =
    can(myPerms, PERMISSIONS.MUTE_MEMBERS) ||
    can(myPerms, PERMISSIONS.BAN_MEMBERS) ||
    can(myPerms, PERMISSIONS.MANAGE_PROFILES) ||
    can(myPerms, PERMISSIONS.MANAGE_TRUST) ||
    can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS);
  const loadsTags = can(myPerms, PERMISSIONS.MANAGE_BADGES);
  useEffect(() => {
    if (loadsStatus) {
      fetch(`/api/mod/status/${encodeURIComponent(profile.id)}`, {
        headers: authHeaders,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(setModStatus)
        .catch(() => {});
    }
    if (loadsTags) {
      fetch(`/api/mod/user-badges/${encodeURIComponent(profile.id)}`, {
        headers: authHeaders,
      })
        .then((r) => (r.ok ? r.json() : []))
        .then(setProfileTags)
        .catch(() => {});
    }
  }, [profile.id, authHeaders, loadsStatus, loadsTags]);

  // A ban or timeout that asked to delete their messages says what came of it,
  // including that chat logging being off kept them.
  const flashDeleted = useCallback(
    (data: { deletedMessages?: number; deleteNote?: string }) => {
      if (data.deleteNote) flash(data.deleteNote);
      else if (data.deletedMessages) flash(`Deleted ${data.deletedMessages} of their messages`);
    },
    [flash],
  );

  const muteUser = useCallback(
    async (userId: string, minutes: number, reason?: string, show?: Disclosure, deleteHours?: number) => {
      try {
        const res = await fetch("/api/mod/mute", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId, minutes, reason, room: activeRoomRef.current, ...show, deleteHours }),
        });
        if (res.ok) {
          const data = await res.json();
          flashDeleted(data);
          setModStatus((s) => ({
            muted: minutes > 0,
            mutedUntil: data.until ?? null,
            muteReason: data.reason ?? null,
            mutedBy: data.mutedBy ?? null,
            banned: s?.banned ?? false,
            bannedUntil: s?.bannedUntil ?? null,
            banReason: s?.banReason ?? null,
          }));
          setInfractionsVersion((v) => v + 1);
        } else {
          flash((await res.json().catch(() => ({}))).error || "Timeout failed");
        }
      } catch {

      }
    },
    [authHeaders, flash, flashDeleted, activeRoomRef],
  );

  const banUser = useCallback(
    async (userId: string, username: string, { days, reason, noAppeal, show, deleteHours }: BanChoice) => {
      try {
        const res = await fetch("/api/mod/ban", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId, days, reason, noAppeal, room: activeRoomRef.current, ...show, deleteHours }),
        });
        if (res.ok) {
          const data = await res.json();
          flashDeleted(data);
          // Unconditional: the status probe may not have answered yet, and a
          // null status left the card still offering "Ban" on someone who
          // had just been banned.
          setModStatus((s) => ({
            muted: s?.muted ?? false,
            mutedUntil: s?.mutedUntil ?? null,
            muteReason: s?.muteReason ?? null,
            banned: true,
            bannedUntil: data.until ?? null,
            banReason: data.reason ?? null,
          }));
          const alts = await offerAltBans(
            username,
            { days, reason, noAppeal, show },
            data.altSuggestions,
            authHeaders,
            activeRoomRef.current,
          );
          if (alts.length) flash(`🔨 Also banned ${alts.map((a) => `@${a}`).join(", ")}`);
        } else {
          flash((await res.json().catch(() => ({}))).error || "Ban failed");
        }
      } catch {

      }
    },
    [authHeaders, flash, flashDeleted, activeRoomRef],
  );

  const unbanUser = useCallback(
    async (userId: string, show?: Disclosure) => {
      try {
        await fetch("/api/mod/unban", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId, room: activeRoomRef.current, ...show }),
        });
        setModStatus({
          muted: false,
          mutedUntil: null,
          muteReason: null,
          banned: false,
          bannedUntil: null,
          banReason: null,
        });
      } catch {

      }
    },
    [authHeaders, activeRoomRef],
  );

  // Fire-and-forget helper for the one-shot mod actions below (kick, warn,
  // account resets) — they don't need to track local state the way
  // mute/ban do since the target's ModStatus panel doesn't reflect them.
  const modPost = useCallback(
    async (path: string, body: Record<string, unknown>) => {
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) flash(data.error || "Action failed");
        else onChanged?.();
        return res.ok;
      } catch {
        flash("Action failed");
        return false;
      }
    },
    [authHeaders, flash, onChanged],
  );

  const kickUser = useCallback(
    async (userId: string) => {
      const owner = can(myPerms, PERMISSIONS.ADMINISTRATOR);
      const choice = await askAction({ title: "Kick from chat", confirmText: "Kick", owner });
      if (!choice) return;
      const { reason, show } = choice;
      if (await modPost("/api/mod/kick", { userId, reason, room: activeRoomRef.current, ...show }))
        flash("User kicked.");
    },
    [modPost, flash, myPerms, activeRoomRef],
  );

  // Infractions move the mute state from the server's side: a warning can
  // trip the automatic timeout, and removing one can lift it again. The card
  // only learns about either by asking.
  const refreshModStatus = useCallback(
    (userId: string) => {
      fetch(`/api/mod/status/${encodeURIComponent(userId)}`, { headers: authHeaders })
        .then((r) => (r.ok ? r.json() : null))
        .then((status) => status && setModStatus(status))
        .catch(() => {});
      onChanged?.();
    },
    [authHeaders, onChanged],
  );

  const warnUser = useCallback(
    async (userId: string) => {
      const owner = can(myPerms, PERMISSIONS.ADMINISTRATOR);
      const choice = await askAction({ title: "Warn user", confirmText: "Warn", owner });
      if (!choice) return;
      const { reason, show } = choice;
      if (!(await modPost("/api/mod/warn", { userId, reason, room: activeRoomRef.current, ...show })))
        return;
      flash("Warning issued.");
      setInfractionsVersion((v) => v + 1);
      refreshModStatus(userId);
    },
    [modPost, flash, refreshModStatus, myPerms, activeRoomRef],
  );

  // The automatic device ban on a normal ban waits for a second banned
  // account, so a first offender's device is only ever banned by hand. Staff
  // see who shares the device first: identical school laptops share one.
  const hwBanUser = useCallback(
    async (userId: string, username: string) => {
      type Level = "browser" | "device" | "all";
      type Reach = { keys: number; otherAccounts: number; usernames: string[]; fleet: boolean; alreadyBanned: number };
      let preview: {
        accounts: number;
        usernames: string[];
        crowded: boolean;
        alreadyBanned: boolean;
        // Missing from a server older than ban levels: the single-key flow below.
        levels?: Record<Level, Reach>;
      };
      try {
        const res = await fetch(`/api/mod/hw-ban/preview/${encodeURIComponent(userId)}`, {
          headers: authHeaders,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          flash(data.error || "Couldn't look up their device");
          return;
        }
        preview = data;
      } catch {
        flash("Couldn't look up their device");
        return;
      }
      const levels = preview.levels;
      if (levels) {
        const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
        const reach = (r: Reach) => {
          if (!r.otherAccounts) return "Nobody else uses them.";
          const names = r.usernames.map((u) => `@${u}`).join(", ");
          const more = r.otherAccounts - r.usernames.length;
          const list = names ? `: ${names}${more > 0 ? ` and ${more} more` : ""}` : "";
          return `${plural(r.otherAccounts, "other account loses", "other accounts lose")} chat${list}.`;
        };
        const what: Record<Level, (n: number) => string> = {
          browser: (n) => `${plural(n, "browser", "browsers")}.`,
          device: (n) => `${plural(n, "key", "keys")}, also this computer.`,
          all: (n) => `${plural(n, "key", "keys")}.`,
        };
        const labels: Record<Level, string> = {
          browser: "Their browsers",
          device: "Browsers and computer",
          all: "Every device, shared ones too",
        };
        // Each level holds the one before it, so one that bans no more keys
        // is the same ban twice, and one with none bans nothing.
        let shown = 0;
        const offered = (["browser", "device", "all"] as const).filter((lvl) => {
          if (levels[lvl].keys <= shown) return false;
          shown = levels[lvl].keys;
          return true;
        });
        if (!offered.length) {
          flash(`No device of @${username}'s is on file.`);
          return;
        }
        const picked = await choiceDialog({
          title: `Ban @${username}'s devices`,
          message: `Each level also bans everything the one above it does. A computer's ban at the middle level stays short, since siblings share laptops.${offered.length < 3 ? " A level that would add nothing is left out." : ""}`,
          options: offered.map((lvl) => {
            const r = levels[lvl];
            return {
              value: lvl,
              label: labels[lvl],
              sub: [
                what[lvl](r.keys),
                reach(r),
                r.fleet ? "Looks like a shared school laptop." : "",
                r.alreadyBanned ? `${r.alreadyBanned} already banned.` : "",
              ]
                .filter(Boolean)
                .join(" "),
            };
          }),
          confirmText: "Next",
          note: false,
        });
        if (!picked) return;
        const level = picked.value as Level;
        const others = levels[level].otherAccounts;
        if (
          level === "all" &&
          others > 0 &&
          !(await confirmDialog({
            title: `Ban ${plural(others, "other account", "other accounts")} too?`,
            message: `${plural(others, "other account has", "other accounts have")} used these devices, and every one loses chat on them. Their accounts themselves stay unbanned.`,
            confirmText: "Ban them all",
            danger: true,
          }))
        )
          return;
        const days = await askHwBanDays(username);
        if (days === null) return;
        const reason = await askReason(`Ban @${username}'s devices`, "Ban devices");
        if (!reason) return;
        try {
          const res = await fetch("/api/mod/hw-ban", {
            method: "POST",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({ userId, reason, days: days ?? 0, level }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            flash(data.error || "Action failed");
            return;
          }
          flash(`Banned ${plural(Number(data.banned) || 0, "device key", "device keys")}.`);
          refreshModStatus(userId);
        } catch {
          flash("Action failed");
        }
        return;
      }
      if (preview.alreadyBanned) {
        flash(`@${username}'s device is already banned.`);
        return;
      }
      const others = preview.usernames.filter((u) => u !== username);
      const more = preview.accounts - 1 - others.length;
      const shared =
        preview.accounts <= 1
          ? "No other account has used this device."
          : `${preview.accounts} accounts have used this device: ${others.map((u) => `@${u}`).join(", ")}${more > 0 ? ` and ${more} more` : ""}. All of them lose chat on it.`;
      const ok = await confirmDialog({
        title: `Ban @${username}'s device?`,
        message: preview.crowded
          ? `${shared} That many accounts usually means a shared school laptop, not alts.`
          : shared,
        confirmText: "Ban device",
        danger: true,
      });
      if (!ok) return;
      const days = await askHwBanDays(username);
      if (days === null) return;
      const reason = await askReason(`Ban @${username}'s device`, "Ban device");
      if (!reason) return;
      if (await modPost("/api/mod/hw-ban", { userId, reason, days: days ?? 0 }))
        flash("Device banned.");
    },
    [authHeaders, flash, modPost, refreshModStatus],
  );

  const setTrustFor = useCallback(
    async (userId: string, username: string, current: "granted" | "revoked" | null) => {
      const picked = await choiceDialog({
        title: `Trust for @${username}`,
        message:
          "Trusted members can send images and GIFs and post in trusted-only channels. Automatic follows their history.",
        options: [
          { value: "auto", label: "Automatic", sub: current === null ? "Current" : undefined },
          { value: "granted", label: "Always trusted", sub: current === "granted" ? "Current" : undefined },
          { value: "revoked", label: "Never trusted", sub: current === "revoked" ? "Current" : undefined },
        ],
        confirmText: "Save",
        note: false,
      });
      if (!picked) return;
      const override = picked.value === "auto" ? null : picked.value;
      if (override === current) return;
      if (await modPost("/api/mod/trust", { userId, override })) {
        flash("Trust updated.");
        refreshModStatus(userId);
      }
    },
    [flash, modPost, refreshModStatus],
  );

  const liftDeviceBan = useCallback(
    async (userId: string, username: string) => {
      let accounts = 0;
      try {
        const res = await fetch(`/api/mod/hw-ban/preview/${encodeURIComponent(userId)}`, {
          headers: authHeaders,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) accounts = Number(data.accounts) || 0;
      } catch {
        /* the confirm still works without the count */
      }
      const ok = await confirmDialog({
        title: `Lift @${username}'s device ban?`,
        message:
          accounts > 1
            ? `${accounts} accounts have used this device, and all of them can chat on it again. Account bans stay.`
            : "Their account bans stay.",
        confirmText: "Lift ban",
      });
      if (!ok) return;
      if (await modPost("/api/mod/hw-ban/lift", { userId })) {
        flash("Device ban lifted.");
        refreshModStatus(userId);
      }
    },
    [authHeaders, flash, modPost, refreshModStatus],
  );

  // For the person caught by a ban on a device a classroom shares: the ban
  // stays for everyone else on it, this one account is let through.
  const setDeviceBanExempt = useCallback(
    async (userId: string, username: string, exempt: boolean) => {
      const ok = await confirmDialog({
        title: exempt
          ? `Exclude @${username} from device bans?`
          : `Put @${username} back under device bans?`,
        message: exempt
          ? "They can chat from a banned device. The device stays banned for everyone else on it, and their own account bans still apply."
          : "A ban on their device keeps them out of chat again.",
        confirmText: exempt ? "Exclude" : "Include",
      });
      if (!ok) return;
      if (await modPost("/api/mod/hw-ban/exempt", { userId, exempt })) {
        flash(exempt ? "Excluded from device bans." : "Back under device bans.");
        refreshModStatus(userId);
      }
    },
    [flash, modPost, refreshModStatus],
  );

  const resetPasswordFor = useCallback(
    async (userId: string) => {
      const newPassword = await promptDialog({
        title: "Reset password",
        message: "New password (min 8 characters)",
        placeholder: "New password",
        confirmText: "Reset",
      });
      if (!newPassword) return;
      if (await modPost("/api/mod/reset-password", { userId, newPassword }))
        flash("Password reset.");
    },
    [modPost, flash],
  );

  const renameUser = useCallback(
    async (user: { id: string; username: string; display: string }) => {
      const choice = await askRename(user);
      if (!choice) return;
      if (choice.kind === "username") {
        if (await modPost("/api/mod/reset-username", { userId: user.id, newUsername: choice.value }))
          flash("Username changed.");
      } else if (
        await modPost("/api/mod/reset-display", { userId: user.id, newDisplay: choice.value })
      )
        flash("Display name changed.");
    },
    [modPost, flash],
  );

  const resetPfpFor = useCallback(
    async (userId: string) => {
      if (
        await confirmDialog({
          title: "Reset avatar",
          message: "Reset this user's avatar to the default, on their old messages too?",
          confirmText: "Reset",
          danger: true,
        })
      )
        if (await modPost("/api/mod/reset-pfp", { userId })) flash("Avatar reset.");
    },
    [modPost, flash],
  );

  const resetProfileFieldFor = useCallback(
    async (userId: string, what: "banner" | "bio") => {
      if (
        await confirmDialog({
          title: `Reset ${what}`,
          message: `Clear this user's ${what}?`,
          confirmText: "Reset",
          danger: true,
        })
      )
        if (await modPost(`/api/mod/reset-${what}`, { userId }))
          flash(what === "banner" ? "Banner reset." : "Bio reset.");
    },
    [modPost, flash],
  );

  const toggleMediaFor = useCallback(
    async (userId: string, revoked: boolean) => {
      if (!(await modPost("/api/mod/media", { userId, revoked }))) return;
      setModStatus((s) => s && { ...s, mediaRevoked: revoked });
      flash(revoked ? "Images and GIFs revoked." : "Images and GIFs restored.");
    },
    [modPost, flash],
  );

  const toggleDmsFor = useCallback(
    async (userId: string, disabled: boolean) => {
      if (!(await modPost("/api/mod/dms", { userId, disabled }))) return;
      setModStatus((s) => s && { ...s, dmsDisabled: disabled });
      flash(disabled ? "Direct messages turned off." : "Direct messages turned back on.");
    },
    [modPost, flash],
  );

  const toggleActivityFor = useCallback(
    async (userId: string, blocked: boolean) => {
      if (!(await modPost("/api/mod/activity-access", { userId, blocked }))) return;
      setModStatus((s) => s && { ...s, activityAccess: { blocked } });
      flash(blocked ? "Activity console blocked." : "Activity console allowed.");
    },
    [modPost, flash],
  );

  const viewAsUser = useCallback(
    async (target: { id: string; username: string }) => {
      const ok = await confirmDialog({
        title: `Sign in as @${target.username}`,
        message:
          "Opens their account in a new window, signed in as them, with their cloud save and settings. Anything you do in it is done as them: messages, purchases, changes. It lasts an hour, and opening it is audited.",
        confirmText: "Open",
        danger: true,
      });
      if (!ok) return;
      try {
        const res = await fetch("/api/mod/view-as", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: target.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return flash(data.error || "Could not open their account");
        if (!openViewAs(data, appUrl("/"))) flash("Pop-up blocked. Allow pop-ups for this site and try again.");
      } catch {
        flash("Could not open their account");
      }
    },
    [authHeaders, flash],
  );

  const terminateUserAccount = useCallback(
    async (userId: string) => {
      if (
        await confirmDialog({
          title: "Delete account",
          message: "This permanently deletes the account. This can't be undone.",
          confirmText: "Delete account",
          danger: true,
        })
      ) {
        if (await modPost("/api/mod/terminate", { userId })) {
          flash("Account deleted.");
          onDeleted();
        }
      }
    },
    [modPost, flash, onDeleted],
  );

  const addUserTag = useCallback(
    async (userId: string) => {
      if (!tagDraft?.title.trim()) return;
      try {
        const res = await fetch("/api/mod/user-badge", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId, ...tagDraft }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          flash("Tag added.");
          setProfileTags((t) => [...t, data.badge]);
          setTagDraft(null);
        } else {
          flash(data.error || "Action failed");
        }
      } catch {
        flash("Action failed");
      }
    },
    [authHeaders, flash, tagDraft],
  );

  const removeUserTag = useCallback(
    async (userId: string, badgeId: number) => {
      try {
        const res = await fetch(`/api/mod/user-badge/${badgeId}`, {
          method: "DELETE",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        });
        if (res.ok) {
          flash("Tag removed.");
          setProfileTags((t) => t.filter((b) => b.id !== badgeId));
        }
      } catch {
        flash("Action failed");
      }
    },
    [authHeaders, flash],
  );

  const deviceBtn = !can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS) ? null : modStatus?.deviceBanned ? (
    <button
      onClick={() => void liftDeviceBan(profile.id, profile.username)}
      className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) px-2 text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors"
    >
      <Fingerprint size={14} /> Lift device ban
    </button>
  ) : (
    <button
      onClick={() => void hwBanUser(profile.id, profile.username)}
      className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-lg bg-rose-500/15 px-2 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors"
    >
      <Fingerprint size={14} /> Hardware ban
    </button>
  );
  // Shown while a device ban catches them, and while an exclusion is on so it
  // can be taken off again.
  const exemptBtn =
    can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS) &&
    (modStatus?.deviceBanned || modStatus?.deviceBanExempt) ? (
      <button
        onClick={() =>
          void setDeviceBanExempt(profile.id, profile.username, !modStatus?.deviceBanExempt)
        }
        className="flex h-8 w-full items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) px-2 text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors"
      >
        <ShieldCheck size={14} />{" "}
        {modStatus?.deviceBanExempt ? "Put back under device bans" : "Exclude from device bans"}
      </button>
    ) : null;

  return (
    <div className="w-80 max-w-full shrink-0 space-y-1.5 overflow-y-auto rounded-2xl border border-rose-500/20 bg-(--bg-1) shadow-2xl p-4" style={{ maxHeight: "32rem" }}>
      <p className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80">
        <Shield size={11} /> Moderation
        {onToggleRecord && (
          <button
            type="button"
            onClick={onToggleRecord}
            aria-pressed={!!recordOpen}
            aria-label={recordOpen ? "Hide record" : "Show record"}
            title={recordOpen ? "Hide record" : "Show record"}
            className={`${BTN_ICON} -my-2 -mr-2 ml-auto`}
          >
            {recordOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        )}
      </p>
      {modStatus?.deletionDueAt && (
        <span className="mb-1.5 inline-block rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">
          Deleting in {deletionDaysLeft(modStatus.deletionDueAt)}d
        </span>
      )}
      {modStatus?.banned ? (
        <p className="mb-1.5 rounded-md bg-(--bg-3) px-2 py-1.5 text-xs text-(--text-muted)">
          <span className="text-rose-400">{describeBanUntil(modStatus.bannedUntil)}</span>
          {!isPermanentBan(modStatus.bannedUntil) &&
            ` · until ${new Date(modStatus.bannedUntil!).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`}
          {" · "}
          {modStatus.banReason ? `Reason: ${modStatus.banReason}` : "No reason given"}
        </p>
      ) : modStatus?.muted ? (
        <p className="mb-1.5 rounded-md bg-(--bg-3) px-2 py-1.5 text-xs text-(--text-muted)">
          <span className="text-amber-400">{describeTimeoutUntil(modStatus.mutedUntil)}</span>
          {modStatus.mutedUntil &&
            ` · until ${new Date(modStatus.mutedUntil).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`}
          {" · "}
          {modStatus.muteReason ? `Reason: ${modStatus.muteReason}` : "No reason given"}
        </p>
      ) : null}
      {modStatus?.banned ? (
        // Status is also fetched for MANAGE_PROFILES alone; unbanning is BAN_MEMBERS.
        // A banned account can still need its device banned (or lifted).
        <div className="space-y-1.5">
          {can(myPerms, PERMISSIONS.BAN_MEMBERS) && <button
            onClick={async () => {
              const show = await askDisclosure({ owner: isOwner, title: "Unban", confirmText: "Unban" });
              if (show) unbanUser(profile.id, show);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-(--bg-3) py-2 text-sm font-medium text-(--bright-text) hover:bg-(--bg-2)"
          >
            <Ban size={15} /> Unban
          </button>}
          {deviceBtn && <div className="flex gap-1.5">{deviceBtn}</div>}
          {exemptBtn}
        </div>
      ) : (
        <div className="space-y-1.5">
          {can(myPerms, PERMISSIONS.MUTE_MEMBERS) && (
            <div className="flex items-center gap-1.5">
              <span className="flex items-center gap-1 text-xs text-(--text-muted)">
                <Clock size={13} />
                {modStatus?.muted ? "Timed out" : "Timeout"}
              </span>
              <input
                value={modMuteLength}
                onChange={(e) => setModMuteLength(e.target.value)}
                placeholder="10m, 2h, 3d"
                aria-label="Timeout length"
                className="h-8 w-24 min-w-0 rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-xs text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)"
              />
              <button
                onClick={async () => {
                  const mins = parseDurationMinutes(modMuteLength);
                  if (!mins) {
                    flash("Timeout length looks like 10m, 2h or 3d.");
                    return;
                  }
                  const choice = await askAction({
                    title: `Timeout for ${formatMinutes(mins)}`,
                    confirmText: "Timeout",
                    owner: isOwner,
                    canDelete: can(myPerms, PERMISSIONS.PURGE_MESSAGES),
                  });
                  if (choice) muteUser(profile.id, mins, choice.reason, choice.show, choice.deleteHours);
                }}
                className="h-8 rounded-lg bg-(--bg-3) px-2 text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors"
              >
                Apply
              </button>
              {modStatus?.muted &&
                (can(myPerms, PERMISSIONS.BAN_MEMBERS) ||
                  modStatus.mutedBy === me?.id) && (
                <button
                  onClick={async () => {
                    const show = await askDisclosure({
                      owner: isOwner,
                      title: "Lift the timeout",
                      confirmText: "Lift",
                    });
                    if (show) muteUser(profile.id, 0, undefined, show);
                  }}
                  className="rounded-md bg-(--bg-3) px-2 py-1 text-xs text-(--accent)"
                >
                  Clear
                </button>
              )}
            </div>
          )}
          {(can(myPerms, PERMISSIONS.KICK_MEMBERS) ||
            can(myPerms, PERMISSIONS.WARN_MEMBERS)) && (
            <div className="flex gap-1.5">
              {can(myPerms, PERMISSIONS.KICK_MEMBERS) && (
                <button
                  onClick={() => kickUser(profile.id)}
                  className="flex min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) py-2 text-sm font-medium text-(--bright-text) hover:bg-(--bg-2)"
                >
                  <UserX size={15} /> Kick
                </button>
              )}
              {can(myPerms, PERMISSIONS.WARN_MEMBERS) && (
                <button
                  onClick={() => warnUser(profile.id)}
                  className="flex min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) py-2 text-sm font-medium text-(--bright-text) hover:bg-(--bg-2)"
                >
                  <Megaphone size={15} /> Warn
                </button>
              )}
            </div>
          )}
          {(can(myPerms, PERMISSIONS.BAN_MEMBERS) || can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS)) && (
            // Ban is the account; its device follows only once
            // most accounts on it are banned (deviceBanWarranted).
            // The popups ask for the length (blank is
            // permanent), the reason and whether they may appeal.
            <div className="flex gap-1.5">
              {can(myPerms, PERMISSIONS.BAN_MEMBERS) && <button
                onClick={async () => {
                  const choice = await askBan(profile.username, isOwner, can(myPerms, PERMISSIONS.PURGE_MESSAGES));
                  if (choice) banUser(profile.id, profile.username, choice);
                }}
                className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-lg bg-rose-500/15 px-2 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors"
              >
                <Ban size={14} /> Ban
              </button>}
              {deviceBtn}
            </div>
          )}
          {exemptBtn}
          {modStatus?.trust && (
            <button
              onClick={() =>
                void setTrustFor(profile.id, profile.username, modStatus.trust!.override)
              }
              title="Whether they can send images and GIFs and post in trusted-only channels"
              className="flex h-8 w-full min-w-0 items-center justify-center gap-1.5 truncate rounded-lg bg-(--bg-3) px-2 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) transition-colors"
            >
              <ShieldCheck size={14} />
              {modStatus.trust.trusted ? "Trusted" : "Not trusted"}
              {modStatus.trust.override
                ? ` · ${modStatus.trust.override === "granted" ? "always" : "never"}`
                : modStatus.trust.via === "staff"
                  ? " · staff"
                  : ""}
            </button>
          )}
        </div>
      )}
      {can(myPerms, PERMISSIONS.WARN_MEMBERS) && (
        <Suspense fallback={null}>
          <InfractionList
            userId={profile.id}
            authHeaders={authHeaders}
            version={infractionsVersion}
            owner={isOwner}
            onError={flash}
            onRemoved={() => refreshModStatus(profile.id)}
            getRoom={() => activeRoomRef.current}
          />
        </Suspense>
      )}
      {can(myPerms, PERMISSIONS.MANAGE_BADGES) && (
        <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
          <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80">
            Tags
          </p>
          {profileTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {profileTags.map((b) => {
                const Icon = b.icon ? BADGE_ICON_OPTIONS[b.icon] : undefined;
                return (
                  <button
                    key={b.id}
                    onClick={() => removeUserTag(profile.id, b.id)}
                    title="Click to remove"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      background: b.color ?? undefined,
                      color: b.color ? readableTextColor(b.color) : undefined,
                    }}
                  >
                    {Icon && <Icon size={10} className="shrink-0" />}
                    {b.title}
                    <X size={9} />
                  </button>
                );
              })}
            </div>
          )}
          {tagDraft ? (
            <div className="rounded-lg border border-(--border-4) bg-(--bg-2) p-2">
              <input
                autoFocus
                value={tagDraft.title}
                onChange={(e) => setTagDraft({ ...tagDraft, title: e.target.value })}
                placeholder="Tag text"
                maxLength={24}
                className="mb-1.5 h-8 w-full rounded-md border border-(--border-4) bg-(--bg-3) px-2 text-xs text-(--bright-text) outline-none focus:border-(--accent)"
              />
              <div className="mb-1.5 grid grid-cols-8 gap-1">
                {Object.entries(BADGE_ICON_OPTIONS).map(([name, Icon]) => (
                  <button
                    key={name}
                    type="button"
                    title={name}
                    onClick={() =>
                      setTagDraft({
                        ...tagDraft,
                        icon: tagDraft.icon === name ? null : name,
                      })
                    }
                    className={`flex h-7 items-center justify-center rounded-md ${
                      tagDraft.icon === name
                        ? "bg-(--accent) text-black"
                        : "text-(--text-muted) hover:bg-(--bg-3)"
                    }`}
                  >
                    <Icon size={13} />
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={tagDraft.color}
                  onChange={(e) => setTagDraft({ ...tagDraft, color: e.target.value })}
                  className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-(--border-4) bg-(--bg-3)"
                />
                <span
                  className="flex flex-1 items-center gap-1 truncate rounded-md px-1.5 py-1.5 text-[10px] font-semibold"
                  style={{
                    background: tagDraft.color,
                    color: readableTextColor(tagDraft.color),
                  }}
                >
                  {tagDraft.icon &&
                    (() => {
                      const PreviewIcon = BADGE_ICON_OPTIONS[tagDraft.icon!];
                      return <PreviewIcon size={11} className="shrink-0" />;
                    })()}
                  {tagDraft.title || "Preview"}
                </span>
              </div>
              <div className="mt-1.5 flex gap-1">
                <button
                  onClick={() => addUserTag(profile.id)}
                  disabled={!tagDraft.title.trim()}
                  className="flex-1 rounded-md bg-(--accent) py-1.5 text-[11px] font-medium text-black disabled:opacity-50"
                >
                  Add
                </button>
                <button
                  onClick={() => setTagDraft(null)}
                  className="rounded-md bg-(--bg-3) px-2.5 py-1.5 text-[11px] text-(--text-muted)"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setTagDraft({ title: "", icon: null, color: "#9b8cff" })}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-(--bg-3) py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              + Add tag
            </button>
          )}
        </div>
      )}
      {can(myPerms, PERMISSIONS.VIEW_ALTS) &&
        !can(myPerms, PERMISSIONS.MANAGE_PROFILES) && (
          <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
            <AltAccounts
              key={profile.id}
              userId={profile.id}
              authHeaders={authHeaders}
              onOpenUser={openProfile}
              buttonClassName="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
            />
          </div>
        )}
      {can(myPerms, PERMISSIONS.MANAGE_PROFILES) && (
        <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
          <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80">
            <CircleUser size={11} /> Profile
          </p>
          {modStatus?.seen && <SeenLine seen={modStatus.seen} />}
          <div className="flex gap-1.5">
            <button
              onClick={() => renameUser(profile)}
              title="Change their display name or @ username"
              className="flex min-w-0 flex-1 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              <Pencil size={12} className="shrink-0" /> Rename
            </button>
            <button
              onClick={() => resetPfpFor(profile.id)}
              className="flex min-w-0 flex-1 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              <RotateCcw size={12} className="shrink-0" /> Reset avatar
            </button>
          </div>
          <div className="flex gap-1.5">
            <button
              onClick={() => resetProfileFieldFor(profile.id, "banner")}
              className="flex min-w-0 flex-1 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              <RotateCcw size={12} className="shrink-0" /> Reset banner
            </button>
            <button
              onClick={() => resetProfileFieldFor(profile.id, "bio")}
              className="flex min-w-0 flex-1 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              <RotateCcw size={12} className="shrink-0" /> Reset bio
            </button>
          </div>
          <button
            onClick={() => toggleMediaFor(profile.id, !modStatus?.mediaRevoked)}
            className="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
          >
            {modStatus?.mediaRevoked ? (
              <><ImagePlus size={12} className="shrink-0" /> Restore images &amp; GIFs</>
            ) : (
              <><ImageOff size={12} className="shrink-0" /> Revoke images &amp; GIFs</>
            )}
          </button>
          {modStatus?.dmsDisabled !== undefined && (
            <button
              onClick={() => toggleDmsFor(profile.id, !modStatus.dmsDisabled)}
              title="Manager and up: whether this person can use direct messages at all"
              className="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              {modStatus.dmsDisabled ? (
                <><MessageSquare size={12} className="shrink-0" /> Turn DMs back on</>
              ) : (
                <><MessageSquareOff size={12} className="shrink-0" /> Turn off DMs</>
              )}
            </button>
          )}
          <AltAccounts
            key={profile.id}
            userId={profile.id}
            authHeaders={authHeaders}
            onOpenUser={openProfile}
            buttonClassName="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
          />
          {can(myPerms, PERMISSIONS.VIEW_ACTIVITY) && (
            <ActivityButton
              username={profile.username}
              className="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
            />
          )}
          {modStatus?.activityAccess && (
            <button
              onClick={() => toggleActivityFor(profile.id, !modStatus.activityAccess!.blocked)}
              title="Owner only: whether this person can open the activity console, whatever their roles say"
              className="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
            >
              {modStatus.activityAccess.blocked ? (
                <><Eye size={12} className="shrink-0" /> Allow activity console</>
              ) : (
                <><EyeOff size={12} className="shrink-0" /> Block activity console</>
              )}
            </button>
          )}
        </div>
      )}
      {/* The server refuses terminating yourself even for owners. */}
      {can(myPerms, PERMISSIONS.MANAGE_ACCOUNTS) && profile.id !== me?.id && (
        <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
          <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80">
            <KeyRound size={11} /> Account
          </p>
          {isOwner && (
            <button
              onClick={() => viewAsUser(profile)}
              title="Owner only: open their account in a new window, signed in as them, with their cloud save and settings"
              className="flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
            >
              <Eye size={12} className="shrink-0" /> Sign in as them
            </button>
          )}
          <button
            onClick={() => terminateUserAccount(profile.id)}
            className="w-full truncate rounded-lg bg-rose-500/15 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/25"
          >
            Delete account
          </button>
        </div>
      )}
      {/* Only an owner may act on their own account. */}
      {can(myPerms, PERMISSIONS.RESET_PASSWORDS) && (isOwner || profile.id !== me?.id) && (
        <div className="mt-2 space-y-1.5 border-t border-rose-500/20 pt-2">
          <p className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-rose-300/80">
            <KeyRound size={11} /> Password
          </p>
          <button
            onClick={() => resetPasswordFor(profile.id)}
            className="w-full truncate rounded-lg bg-(--bg-3) px-1 py-1.5 text-xs font-medium text-(--text-muted) hover:text-(--bright-text)"
          >
            Reset password
          </button>
        </div>
      )}
    </div>
  );
}
