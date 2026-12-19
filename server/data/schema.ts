import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  primaryKey,
  real,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  /**
   * Declared COLLATE NOCASE in the database, which drizzle's sqlite `text()`
   * has no way to express — see server/data/usernameCollation.ts, which
   * applies it at boot. The collation is what makes `User` and `user` the
   * same account: it governs both this unique constraint and every
   * `eq(users.username, …)` comparison anywhere in the codebase. Capitalization
   * is still stored exactly as the owner typed it.
   *
   * If this table is ever recreated from this schema rather than migrated,
   * the collation has to be reapplied or usernames silently go back to being
   * case-sensitive.
   */
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  display: text("display").notNull(),
  pfp: text("pfp").notNull(),
  banner: text("banner"),
  bio: text("bio"),
  // Free text shown beside the name on the profile ("she/her"). Short on purpose.
  pronouns: text("pronouns"),
  badges: text("badges").notNull(),
  chatMutedUntil: text("chat_muted_until"),
  chatBannedUntil: text("chat_banned_until"),
  muteReason: text("mute_reason"),
  // Who set the current timeout, null for an automatic one. Trial mods can
  // lift only their own; see /api/mod/mute.
  mutedBy: text("muted_by"),
  // A moderator's voice server-mute. Stored, not just held by LiveKit, so it
  // survives a rejoin, a second tab and a restart: the voice token is minted
  // without publish rights while it is set.
  voiceMuted: integer("voice_muted", { mode: "boolean" }).notNull().default(false),
  // When a voice mute ends (lib/voiceMute.ts); null with voice_muted set is permanent.
  voiceMutedUntil: text("voice_muted_until"),
  // A per-user deny, not an "allow media" permission bit: members hold no role
  // by default, so a bit would have taken images away from everyone.
  mediaRevoked: integer("media_revoked", { mode: "boolean" }).notNull().default(false),
  // A manager turned direct messages off for this person (lib/dmGate.ts):
  // every /api/dms endpoint refuses them and nobody can open or send to them.
  dmsDisabled: integer("dms_disabled", { mode: "boolean" }).notNull().default(false),
  // An owner took the activity console from this person, whatever their roles grant.
  activityBlocked: integer("activity_blocked", { mode: "boolean" }).notNull().default(false),
  // Staff cleared this person's dismissed-report count (lib/reportsAuto.ts):
  // only reports dismissed after it count toward the filing limit.
  reportsResetAt: text("reports_reset_at"),
  // Off refuses new friend requests to this account (routes/friends.ts).
  // Staff's word on trust (lib/trust.ts): "granted" or "revoked", null for the
  // automatic result.
  trustOverride: text("trust_override"),
  friendRequestsOpen: integer("friend_requests_open", { mode: "boolean" }).notNull().default(true),
  banReason: text("ban_reason"),
  // Set by a moderator at ban time: the ban screen hides the appeal form and
  // /api/appeals refuses. Cleared when the ban is lifted.
  banNoAppeal: integer("ban_no_appeal", { mode: "boolean" }).notNull().default(false),
  // Staff have excluded this account from device bans: a ban on a device
  // it shares (identical school laptops) no longer keeps it out of chat.
  // Account bans still apply.
  deviceBanExempt: integer("device_ban_exempt", { mode: "boolean" }).notNull().default(false),
  // Linked to a banned account (lib/intelligence.ts): until this time every
  // message is checked by the LLM before anyone sees it, and a bad one bans.
  // A date rather than a flag so a watch nobody clears runs out on its own.
  watchedUntil: text("watched_until"),
  // JSON { label, linkedUserIds, signals }: why, for the staff dossier.
  watchReason: text("watch_reason"),
  // Unix seconds. Access tokens issued at or before it are refused: they live
  // as long as a session, so deleting the sessions alone left a client that
  // ignores a kick or a password reset signed in. See revokeAllSessions.
  tokensValidAfter: integer("tokens_valid_after").notNull().default(0),
  // sha256 of the one access token that outlives tokens_valid_after: the one
  // a self-service password change was made with, so that device stays signed
  // in while every other one is signed out. Null after any full revoke.
  keptTokenHash: text("kept_token_hash"),
  lastIp: text("last_ip"),
  lastFingerprint: text("last_fingerprint"),
  activityScope: text("activity_scope").notNull().default("friends"),
  email: text("email"),
  emailVerifiedAt: text("email_verified_at"),
  passwordResetTokenHash: text("password_reset_token_hash"),
  passwordResetExpiresAt: text("password_reset_expires_at"),
  coins: integer("coins").notNull().default(0),
  accountNumber: integer("account_number"),
  plusUntil: text("plus_until"),
  // Stripe subscription state, synced by the billing webhook. Kept separate
  // from plusUntil so a coin-shop day-pass never gets clobbered by a sub
  // sync (and vice versa) — entitlement is the OR of the two.
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeStatus: text("stripe_status"),
  stripePeriodEnd: text("stripe_period_end"),
  profileViews: integer("profile_views").notNull().default(0),
  cardGradient: text("card_gradient"),
  usernameStyle: text("username_style"),
  // When the username was last changed, for the 14-day cooldown. Null means
  // never changed, so the first change is always allowed. Deliberately not
  // updatedAt, which every settings save bumps.
  usernameChangedAt: text("username_changed_at"),
  // Stamped once a minute while online (lib/userActivity.ts). Presence itself
  // is memory-only and forgets someone 45s after they leave.
  lastSeenAt: text("last_seen_at"),
  // The Terms of Service this account agreed to (TERMS_VERSION in lib/auth.ts)
  // and when. Null never agreed: from before the question, or signed up on a
  // build that didn't show it. Read per request in /api/auth/me and left out of
  // the cached session row, so an acceptance doesn't have to empty that cache.
  termsVersion: text("terms_version"),
  termsAcceptedAt: text("terms_accepted_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => ({
  displayIdx: index("users_display_idx").on(t.display),
  // Partial in the database (WHERE chat_banned_until IS NOT NULL); drizzle's
  // sqlite index() has no way to express that, so the boot statement is the
  // authority and this entry only documents it.
  chatBannedIdx: index("users_chat_banned_idx").on(t.chatBannedUntil),
  lastFingerprintIdx: index("users_last_fingerprint_idx").on(t.lastFingerprint),
  // Partial in the database (WHERE watched_until IS NOT NULL), like the ban
  // index above; the boot statement is the authority.
  watchedIdx: index("users_watched_idx").on(t.watchedUntil),
  // Partial too (WHERE voice_muted_until IS NOT NULL), for the voice-mute sweep.
  voiceMutedUntilIdx: index("users_voice_muted_until_idx").on(t.voiceMutedUntil),
  // The coin balance leaderboard (routes/leaderboard.ts).
  coinsIdx: index("users_coins_idx").on(t.coins),
}));

