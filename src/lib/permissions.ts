import type { BadgeEntry } from "../components/Badges";
import { SCHEME } from "./internalPages";

export const PERMISSIONS = {
  ADMINISTRATOR: 1 << 0,
  MANAGE_ROLES: 1 << 1,
  MANAGE_CHANNELS: 1 << 2,
  MANAGE_MESSAGES: 1 << 3,
  KICK_MEMBERS: 1 << 4,
  BAN_MEMBERS: 1 << 5,
  MUTE_MEMBERS: 1 << 6,
  MENTION_EVERYONE: 1 << 7,
  WARN_MEMBERS: 1 << 8,
  MANAGE_REPORTS: 1 << 9,
  CREATE_POLLS: 1 << 10,
  MANAGE_POLLS: 1 << 11,
  VIEW_APPEALS: 1 << 12,
  VIEW_AUDIT_LOG: 1 << 13,
  PURGE_MESSAGES: 1 << 14,
  SET_SLOWMODE: 1 << 15,
  LOCKDOWN: 1 << 16,
  MANAGE_SHOP: 1 << 17,
  MANAGE_ACCOUNTS: 1 << 18,
  MANAGE_FILTER: 1 << 19,
  PING_STAFF: 1 << 20,
  MANAGE_PROFILES: 1 << 21,
  VIEW_ACTIVITY: 1 << 22,
  VIEW_ALTS: 1 << 23,
  VIEW_RISK: 1 << 24,
  MANAGE_TRUST: 1 << 25,
  MANAGE_BADGES: 1 << 26,
  MANAGE_NETWORK_BANS: 1 << 27,
  RESET_PASSWORDS: 1 << 28,
  /** Open the flagged-DM queue and read the excerpts the word filter kept
   * from a direct message. Reading a flag is not reading the conversation:
   * only the flagged lines are kept. */
  VIEW_DM_FLAGS: 1 << 29,
  /** Read any direct or group chat, not just flagged lines. Managers hold it
   * implicitly, and only an owner can put it on a role: a role holder
   * below the manager tier must not be able to read private conversations. */
  VIEW_CONVERSATIONS: 1 << 30,
} as const;

export type PermissionName = keyof typeof PERMISSIONS;

// Any of these makes someone staff. Keep in step with MODERATOR_PERMISSIONS in
// server/lib/permissions.ts, which is what the server checks.
export const MODERATOR_PERMISSIONS =
  PERMISSIONS.MANAGE_ROLES |
  PERMISSIONS.MANAGE_CHANNELS |
  PERMISSIONS.MANAGE_MESSAGES |
  PERMISSIONS.KICK_MEMBERS |
  PERMISSIONS.BAN_MEMBERS |
  PERMISSIONS.MUTE_MEMBERS |
  PERMISSIONS.WARN_MEMBERS |
  PERMISSIONS.MANAGE_REPORTS |
  PERMISSIONS.MANAGE_POLLS |
  PERMISSIONS.VIEW_APPEALS |
  PERMISSIONS.PURGE_MESSAGES |
  PERMISSIONS.SET_SLOWMODE |
  PERMISSIONS.LOCKDOWN |
  PERMISSIONS.MANAGE_ACCOUNTS |
  PERMISSIONS.MANAGE_FILTER |
  PERMISSIONS.MANAGE_PROFILES |
  PERMISSIONS.VIEW_ACTIVITY |
  PERMISSIONS.VIEW_ALTS |
  PERMISSIONS.VIEW_RISK |
  PERMISSIONS.MANAGE_TRUST |
  PERMISSIONS.MANAGE_BADGES |
  PERMISSIONS.MANAGE_NETWORK_BANS |
  PERMISSIONS.RESET_PASSWORDS |
  PERMISSIONS.VIEW_DM_FLAGS |
  PERMISSIONS.VIEW_CONVERSATIONS;