export const coinLedger = sqliteTable("coin_ledger", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  delta: integer("delta").notNull(),
  reason: text("reason").notNull(),
  refId: text("ref_id"),
  createdAt: text("created_at").notNull(),
}, (t) => ({
  // Partial in the database (only casino:* rows) for the casino net
  // leaderboard; the boot statement is the authority and this entry only
  // documents it.
  casinoIdx: index("coin_ledger_casino_idx").on(t.userId, t.createdAt, t.delta, t.reason),
}));

export const achievements = sqliteTable(
  "achievements",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    unlockedAt: text("unlocked_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.code] }),
    // The leaderboard's achievements-this-week board.
    unlockedIdx: index("achievements_unlocked_idx").on(t.unlockedAt, t.userId),
  }),
);

export const shopItems = sqliteTable("shop_items", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  sub: text("sub"),
  priceCoins: integer("price_coins").notNull(),
  payload: text("payload").notNull().default("{}"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  /** Null for items from the code seed. Set for items a manager added from
   * the shop UI, which the seed sync must leave alone. */
  createdBy: text("created_by"),
  /** Position within its kind, lowest first; ties fall back to insertion
   * order. Managers set it for name tags (shop.ts, /api/shop/tags/reorder). */
  sortOrder: integer("sort_order").notNull().default(0),
  /** The seasonal collection this item is sold in, or null. While set, the
   * item is on sale only inside that collection's window (shopCatalog.ts). */
  collectionId: text("collection_id"),
});

// A set of items sold together for a while, e.g. "Halloween 2026". Nothing is
// written when the window opens or closes: on-sale is decided at read and buy
// time (server/lib/shopCatalog.ts), so no timer has to fire.
export const shopCollections = sqliteTable("shop_collections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull(),
});

export const userInventory = sqliteTable(
  "user_inventory",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    acquiredAt: text("acquired_at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.itemId] }) }),
);

// Equipped items keyed by (userId, slot, itemId). Slot mirrors shopItems.kind
// for the cosmetic categories that make sense to "wear" (avatar_decoration,
// username_color, name_tag, profile_effect). Every slot holds one item except
// name_tag, which holds up to two; the route enforces the cap. Plus-day passes
// are not equipped — buying them just extends users.plusUntil.
export const userEquipped = sqliteTable(
  "user_equipped",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    itemId: text("item_id").notNull(),
    equippedAt: text("equipped_at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.slot, t.itemId] }) }),
);

export const profileViewLog = sqliteTable(
  "profile_view_log",
  {
    profileUserId: text("profile_user_id").notNull(),
    viewerUserId: text("viewer_user_id").notNull(),
    lastViewedAt: text("last_viewed_at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.profileUserId, t.viewerUserId] }) }),
);

/** What owners did through "Sign in as them" (src/lib/viewAs.ts): each
 * sign-in, and every request the window sent that was not a read. Everything
 * else logs those as the person; this is the one place that says it was an
 * owner, and only owners can read it (GET /api/mod/view-as/log). */
export const viewAsLog = sqliteTable(
  "view_as_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    ownerId: text("owner_id").notNull(),
    userId: text("user_id").notNull(),
    action: text("action").notNull(),
    status: integer("status"),
  },
  (t) => ({ userIdx: index("view_as_log_user_idx").on(t.userId, t.id) }),
);

export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    userIdx: index("sessions_user_id_idx").on(table.userId),
  }),
);

export const hardwareBans = sqliteTable("hardware_bans", {
  id: text("id").primaryKey(),
  fingerprint: text("fingerprint").notNull().unique(),
  reason: text("reason"),
  bannedBy: text("banned_by").notNull(),
  // Mirrors users.ban_no_appeal for appeals that arrive signed out, which
  // only carry the device.
  noAppeal: integer("no_appeal", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  // Null is permanent. Read through activeHardwareBan(), never directly: an
  // expired row is still in the table until something trips over it.
  expiresAt: text("expires_at"),
  // The account whose ban placed this one (banDevicesOf), so lifting that
  // ban lifts exactly these and never a ban a moderator placed by hand.
  sourceUserId: text("source_user_id"),
}, (t) => ({
  sourceIdx: index("hardware_bans_source_idx").on(t.sourceUserId),
}));

// Escape hatch for the IP intelligence gate in server/lib/intelligence.ts.
// `ip` holds either a bare address or a CIDR, so a whole school range can be
// cleared in one row.
export const ipAllowlist = sqliteTable("ip_allowlist", {
  id: text("id").primaryKey(),
  ip: text("ip").notNull().unique(),
  note: text("note"),
  addedBy: text("added_by").notNull(),
  createdAt: text("created_at").notNull(),
});

// Verdicts from the intelligence provider, cached so a raid on a handful of
// exits doesn't turn into a request per signup attempt.
export const ipIntelligenceCache = sqliteTable("ip_intelligence_cache", {
  ip: text("ip").primaryKey(),
  blocked: integer("blocked", { mode: "boolean" }).notNull().default(false),
  score: integer("score").notNull().default(0),
  reasons: text("reasons").notNull().default("[]"),
  asn: text("asn"),
  asnName: text("asn_name"),
  checkedAt: text("checked_at").notNull(),
  // isp | mobile | business | hosting | education (ipinfo's rows: also
  // government). "education" is what keeps a school's NAT out of every IP rule.
  asnType: text("asn_type"),
  companyType: text("company_type"),
  country: text("country"),
  region: text("region"),
  city: text("city"),
  timezone: text("timezone"),
  route: text("route"),
  // JSON { vpn, proxy, tor, relay, hosting, service }.
  privacy: text("privacy"),
  // "proxycheck", "ipinfo" or "legacy": which provider wrote the row. Only
  // the current one's rows are reused, so switching providers never serves
  // the old verdicts.
  provider: text("provider"),
  // ISO. Until when a signup may reuse the verdict (proxycheck's caching
  // guidance); checked_at plus the cache TTL bounds the network's facts.
  freshUntil: text("fresh_until"),
});

// Every signup the gate turned away. This is the record that makes a raid
// visible after the fact, and the list you check before widening the rules.
export const blockedSignups = sqliteTable(
  "blocked_signups",
  {
    id: text("id").primaryKey(),
    ip: text("ip").notNull(),
    username: text("username"),
    fingerprint: text("fingerprint"),
    reasons: text("reasons").notNull().default("[]"),
    score: integer("score").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    createdIdx: index("blocked_signups_created_at_idx").on(table.createdAt),
    ipIdx: index("blocked_signups_ip_idx").on(table.ip),
  }),
);

export const warnings = sqliteTable("warnings", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  issuedBy: text("issued_by").notNull(),
  /** "warn" or "mute". The table is the infraction history, not only
   * warnings: a staff-issued timeout is recorded here too, because the mute
   * columns on users hold current state and forget it once it lapses. */
  kind: text("kind").notNull().default("warn"),
  createdAt: text("created_at").notNull(),
  /** Set when staff excuse it or approve its appeal. The row stays so the
   * record shows it was excused, but it counts for nothing (NOT_EXCUSED in
   * lib/infractions.ts). Only an owner deletes one outright. */
  excusedAt: text("excused_at"),
  /** Who excused it. Private to staff, like issuedBy. */
  excusedBy: text("excused_by"),
});

/** Browser push subscriptions, one row per browser. A user with three
 * browsers has three rows; a dead endpoint is deleted when the push service
 * says so. */
export const pushSubscriptions = sqliteTable("push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: text("created_at").notNull(),
});

/** Manager-curated words the chat refuses. Stored lower-cased. */
export const filterWords = sqliteTable("filter_words", {
  word: text("word").primaryKey(),
  /** block | censor | flag; null defers to site_settings.word_filter_action. */
  action: text("action"),
  /** auto | word | anywhere — see lib/wordFilter.ts. */
  matchMode: text("match_mode").notNull().default("auto"),
  addedBy: text("added_by"),
  createdAt: text("created_at").notNull(),
});

/** Singleton destination for Cherribot's staff audit feed. The fixed id is
 * enforced by boot-time DDL; channelName is nullable so /stoplog can retain
 * who last changed the setting without enabling delivery. */
export const auditLogConfig = sqliteTable("audit_log_config", {
  id: integer("id").primaryKey(),
  channelName: text("channel_name"),
  updatedBy: text("updated_by"),
  updatedAt: text("updated_at").notNull(),
});

/** Singleton destination for Cherribot's server-channel message feed. */
export const chatLogConfig = sqliteTable("chat_log_config", {
  id: integer("id").primaryKey(),
  channelName: text("channel_name"),
  updatedBy: text("updated_by"),
  updatedAt: text("updated_at").notNull(),
});

/** Singleton raid controls, flipped at runtime by LOCKDOWN holders. The fixed
 * id is enforced by boot-time DDL, like the two log configs above. */
export const siteSettings = sqliteTable("site_settings", {
  id: integer("id").primaryKey(),
  chatLocked: integer("chat_locked", { mode: "boolean" })
    .notNull()
    .default(false),
  /** Voice channels shut to everyone below LOCKDOWN, separately from chat. */
  voiceLocked: integer("voice_locked", { mode: "boolean" })
    .notNull()
    .default(false),
  /** A timestamp rather than a flag: a pause somebody forgets to lift expires
   * on its own instead of blocking sign-ups indefinitely. */
  signupsPausedUntil: text("signups_paused_until"),
  /** Lets staff switch the manager word list off without emptying it. */
  wordFilterEnabled: integer("word_filter_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  /** Default for words without their own action: block | censor | flag. */
  wordFilterAction: text("word_filter_action").notNull().default("block"),
  /** What a refused sender sees; null means the built-in text. */
  wordFilterMessage: text("word_filter_message"),
  /** CherriBot's spam timeouts and filter-spam bans. Off is the kill switch
   * if it starts catching people it shouldn't. */
  automodEnabled: integer("automod_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  /** "log" records what the risk checks would do without doing it; "enforce"
   * acts. Starts in log so thresholds are tuned on real traffic first. */
  riskMode: text("risk_mode").notNull().default("log"),
  /** off | staff | everyone. Owner-set; off until someone opens DMs up. */
  dmAccess: text("dm_access").notNull().default("off"),
  /** off | staff | everyone. Owner-set; off until someone opens Playables up. */
  playAccess: text("play_access").notNull().default("off"),
  updatedBy: text("updated_by"),
  updatedAt: text("updated_at").notNull(),
});

export const banAppeals = sqliteTable(
  "ban_appeals",
  {
    id: text("id").primaryKey(),
    username: text("username"),
    email: text("email"),
    ip: text("ip").notNull(),
    fingerprint: text("fingerprint"),
    message: text("message").notNull(),
    status: text("status").notNull().default("pending"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: text("reviewed_at"),
    createdAt: text("created_at").notNull(),
    /** Set when this appeals one of CherriBot's infractions, not a ban. */
    warningId: text("warning_id"),
    /** What the ban said when they appealed, kept so staff still see it after
     * the ban is lifted (which clears users.ban_reason). */
    banReason: text("ban_reason"),
    /** Which ban this appeals (lib/appeals.ts). Unique: one appeal per ban,
     * whatever the outcome. Null for infraction appeals and for appeals that
     * match no live ban. */
    banKey: text("ban_key"),
  },
  (table) => ({
    warningIdx: uniqueIndex("ban_appeals_warning_idx").on(table.warningId),
    banKeyIdx: uniqueIndex("ban_appeals_ban_key_idx").on(table.banKey),
  }),
);

export const messageReports = sqliteTable("message_reports", {
  id: text("id").primaryKey(),
  messageId: integer("message_id").notNull(),
  reporterId: text("reporter_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  /** One of REPORT_CATEGORIES. Drives triage order, not automatic action. */
  category: text("category").notNull().default("other"),
  /** Author of the reported message, resolved at report time so the report
   * still names someone after the message row is gone. */
  reportedUserId: text("reported_user_id"),
  /** Room/conversation the report came from, for context. */
  conversationId: text("conversation_id"),
  /** JSON array of {id, sentAt, fromUserId, username, content, imageUrl,
   * reported} — the reported message plus surrounding context, copied at
   * report time. Reports used to resolve the message by live lookup, which
   * meant anyone who deleted their messages (or any declined DM) left the
   * moderator with nothing to look at. */
  snapshot: text("snapshot").notNull().default("[]"),
  status: text("status").notNull().default("pending"),
  resolvedBy: text("resolved_by"),
  resolvedAt: text("resolved_at"),
  createdAt: text("created_at").notNull(),
  /** JSON from the report assistant: { status: "ready", rec, model,
   * otherReportIds, at } or { status: "failed", at }. Null until a run ends. */
  assistant: text("assistant"),
}, (t) => ({
  statusCreatedIdx: index("message_reports_status_created_idx").on(t.status, t.createdAt),
}));

/** Every device fingerprint an account has logged in or registered from.
 * users.last_fingerprint keeps only the latest, so an alt used on the same
 * laptop vanished from view the moment the main account logged in on a
 * phone. Read by the alt list in the mod tools.
 * No user FK: device history intentionally outlives account deletion to
 * prevent alt evasion. */
export const userDevices = sqliteTable("user_devices", {
  userId: text("user_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  firstSeen: text("first_seen").notNull(),
  lastSeen: text("last_seen").notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.userId, t.fingerprint] }),
  fingerprintIdx: index("user_devices_fingerprint_idx").on(t.fingerprint),
}));

/** Every IP an account has used, next to user_devices: a ban offers the
 * accounts that share both a device and a network with the one banned.
 * No user FK: IP history intentionally outlives account deletion to prevent
 * alt evasion. */
export const userIps = sqliteTable("user_ips", {
  userId: text("user_id").notNull(),
  ip: text("ip").notNull(),
  firstSeen: text("first_seen").notNull(),
  lastSeen: text("last_seen").notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.userId, t.ip] }),
  ipIdx: index("user_ips_ip_idx").on(t.ip),
}));