export const PERMISSION_LIST: { key: PermissionName; label: string; desc: string }[] = [
  // Labelled "Owner" on purpose. The staff guide's Admin tier is an ordinary
  // role; ticking this bit while building it would hand out password resets
  // and account termination.
  { key: "ADMINISTRATOR", label: "Owner (all permissions)", desc: "Everything, including password resets and terminating accounts. This is not the Admin tier." },
  { key: "MANAGE_ROLES", label: "Manage Roles", desc: "Manager tier: create, edit and assign roles and moderate other staff. Only an owner can grant it." },
  { key: "MANAGE_CHANNELS", label: "Manage Channels", desc: "Create and delete channels." },
  { key: "MANAGE_MESSAGES", label: "Manage Messages", desc: "Delete and pin any message, one at a time." },
  { key: "PURGE_MESSAGES", label: "Purge Messages", desc: "Bulk-delete a channel's recent messages with /purge." },
  { key: "SET_SLOWMODE", label: "Set Slowmode", desc: "Set a channel's slowmode with /slowmode. Holders are exempt from slowmode." },
  { key: "KICK_MEMBERS", label: "Kick Members", desc: "Remove members." },
  { key: "BAN_MEMBERS", label: "Ban Members", desc: "Ban members from chat." },
  { key: "MANAGE_NETWORK_BANS", label: "Manage Device Bans", desc: "Hardware-ban a device, lift or exclude from device bans, and manage the IP allowlist and blocked sign-ups. Banning an account still bans its devices without this." },
  { key: "MANAGE_TRUST", label: "Manage Trust", desc: "Mark someone always or never trusted (images, GIFs and trusted-only channels), or put them back on automatic." },
  { key: "MUTE_MEMBERS", label: "Timeout Members", desc: "Temporarily mute members." },
  { key: "LOCKDOWN", label: "Lockdown", desc: "Lock and unlock channels, and keep posting in a locked one. Only an owner can grant it." },
  { key: "MENTION_EVERYONE", label: "Mention Everyone", desc: "Use @everyone. Only an owner can grant it." },
  { key: "WARN_MEMBERS", label: "Warn Members", desc: "Issue formal warnings to members." },
  { key: "MANAGE_REPORTS", label: "Manage Reports", desc: "Review and resolve reported messages." },
  { key: "CREATE_POLLS", label: "Create Polls", desc: "Post polls in channels you can talk in." },
  { key: "MANAGE_POLLS", label: "Manage Polls", desc: "End or delete anyone's poll, not just your own." },
  { key: "VIEW_APPEALS", label: "View Appeals", desc: "Read and resolve ban appeals. Approving one lifts the ban." },
  { key: "VIEW_AUDIT_LOG", label: "View Audit Log", desc: `Read the staff audit log in the mod panel (${SCHEME}mod). Seeing the #logs channel is set on the channel instead.` },
  { key: "MANAGE_PROFILES", label: "Manage Profiles", desc: "Force a rename, reset an avatar and see accounts that share a device. Managers hold this already; tick it for the Admin tier." },
  { key: "VIEW_ACTIVITY", label: "View Activity", desc: `Open the activity console (${SCHEME}activity) and see when anyone was last online and what they did. Managers hold this already. An owner can still block one person from it on their mod sheet.` },
  { key: "VIEW_ALTS", label: "View Alts", desc: "See which accounts share a device with someone, to catch ban evasion. Anyone who can ban holds this whatever their role says, so unticking it only matters for roles without Ban Members." },
  { key: "VIEW_RISK", label: "View risk data", desc: "See the risk dossier: devices, networks and linked accounts. Managers hold this already and can grant it." },
  { key: "MANAGE_BADGES", label: "Manage Badges", desc: "Give and remove badges on a user's profile. Managers hold this already; tick it for the Admin tier." },
  { key: "RESET_PASSWORDS", label: "Reset Passwords", desc: "Set a new password on someone's account, within the moderation hierarchy. Managers hold this already; only an owner can grant it." },
  { key: "MANAGE_ACCOUNTS", label: "Manage Accounts", desc: "Rename users and delete accounts, within the moderation hierarchy. Managers hold this already; tick it for the Admin tier." },
  { key: "MANAGE_SHOP", label: "Manage Shop", desc: "Create, edit and retire shop name tags. Managers hold this already; only an owner can grant it." },
  { key: "MANAGE_FILTER", label: "Manage Word Filter", desc: "Edit the list of blocked words. Managers hold this already; only an owner can grant it." },
  { key: "PING_STAFF", label: "Ping Staff", desc: "Use @staff to notify every staff member. Managers hold this already; only an owner can grant it." },
  { key: "VIEW_DM_FLAGS", label: "View DM flags", desc: "Review the excerpts the word filter kept from flagged direct messages. Only the flagged lines are shown." },
  { key: "VIEW_CONVERSATIONS", label: "Read private conversations", desc: "Read any direct or group chat. Managers hold this already; only an owner can grant it." },
];

export function can(bits: number, perm: number): boolean {
  return (bits & PERMISSIONS.ADMINISTRATOR) !== 0 || (bits & perm) !== 0;
}


export const ASSIGNABLE_BADGES = [
  "ADMIN",
  "MODERATOR",
  "STAFF",
  "SUPPORT",
  "DEVELOPER",
  "DEV",
  "VERIFIED",
  "PREMIUM",
  "PLUS",
  "CHERRI+",
  "BETA",
  "VIP",
] as const;

// Badges that grant Cherri Plus perks (image uploads, screen share, animated
// pfps, etc). Badges are otherwise cosmetic — this is the one place that
// treats a badge as an entitlement, so keep every Plus-gated feature reading
// from here instead of re-deriving its own badge list.
export const PLUS_BADGES = new Set(["PREMIUM", "PLUS", "CHERRI+", "OWNER"]);

export function isPlusUser(badges?: BadgeEntry[] | null): boolean {
  return !!badges?.some(
    (badge) => typeof badge === "string" && PLUS_BADGES.has(badge.toUpperCase()),
  );
}

// Every Cherri Plus perk is free for everyone. isPlusUser() above stays an
// honest badge check because the member list, profile badges and the mod
// search filter (is:plus / is:free) still need to know who actually holds the
// badge -- it just no longer decides what anyone is allowed to do.
//
// Flip this back to `isPlusUser(badges) || <day pass> || <subscription>` to
// re-gate the perks.
export const PLUS_PERKS_ARE_FREE = true;

export function hasPlusPerks(_badges?: BadgeEntry[] | null): boolean {
  return PLUS_PERKS_ARE_FREE;
}