/** Minimal anti-abuse tombstone kept when an account is deleted: no profile,
 * email, credentials or personal content, only what alt-linking and ban
 * evasion checks need alongside user_ips / user_devices / risk_events so
 * deleting an account never erases its IP/device/ban trail. */
export const deletedAccounts = sqliteTable("deleted_accounts", {
  userId: text("user_id").primaryKey(),
  username: text("username").notNull(),
  lastIp: text("last_ip"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at").notNull(),
  chatBannedUntil: text("chat_banned_until"),
  banReason: text("ban_reason"),
  banNoAppeal: integer("ban_no_appeal", { mode: "boolean" }).notNull().default(false),
}, (t) => ({
  // Partial in the database (WHERE chat_banned_until IS NOT NULL); the boot
  // statement is the authority and this entry only documents it.
  bannedIdx: index("deleted_accounts_banned_idx").on(t.chatBannedUntil),
}));

/** What each account did, for managers and up: activity status changes and
 * successful write requests. Kept 30 days (lib/userActivity.ts). */
export const userActivityLog = sqliteTable("user_activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // "status", "auth.login", or "METHOD /route/:pattern".
  action: text("action").notNull(),
  // JSON: route params, or { kind, title, subtitle } for a status.
  detail: text("detail"),
  at: text("at").notNull(),
}, (t) => ({
  userIdx: index("user_activity_log_user_idx").on(t.userId, t.id),
}));

/** A self-deletion, held for 7 days so staff can still ban or keep the
 * account. No foreign key to users: the row outlives the account as the
 * record that it was deleted. */
export const accountDeletions = sqliteTable("account_deletions", {
  userId: text("user_id").primaryKey(),
  requestedAt: text("requested_at").notNull(),
  dueAt: text("due_at").notNull(),
  status: text("status")
    .$type<"pending" | "approved" | "denied" | "done">()
    .notNull()
    .default("pending"),
  decidedBy: text("decided_by"),
  decidedAt: text("decided_at"),
});

export const accountDeletionVotes = sqliteTable("account_deletion_votes", {
  userId: text("user_id").notNull(),
  staffId: text("staff_id").notNull(),
  vote: text("vote").$type<"deny">().notNull().default("deny"),
  at: text("at").notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.userId, t.staffId] }),
}));

/** Every message the word filter caught, kept so staff can review attempts
 * the way they review reports. The live filtered_message echo is gone on
 * reload; this is not. */
export const filterHits = sqliteTable("filter_hits", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  room: text("room").notNull(),
  /** The text as sent, before any censoring. */
  content: text("content").notNull(),
  /** JSON array of the configured words that matched, strongest first. */
  words: text("words").notNull(),
  /** What the filter did: block, censor or flag. */
  action: text("action").notNull(),
  /** message, edit or caption. */
  source: text("source").notNull().default("message"),
  status: text("status").notNull().default("pending"),
  resolvedBy: text("resolved_by"),
  resolvedAt: text("resolved_at"),
  createdAt: text("created_at").notNull(),
}, (t) => ({
  statusCreatedIdx: index("filter_hits_status_created_idx").on(t.status, t.createdAt),
}));

export const friends = sqliteTable(
  "friends",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userOneId: text("user_one_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userTwoId: text("user_two_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    userOneIdx: index("friends_user_one_id_idx").on(table.userOneId),
    userTwoIdx: index("friends_user_two_id_idx").on(table.userTwoId),
  }),
);

// Directional user blocks: blockerId has blocked blockedId. A block between two
// users is enforced in *either* direction (see server/lib/blocks.ts) — DMs and
// friend requests are refused if a row exists for the pair in either order.
export const userBlocks = sqliteTable(
  "user_blocks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    blockerId: text("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    pairIdx: uniqueIndex("user_blocks_pair_idx").on(
      table.blockerId,
      table.blockedId,
    ),
    blockerIdx: index("user_blocks_blocker_id_idx").on(table.blockerId),
    blockedIdx: index("user_blocks_blocked_id_idx").on(table.blockedId),
  }),
);

export const channelCategories = sqliteTable("channel_categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").notNull(),
});

export const channels = sqliteTable("channels", {
  name: text("name").primaryKey(),
  private: integer("private", { mode: "boolean" }).notNull().default(false),
  inviteCode: text("invite_code"),
  kind: text("kind").notNull().default("text"),
  categoryId: integer("category_id").references(() => channelCategories.id, {
    onDelete: "set null",
  }),
  position: integer("position").notNull().default(0),
  allowMedia: integer("allow_media", { mode: "boolean" })
    .notNull()
    .default(true),
  /** On lets any link through; off (the default) allows only cherri builds. */
  allowAnyLink: integer("allow_any_link", { mode: "boolean" })
    .notNull()
    .default(false),
  slowmode: integer("slowmode").notNull().default(0),
  /** Off exempts this channel from the site-wide word filter. */
  wordFilter: integer("word_filter", { mode: "boolean" }).notNull().default(true),
  /** Everyone who can see it can read it; only trusted members (lib/trust.ts)
   * and staff can post. For channels where a brand-new account shouldn't be
   * the one starting the conversation. On a voice channel it governs joining
   * instead (lib/voiceLock.ts). */
  trustedOnly: integer("trusted_only", { mode: "boolean" }).notNull().default(false),
  /** Locked channels are manager-only: everyone else can still read, but only
   * LOCKDOWN holders can post or edit. Deliberately stricter than
   * MANAGE_CHANNELS, which ordinary staff hold — see channelPostAccess. On a
   * voice channel only LOCKDOWN holders can join (lib/voiceLock.ts). */
  locked: integer("locked", { mode: "boolean" }).notNull().default(false),
  /** A shop item id (a name tag): only members wearing it see the channel,
   * on top of the view roles. Set by hand in the DB; there is no UI. */
  viewTag: text("view_tag"),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: text("created_at").notNull(),
});

export const messages = sqliteTable(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    username: text("username").notNull(),
    avatarUrl: text("avatar_url").notNull(),
    content: text("content").notNull(),
    badges: text("badges").notNull(),
    sentAt: text("sent_at").notNull(),
    editedAt: text("edited_at"),
    room: text("room"),
    toUserId: text("to_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    replyToId: integer("reply_to_id"),
    imageUrl: text("image_url"),

    // Whether this message's @everyone/@here was actually authorised, decided
    // once at send time from the sender's MENTION_EVERYONE bit. Recorded rather
    // than re-derived on read because permissions change: someone who typed
    // @everyone without the permission (plain text) would otherwise have their
    // old messages light up as real pings the day they were given a role.
    mentionsEveryone: integer("mentions_everyone", { mode: "boolean" })
      .notNull()
      .default(false),
    /** Same idea for @staff: stamped when the sender held PING_STAFF. */
    mentionsStaff: integer("mentions_staff", { mode: "boolean" })
      .notNull()
      .default(false),


    trackShareJson: text("track_share_json"),
    sharedPlaylistId: text("shared_playlist_id").references(
      () => playlists.id,
      { onDelete: "set null" },
    ),



    partyInviteJson: text("party_invite_json"),

    // A /check report, rendered as a card rather than as message text. Stored
    // as its own column for the same reason as the shares above: the payload
    // is structured, and squeezing it into `content` would put it in search
    // results and let an edit rewrite it into something it never was.
    linkCheckJson: text("link_check_json"),

    /** FK to polls.id when this message *is* a poll. Unlike the share payloads
     * above this is a reference rather than inline JSON: votes mutate after the
     * message is written, and a frozen snapshot in the row would go stale the
     * moment someone voted. */
    pollId: text("poll_id"),

    /** Public view of a #casino game card (JSON). Everything in it is safe for
     * any viewer to see; secrets (mine positions, the hole card, unrevealed
     * RPS picks) live in casino_games.state and never reach this column. */
    casinoJson: text("casino_json"),
    /** A Playables match's live card, rewritten as the match changes. */
    playJson: text("play_json"),
  },
  (table) => ({
    roomIdIdx: index("messages_room_id_idx").on(table.room, table.id),
    fromUserRoomIdx: index("messages_from_user_room_idx").on(table.fromUserId, table.room),
    // Partial in the database (WHERE poll_id IS NOT NULL) so it only holds the
    // few poll messages; the boot statement is the authority and this entry
    // only documents it, as with users_chat_banned_idx.
    pollIdIdx: index("messages_poll_id_idx").on(table.pollId),
  }),
);

export const polls = sqliteTable("polls", {
  id: text("id").primaryKey(),
  question: text("question").notNull(),
  /** JSON string[] of option labels. Options are fixed at creation — editing
   * them after votes exist would silently reassign what people voted for. */
  optionsJson: text("options_json").notNull(),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull(),
  /** Set when the poll is closed; null while open. Closing is one-way. */
  closedAt: text("closed_at"),
});

// One row per voter per poll — the primary key is what enforces single-choice
// voting, and changing your mind is an update to optionIdx rather than a new
// row. Switching to multi-select later means widening this key to include
// optionIdx, so it is deliberately shaped to make that a visible migration
// rather than something that silently starts double-counting.
export const pollVotes = sqliteTable(
  "poll_votes",
  {
    pollId: text("poll_id")
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    optionIdx: integer("option_idx").notNull(),
    votedAt: text("voted_at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.pollId, t.userId] }) }),
);

// Escrow and engine state for #casino games. No foreign keys, like the other
// ledger-adjacent history, so settled rows outlive an account deletion.
// `state` is the secret engine state and is never sent to a client; the public
// card is messages.casino_json.
export const casinoGames = sqliteTable(
  "casino_games",
  {
    id: text("id").primaryKey(),
    game: text("game").notNull(),
    room: text("room").notNull(),
    messageId: integer("message_id").notNull(),
    userId: text("user_id").notNull(),
    opponentId: text("opponent_id"),
    stake: integer("stake").notNull(),
    /** open | active | settled | void */
    status: text("status").notNull(),
    state: text("state").notNull().default("{}"),
    payout: integer("payout").notNull().default(0),
    winnerId: text("winner_id"),
    deadlineAt: text("deadline_at"),
    createdAt: text("created_at").notNull(),
    settledAt: text("settled_at"),
  },
  (t) => ({
    messageIdx: index("casino_games_message_idx").on(t.messageId),
    // Partial in the database (WHERE status IN ('open','active')); the boot
    // statement is the authority and this entry only documents it. The
    // casino_games_one_active_idx unique index (user_id, game) is partial too
    // (blackjack/mines/crash while active) and is deliberately not declared
    // here: drizzle-kit would build it unfiltered and block every other game.
    liveIdx: index("casino_games_live_idx").on(t.deadlineAt),
    // The leaderboards' two casino_games boards. Both are partial in the
    // database (winner_id IS NOT NULL, and status = 'settled' AND payout >
    // stake); the boot statements are the authority, as above.
    winnerIdx: index("casino_games_winner_idx").on(t.winnerId, t.settledAt),
    bigWinIdx: index("casino_games_big_win_idx").on(t.settledAt, t.userId, t.winnerId, t.opponentId, t.payout, t.stake),
  }),
);


// A Playables match. Not casino_games: that row needs a chat message, has two seats and
// no guests. `state` is the secret engine state and is never sent to a client; each seat
// gets the engine's view of it. The unique code index and the deadline, public and ended
// indexes are partial, so the boot statements are the authority, as with casino_games.
export const playMatches = sqliteTable("play_matches", {
  id: text("id").primaryKey(),
  /** Reserved only while the match is live. */
  code: text("code").notNull(),
  game: text("game").notNull(),
  /** lobby | active | done | abandoned */
  status: text("status").notNull(),
  /** private (code room) | network (code room others nearby can find) | public */
  visibility: text("visibility").notNull(),
  board: text("board"),
  stake: integer("stake").notNull().default(0),
  /** The host's time per turn. Null is the game's default. */
  turnSeconds: integer("turn_seconds"),
  /** The last move a player actually made, as opposed to a clock making one for them. */
  actedAt: text("acted_at"),
  /** The most seats at the start on one address (for IPv6, one /64), so 1 means no two shared.
   * Null for a game played alone or a lobby that outlived a restart. Never sent to a client. */
  sameNetworkSeats: integer("same_network_seats"),
  state: text("state").notNull().default("{}"),
  /** Bumped on every change, so a client polling with ?since= can be told nothing moved. */
  version: integer("version").notNull().default(0),
  result: text("result"),
  /** Who the host removed, as seat identities. Never sent to a client. */
  kicked: text("kicked").notNull().default("[]"),
  deadlineAt: text("deadline_at"),
  /** Counts toward ratings, records and win boards. Decided at the start and kept, so
   * it can't change under a game: guests, linked accounts and a pair's fourth game of the
   * day all play unranked. */
  ranked: integer("ranked", { mode: "boolean" }).notNull().default(false),
  /** The two accounts of a 1v1, order-free, for counting their games together. */
  pairKey: text("pair_key"),
  /** The hidden channel row holding its public thread, once it has one. */
  thread: text("thread"),
  /** Its card in #playables, once it has one. */
  cardMessageId: integer("card_message_id"),
  createdAt: text("created_at").notNull(),
  startedAt: text("started_at"),
  endedAt: text("ended_at"),
});

// Seat 0 is the host, and seats stay contiguous: leaving a lobby moves everyone after it
// down one, so the host is simply whoever is first. Exactly one of user_id and guest_id
// is set. No foreign keys, like the other game history: the row is gone in a week anyway.
export const playSeats = sqliteTable(
  "play_seats",
  {
    matchId: text("match_id").notNull(),
    seat: integer("seat").notNull(),
    userId: text("user_id"),
    guestId: text("guest_id"),
    /** Copied at join, so a frame needs no query per player. */
    name: text("name").notNull(),
    username: text("username"),
    pfp: text("pfp"),
    leftAt: text("left_at"),
    place: integer("place"),
    ratingDelta: integer("rating_delta"),
    joinedAt: text("joined_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.matchId, t.seat] }),
    userIdx: index("play_seats_user_idx").on(t.userId, t.matchId),
    guestIdx: index("play_seats_guest_idx").on(t.guestId, t.matchId),
  }),
);

// A finished solo run. Outlives its match, which goes after a week. A guest's row has
// guest_id until they sign up in that browser and claim it; claimed rows stay on the
// boards but never win prizes, since nothing stops a guest using a solver with no name
// on it first. The board index is partial and the one-attempt unique index is too, so
// the boot statements are the authority.
export const playScores = sqliteTable("play_scores", {
  id: text("id").primaryKey(),
  game: text("game").notNull(),
  board: text("board").notNull(),
  userId: text("user_id"),
  guestId: text("guest_id"),
  value: integer("value").notNull(),
  matchId: text("match_id").notNull(),
  claimed: integer("claimed", { mode: "boolean" }).notNull().default(false),
  at: text("at").notNull(),
});

export const playRatings = sqliteTable(
  "play_ratings",
  {
    userId: text("user_id").notNull(),
    game: text("game").notNull(),
    rating: integer("rating").notNull().default(1000),
    wins: integer("wins").notNull().default(0),
    losses: integer("losses").notNull().default(0),
    draws: integer("draws").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.game] }),
    boardIdx: index("play_ratings_board_idx").on(t.game, t.rating, t.userId, t.wins, t.losses, t.draws),
  }),
);

// What a rated game moved, one row per seat. Outlives its match: play_seats.rating_delta
// goes with the match after a week, and a cheat can be caught much later than that, when
// the people they beat are owed their points back. `delta` is what really moved, so a
// seat stopped by the rating floor is never owed more than it lost.
export const playRatingLog = sqliteTable(
  "play_rating_log",
  {
    matchId: text("match_id").notNull(),
    userId: text("user_id").notNull(),
    oppId: text("opp_id").notNull(),
    game: text("game").notNull(),
    delta: integer("delta").notNull(),
    at: text("at").notNull(),
    /** Set when the points came back, so a second ban can't pay them twice. */
    refundedAt: text("refunded_at"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.matchId, t.userId] }),
    oppIdx: index("play_rating_log_opp_idx").on(t.oppId, t.game),
    atIdx: index("play_rating_log_at_idx").on(t.at),
  }),
);

// One side of one ranked chess game, as the engine read it (lib/play/review.ts). Keeps its
// own copy of the moves: the match goes after a week, and a risk score builds over far longer
// than that. The numbers are null until the worker has been through the game. Staff only.
export const chessReviews = sqliteTable(
  "chess_reviews",
  {
    matchId: text("match_id").notNull(),
    seat: integer("seat").notNull(),
    userId: text("user_id").notNull(),
    /** queued | done | failed */
    status: text("status").notNull().default("queued"),
    white: integer("white", { mode: "boolean" }).notNull(),
    /** The whole game's SAN, as JSON. */
    moves: text("moves").notNull(),
    /** Ms per move for the whole game, as JSON. Evidence only, and absent on a backfilled game. */
    spent: text("spent"),
    rating: integer("rating"),
    oppRating: integer("opp_rating"),
    place: integer("place"),
    counted: integer("counted"),
    near: integer("near"),
    slips: integer("slips"),
    t1: integer("t1"),
    t3: integer("t3"),
    acpl: integer("acpl"),
    hardSeen: integer("hard_seen"),
    hardHit: integer("hard_hit"),
    blunders: integer("blunders"),
    /** This side's PlyFacts, so the filters can be retuned without running the engine again. */
    plies: text("plies"),
    /** Version and node count: numbers from different settings don't mix. */
    engine: text("engine"),
    at: text("at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.matchId, t.seat] }),
    statusIdx: index("chess_reviews_status_idx").on(t.status, t.at),
    userIdx: index("chess_reviews_user_idx").on(t.userId, t.at),
  }),
);

// The primary key is what stops a restart paying a week's prize twice.
export const playPrizes = sqliteTable(
  "play_prizes",
  {
    week: text("week").notNull(),
    game: text("game").notNull(),
    board: text("board").notNull(),
    rank: integer("rank").notNull(),
    userId: text("user_id").notNull(),
    amount: integer("amount").notNull(),
    at: text("at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.week, t.game, t.board, t.rank] }) }),
);

export const imageHashBlocklist = sqliteTable("image_hash_blocklist", {
  hash: text("hash").primaryKey(),
  reason: text("reason"),
  uploaderId: text("uploader_id"),
  uploaderUsername: text("uploader_username"),
  createdAt: text("created_at").notNull(),
});

export const messageReactions = sqliteTable(
  "message_reactions",
  {
    messageId: integer("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.messageId, table.userId, table.emoji] }),
  }),
);


export const roles = sqliteTable("roles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  color: text("color"),
  position: integer("position").notNull().default(0),
  permissions: integer("permissions").notNull().default(0),
  
  badges: text("badges").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
});

// One row per run-once data migration in server/db/migrate.ts, for the ones
// whose result staff may later undo by hand (a permission backfill): without
// the mark, the next boot would put it back.
export const migrationMarks = sqliteTable("migration_marks", {
  name: text("name").primaryKey(),
  at: text("at").notNull(),
});

export const userRoles = sqliteTable(
  "user_roles",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.roleId] }),
  }),
);


export const customBadges = sqliteTable("custom_badges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  icon: text("icon"),
  color: text("color"),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull(),
});

export const roleCustomBadges = sqliteTable(
  "role_custom_badges",
  {
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    badgeId: integer("badge_id")
      .notNull()
      .references(() => customBadges.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.roleId, table.badgeId] }),
  }),
);

// A custom badge granted directly to one user (a moderator-assigned tag),
// independent of roles — mirrors roleCustomBadges but scoped to a user
// instead of a role, so it never affects online-list grouping or username
// color (both of which are purely role-driven).
export const userCustomBadges = sqliteTable(
  "user_custom_badges",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    badgeId: integer("badge_id")
      .notNull()
      .references(() => customBadges.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.badgeId] }),
  }),
);

export const channelPostRoles = sqliteTable(
  "channel_post_roles",
  {
    channelName: text("channel_name")
      .notNull()
      .references(() => channels.name, { onDelete: "cascade" }),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.channelName, table.roleId] }),
  }),
);

export const channelViewRoles = sqliteTable(
  "channel_view_roles",
  {
    channelName: text("channel_name")
      .notNull()
      .references(() => channels.name, { onDelete: "cascade" }),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.channelName, table.roleId] }),
  }),
);

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull().default("dm"),
  name: text("name"),
  ownerId: text("owner_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at").notNull(),
  /** Soft delete: set when the owner or a mod removes the conversation. */
  deletedAt: text("deleted_at"),
  /** Orders the conversation list without scanning messages. */
  lastMessageAt: text("last_message_at"),
}, (table) => ({
  lastMessageIdx: index("conversations_last_message_at_idx").on(table.lastMessageAt),
}));

export const conversationMembers = sqliteTable(
  "conversation_members",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    joinedAt: text("joined_at").notNull(),
    lastReadAt: text("last_read_at"),
    
    accepted: integer("accepted", { mode: "boolean" }).notNull().default(true),
    /** Closed by this member only; a newer message brings the conversation back. */
    hiddenAt: text("hidden_at"),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.conversationId, table.userId] }),
    userIdx: index("conversation_members_user_id_idx").on(table.userId),
  }),
);

// One row per declined request, so a declined sender cannot re-open one to the
// same person inside DM_DECLINE_COOLDOWN_DAYS.
export const dmDeclines = sqliteTable(
  "dm_declines",
  {
    id: text("id").primaryKey(),
    /** The person who declined. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The sender whose request was declined. */
    fromUserId: text("from_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    pairIdx: index("dm_declines_user_from_idx").on(table.userId, table.fromUserId),
  }),
);

// Moderation queue for DMs: auto-flagged by the scanner or reported by a member.
export const dmFlags = sqliteTable(
  "dm_flags",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    messageId: text("message_id"),
    senderId: text("sender_id").references(() => users.id, { onDelete: "set null" }),
    reporterId: text("reporter_id"),
    /** "auto" | "report" | "pattern" | "thread" */
    source: text("source").notNull(),
    /** JSON array of label strings. */
    labels: text("labels").notNull().default("[]"),
    score: real("score").notNull().default(0),
    excerpt: text("excerpt").notNull(),
    /** JSON array of {id, fromUserId, username, text, createdAt}, ~10 surrounding messages. */
    contextJson: text("context_json").notNull().default("[]"),
    imageUrl: text("image_url"),
    /** "open" | "dismissed" | "actioned" */
    status: text("status").notNull().default("open"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: text("reviewed_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    statusIdx: index("dm_flags_status_created_idx").on(table.status, table.createdAt),
    conversationIdx: index("dm_flags_conversation_idx").on(table.conversationId),
  }),
);

// The latest safety notice shown to a recipient, so it survives a reload. One row per kind
// also rate-limits the frame to once a day per conversation.
export const dmSafetyNotices = sqliteTable(
  "dm_safety_notices",
  {
    conversationId: text("conversation_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.conversationId, table.userId, table.kind] }),
    userIdx: index("dm_safety_notices_user_idx").on(table.userId, table.createdAt),
  }),
);

/** A direct message as it was when it was deleted (lib/dmSafety.ts
 * keepDeletedDm). Not in staff_log on purpose: private text must not reach
 * the mod panel because its author removed it. No route reads this table.
 * No user FK: the copy has to outlive the account, as risk_events does. */
export const dmDeletedMessages = sqliteTable(
  "dm_deleted_messages",
  {
    /** The id the row had in `messages`. */
    id: integer("id").primaryKey(),
    conversationId: text("conversation_id"),
    fromUserId: text("from_user_id").notNull(),
    username: text("username").notNull(),
    content: text("content").notNull(),
    /** The file itself is removed with the message; this is only where it was. */
    imageUrl: text("image_url"),
    sentAt: text("sent_at").notNull(),
    editedAt: text("edited_at"),
    replyToId: integer("reply_to_id"),
    deletedBy: text("deleted_by").notNull(),
    deletedAt: text("deleted_at").notNull(),
  },
  (table) => ({
    fromUserIdx: index("dm_deleted_messages_from_user_idx").on(table.fromUserId, table.id),
    conversationIdx: index("dm_deleted_messages_conversation_idx").on(table.conversationId, table.id),
  }),
);

export const emailVerifications = sqliteTable(
  "email_verifications",
  {
    /** sha256 hex of the emailed token; the token itself is never stored. */
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    userIdx: index("email_verifications_user_id_idx").on(table.userId),
  }),
);

export const roms = sqliteTable("roms", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  system: text("system").notNull(),
  filename: text("filename").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => ({
  userIdx: index("roms_user_idx").on(t.userId),
}));

// Legacy: one blob per user holding every origin. Split into
// cloud_save_origins on first access (see routes/saves.ts) and then deleted.
export const cloudSaves = sqliteTable("cloud_saves", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  ls: text("ls").notNull(),
  idb: text("idb"),
  updatedAt: text("updated_at").notNull(),
});

// One row per (user, origin): upload overwrites the row, download reads it.
// The legacy table made every upload a read-modify-write of every origin's
// data (up to 8 MB of JSON parsed and re-serialized per PUT, every two
// minutes, per user). `hash` lets a PUT with unchanged data return early.
export const cloudSaveOrigins = sqliteTable(
  "cloud_save_origins",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    origin: text("origin").notNull(),
    ls: text("ls").notNull(),
    idb: text("idb"),
    hash: text("hash"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.origin] }) }),
);

export const aiUsageDaily = sqliteTable(
  "ai_usage_daily",
  {
    actorId: text("actor_id").notNull(),
    day: text("day").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    tier: text("tier").notNull(),
    requests: integer("requests").notNull().default(0),
    inputChars: integer("input_chars").notNull().default(0),
    images: integer("images").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.actorId, table.day] }),
    tierDayIdx: index("ai_usage_daily_tier_day_idx").on(table.tier, table.day),
  }),
);

export const playlists = sqliteTable("playlists", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  
  
  tracksJson: text("tracks_json").notNull().default("[]"),
  isPublic: integer("is_public", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => ({
  ownerIdx: index("playlists_owner_idx").on(t.ownerId),
}));

export const playlistCollaborators = sqliteTable(
  "playlist_collaborators",
  {
    playlistId: text("playlist_id")
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedAt: text("added_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.playlistId, table.userId] }),
    userIdx: index("playlist_collaborators_user_idx").on(table.userId),
  }),
);

/** A signed-in listener's history with one song (lib/taste.ts). track_key is
 * the same song across Tidal, YouTube Music and SoundCloud, so plays from any
 * of them add up; track_json is the last copy heard, for seeding radio. */
export const musicTasteTracks = sqliteTable(
  "music_taste_tracks",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    trackKey: text("track_key").notNull(),
    trackJson: text("track_json").notNull(),
    plays: integer("plays").notNull().default(0),
    skips: integer("skips").notNull().default(0),
    completions: integer("completions").notNull().default(0),
    listenS: integer("listen_s").notNull().default(0),
    completionEma: real("completion_ema").notNull().default(0),
    // 1 liked, -1 "not interested", 0 neither.
    feedback: integer("feedback").notNull().default(0),
    lastPlayedAt: text("last_played_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.trackKey] }),
    playedIdx: index("music_taste_tracks_played_idx").on(table.userId, table.lastPlayedAt),
  }),
);

/** Per-artist taste, keyed by the lead artist's normalized name. */
export const musicTasteArtists = sqliteTable(
  "music_taste_artists",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artistKey: text("artist_key").notNull(),
    name: text("name").notNull(),
    artistId: integer("artist_id"),
    affinity: real("affinity").notNull().default(0),
    plays: integer("plays").notNull().default(0),
    skips: integer("skips").notNull().default(0),
    // -1 hidden ("don't play"), 0 not.
    feedback: integer("feedback").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.artistKey] }),
  }),
);

/** Structured copy of what the audit and chat log channels receive, so staff
 * can filter by actor or target instead of scrolling Cherribot posts. Written
 * only while the matching channel log is on; no user FKs, because a
 * terminated account's history is exactly what a moderator looks up. */
export const staffLog = sqliteTable(
  "staff_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    type: text("type").notNull(),
    actorId: text("actor_id"),
    actorUsername: text("actor_username"),
    targetId: text("target_id"),
    targetUsername: text("target_username"),
    data: text("data").notNull().default("{}"),
    at: text("at").notNull(),
  },
  (table) => ({
    kindIdx: index("staff_log_kind_id_idx").on(table.kind, table.id),
    targetIdx: index("staff_log_target_id_idx").on(table.targetId, table.id),
  }),
);

/** Every risk decision (lib/intelligence.ts): sign-ups, logins, device
 * reports, text checks, watches and automatic bans, with the identifiers and
 * signals behind each. The staff dossier and feeds read it; kept 180 days.
 * No user FK: a deleted account's history is what a ban review needs. */
export const riskEvents = sqliteTable(
  "risk_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    event: text("event").notNull(),
    userId: text("user_id"),
    username: text("username"),
    did: text("did"),
    hw: text("hw"),
    fp: text("fp"),
    ip: text("ip"),
    asn: text("asn"),
    score: integer("score").notNull().default(0),
    action: text("action").notNull(),
    // 0 when risk_mode was "log": what would have happened, not what did.
    enforced: integer("enforced", { mode: "boolean" }).notNull().default(true),
    signals: text("signals").notNull().default("[]"),
    detail: text("detail"),
  },
  (table) => ({
    atIdx: index("risk_events_at_idx").on(table.at),
    userIdx: index("risk_events_user_idx").on(table.userId, table.at),
    ipIdx: index("risk_events_ip_idx").on(table.ip, table.at),
    didIdx: index("risk_events_did_idx").on(table.did, table.at),
    hwIdx: index("risk_events_hw_idx").on(table.hw, table.at),
    eventIdx: index("risk_events_event_idx").on(table.event, table.at),
  }),
);
