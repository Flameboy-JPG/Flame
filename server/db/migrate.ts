import { Database } from "bun:sqlite";
import {
  UsernameCollisionError,
  migrateUsernameCollation,
} from "../data/usernameCollation";
import { ipNetKey } from "../lib/request-ip";

// Custom tags and shop tags share two places beside a name (nameTagCap in
// server/lib/shopTags.ts). This takes off the shop tags past what an
// account's custom tags leave room for: the ones worn before the rule, and
// the ones a later role change pushed over, which nothing trims at the
// time. The first put on stay, and all of them are still owned.
export function sweepNameTagsPastCap(sqlite: Database): void {
  sqlite.run(`
    DELETE FROM user_equipped
    WHERE slot = 'name_tag'
      AND (
        SELECT COUNT(*) FROM user_equipped e
        WHERE e.user_id = user_equipped.user_id AND e.slot = 'name_tag'
          AND (e.equipped_at < user_equipped.equipped_at
            OR (e.equipped_at = user_equipped.equipped_at AND e.item_id < user_equipped.item_id))
      ) >= MAX(0, 2 - (
        SELECT COUNT(*) FROM custom_badges cb
        WHERE cb.id IN (SELECT badge_id FROM user_custom_badges WHERE user_id = user_equipped.user_id)
           OR cb.id IN (
             SELECT badge_id FROM role_custom_badges WHERE role_id = (
               SELECT ur.role_id FROM user_roles ur
               JOIN roles r ON r.id = ur.role_id
               WHERE ur.user_id = user_equipped.user_id
               ORDER BY r.position DESC LIMIT 1
             )
           )
      ))
  `);
}

/**
 * Idempotent boot-time schema evolution, run once per boot by the chat process
 * (server/index.ts). Every statement has to be safe to repeat. Deliberately
 * not rewritten as drizzle-kit migrations — that is a tracked follow-up.
 */
export async function runMigrations() {
  const sqlite = new Database("./server/data/db/cherri.db");
  try {
    const columns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('users')")) {
      if (Array.isArray(row) && row.length > 1) {
        columns.push(String(row[1]));
      } else if (row && typeof row === "object") {
        const name = (row as Record<string, unknown>).name || (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") {
          columns.push(name);
        }
      }
    }
    if (!columns.includes("banner")) {
      try {
        sqlite.run("ALTER TABLE users ADD COLUMN banner TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) {
          throw err;
        }
      }
    }
    if (!columns.includes("chat_banned_until")) {
      try {
        sqlite.run("ALTER TABLE users ADD COLUMN chat_banned_until TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    for (const [col, type] of [
      ["mute_reason", "TEXT"],
      ["ban_reason", "TEXT"],
      ["last_ip", "TEXT"],
      ["last_fingerprint", "TEXT"],
      ["activity_scope", "TEXT NOT NULL DEFAULT 'friends'"],
      ["email", "TEXT"],
      ["email_verified_at", "TEXT"],
      ["password_reset_token_hash", "TEXT"],
      ["password_reset_expires_at", "TEXT"],
      ["coins", "INTEGER NOT NULL DEFAULT 0"],
      ["account_number", "INTEGER"],
      ["plus_until", "TEXT"],
      ["stripe_customer_id", "TEXT"],
      ["stripe_subscription_id", "TEXT"],
      ["stripe_status", "TEXT"],
      ["stripe_period_end", "TEXT"],
      ["profile_views", "INTEGER NOT NULL DEFAULT 0"],
      ["card_gradient", "TEXT"],
      ["username_style", "TEXT"],
      ["username_changed_at", "TEXT"],
      ["ban_no_appeal", "INTEGER NOT NULL DEFAULT 0"],
      ["muted_by", "TEXT"],
      ["voice_muted", "INTEGER NOT NULL DEFAULT 0"],
      ["media_revoked", "INTEGER NOT NULL DEFAULT 0"],
      ["activity_blocked", "INTEGER NOT NULL DEFAULT 0"],
      ["tokens_valid_after", "INTEGER NOT NULL DEFAULT 0"],
      ["kept_token_hash", "TEXT"],
      ["last_seen_at", "TEXT"],
      ["reports_reset_at", "TEXT"],
      ["pronouns", "TEXT"],
      ["friend_requests_open", "INTEGER NOT NULL DEFAULT 1"],
      ["voice_muted_until", "TEXT"],
      ["trust_override", "TEXT"],
      ["device_ban_exempt", "INTEGER NOT NULL DEFAULT 0"],
      ["watched_until", "TEXT"],
      ["watch_reason", "TEXT"],
      ["terms_version", "TEXT"],
      ["terms_accepted_at", "TEXT"],
      ["dms_disabled", "INTEGER NOT NULL DEFAULT 0"],
    ] as const) {
      if (!columns.includes(col)) {
        try {
          sqlite.run(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
        } catch (err) {
          if (!String(err).includes("duplicate column")) throw err;
        }
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS channel_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `);
    const chanColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('channels')")) {
      if (Array.isArray(row) && row.length > 1) chanColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") chanColumns.push(name);
      }
    }
    const chanCols: Record<string, string> = {
      post_role_id: "INTEGER",
      view_role_id: "INTEGER",
      category_id: "INTEGER",
      position: "INTEGER NOT NULL DEFAULT 0",
      allow_media: "INTEGER NOT NULL DEFAULT 1",
      allow_any_link: "INTEGER NOT NULL DEFAULT 0",
      word_filter: "INTEGER NOT NULL DEFAULT 1",
      trusted_only: "INTEGER NOT NULL DEFAULT 0",
      slowmode: "INTEGER NOT NULL DEFAULT 0",
      kind: "TEXT NOT NULL DEFAULT 'text'",
      // Existing channels default to unlocked; /lock is opt-in per channel.
      locked: "INTEGER NOT NULL DEFAULT 0",
      view_tag: "TEXT",
    };
    for (const [col, type] of Object.entries(chanCols)) {
      if (!chanColumns.includes(col)) {
        try {
          sqlite.run(`ALTER TABLE channels ADD COLUMN ${col} ${type}`);
        } catch (err) {
          if (!String(err).includes("duplicate column")) throw err;
        }
      }
    }

    const msgColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('messages')")) {
      if (Array.isArray(row) && row.length > 1) {
        msgColumns.push(String(row[1]));
      } else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") msgColumns.push(name);
      }
    }
    if (!msgColumns.includes("image_url")) {
      try {
        sqlite.run("ALTER TABLE messages ADD COLUMN image_url TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // NULL means never edited, so old rows need no backfill.
    if (!msgColumns.includes("edited_at")) {
      try {
        sqlite.run("ALTER TABLE messages ADD COLUMN edited_at TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // Existing rows default to 0: history predates the flag, and rendering an
    // old @everyone as a real ping is exactly the spoofing this prevents.
    if (!msgColumns.includes("mentions_everyone")) {
      try {
        sqlite.run(
          "ALTER TABLE messages ADD COLUMN mentions_everyone INTEGER NOT NULL DEFAULT 0",
        );
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    if (!msgColumns.includes("mentions_staff")) {
      try {
        sqlite.run(
          "ALTER TABLE messages ADD COLUMN mentions_staff INTEGER NOT NULL DEFAULT 0",
        );
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)",
    );
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS filter_words (
        word TEXT PRIMARY KEY,
        added_by TEXT,
        created_at TEXT NOT NULL
      )
    `);
    for (const stmt of [
      "ALTER TABLE filter_words ADD COLUMN action TEXT",
      "ALTER TABLE filter_words ADD COLUMN match_mode TEXT NOT NULL DEFAULT 'auto'",
    ]) {
      try {
        sqlite.run(stmt);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        tracks_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    try {
      sqlite.run("ALTER TABLE playlists ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0");
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS playlists_public_idx ON playlists(is_public, owner_id)",
    );
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS playlist_collaborators (
        playlist_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (playlist_id, user_id),
        FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS music_taste_tracks (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_key TEXT NOT NULL,
        track_json TEXT NOT NULL,
        plays INTEGER NOT NULL DEFAULT 0,
        skips INTEGER NOT NULL DEFAULT 0,
        completions INTEGER NOT NULL DEFAULT 0,
        listen_s INTEGER NOT NULL DEFAULT 0,
        completion_ema REAL NOT NULL DEFAULT 0,
        feedback INTEGER NOT NULL DEFAULT 0,
        last_played_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, track_key)
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS music_taste_tracks_played_idx ON music_taste_tracks(user_id, last_played_at)",
    );
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS music_taste_artists (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        artist_key TEXT NOT NULL,
        name TEXT NOT NULL,
        artist_id INTEGER,
        affinity REAL NOT NULL DEFAULT 0,
        plays INTEGER NOT NULL DEFAULT 0,
        skips INTEGER NOT NULL DEFAULT 0,
        feedback INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, artist_key)
      )
    `);
    // Created before the messages.poll_id ALTER below, which references it —
    // same ordering the playlists table above relies on.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS polls (
        id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        options_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        closed_at TEXT,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS poll_votes (
        poll_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        option_idx INTEGER NOT NULL,
        voted_at TEXT NOT NULL,
        PRIMARY KEY (poll_id, user_id),
        FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    const msgShareCols: Record<string, string> = {
      track_share_json: "TEXT",
      shared_playlist_id: "TEXT REFERENCES playlists(id) ON DELETE SET NULL",
      party_invite_json: "TEXT",
      link_check_json: "TEXT",
      poll_id: "TEXT REFERENCES polls(id) ON DELETE SET NULL",
      casino_json: "TEXT",
      play_json: "TEXT",
    };
    for (const [col, type] of Object.entries(msgShareCols)) {
      if (!msgColumns.includes(col)) {
        try {
          sqlite.run(`ALTER TABLE messages ADD COLUMN ${col} ${type}`);
        } catch (err) {
          if (!String(err).includes("duplicate column")) throw err;
        }
      }
    }

    // The profile card shows a per-user count of channel messages. `room` is in
    // the index so the count never touches the table: with from_user_id alone
    // every one of the user's rows was fetched just to read its room, which on
    // the bot's half of the table blocked the process for seconds per profile
    // open. It also serves every lookup the old single-column index did, so
    // that one goes. The first boot after this ships builds it with one full
    // table scan.
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS messages_from_user_room_idx ON messages(from_user_id, room)",
    );
    sqlite.run("DROP INDEX IF EXISTS messages_from_user_idx");

    // roomForPoll (every vote, close and delete) and the poll delete route's
    // UPDATE ... WHERE poll_id both full-scanned messages. Partial so it only
    // holds poll messages and costs nothing on ordinary inserts. The first
    // boot after this ships builds it with one full table scan.
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS messages_poll_id_idx ON messages(poll_id) WHERE poll_id IS NOT NULL",
    );

    // FTS5 index over message content for /api/chat/search. External-content
    // table (content='messages') avoids duplicating message text on disk;
    // triggers keep it in sync so search stays O(log n) instead of a LIKE scan.
    const ftsExisted = !!sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='messages_fts'")
      .get();
    sqlite.run(
      `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, content='messages', content_rowid='id')`,
    );
    sqlite.run(`
      CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
      END
    `);
    sqlite.run(`
      CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
      END
    `);
    // OF content: without it every update of any column re-indexed the row, so
    // reassigning a deleted account's posts, or resetting an avatar on every
    // old message, paid for two index writes per row with the text unchanged.
    // Dropped and recreated because IF NOT EXISTS would keep the wide trigger
    // on a database that already has one; in one transaction so no other
    // connection can update a message while the trigger is missing.
    sqlite.transaction(() => {
      sqlite.run("DROP TRIGGER IF EXISTS messages_fts_au");
      sqlite.run(`
        CREATE TRIGGER messages_fts_au AFTER UPDATE OF content ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
          INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
        END
      `);
    })();
    if (!ftsExisted) {
      sqlite.run(`INSERT INTO messages_fts(rowid, content) SELECT id, content FROM messages`);
    }

    sqlite.run(`
      CREATE TABLE IF NOT EXISTS roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        color TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        permissions INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `);
    // View Activity (1 << 22) was split off Manage Profiles (1 << 21). The
    // boot that adds users.activity_blocked gives it to every role holding
    // Manage Profiles, so admins keep the console; later boots find the
    // column and leave roles alone, so an owner can still untick it.
    if (!columns.includes("activity_blocked")) {
      sqlite.run(
        "UPDATE roles SET permissions = permissions | 4194304 WHERE permissions & 2097152 != 0",
      );
    }
    const roleColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('roles')")) {
      if (Array.isArray(row) && row.length > 1) roleColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") roleColumns.push(name);
      }
    }
    if (!roleColumns.includes("badges")) {
      try {
        sqlite.run("ALTER TABLE roles ADD COLUMN badges TEXT NOT NULL DEFAULT '[]'");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_roles (
        user_id TEXT NOT NULL,
        role_id INTEGER NOT NULL,
        PRIMARY KEY (user_id, role_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS custom_badges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        icon TEXT,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      )
    `);
    const customBadgeColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('custom_badges')")) {
      if (Array.isArray(row) && row.length > 1) customBadgeColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") customBadgeColumns.push(name);
      }
    }
    if (!customBadgeColumns.includes("color")) {
      try {
        sqlite.run("ALTER TABLE custom_badges ADD COLUMN color TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // This used to be an unconditional DROP, paired with the CREATE TABLE IF
    // NOT EXISTS further down. Since the migration block runs on every boot,
    // that silently wiped every directly-granted user tag each time the server
    // restarted -- and under `bun --watch` that is every file save, which is
    // why the tags looked like they "didn't persist". It was presumably a
    // one-off to force the table's shape and then never removed.
    //
    // Kept as a *conditional* rebuild so a database still carrying the old
    // shape gets healed, rather than failing inserts forever: the table is only
    // dropped when its columns are not exactly (user_id, badge_id).
    const userBadgeColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('user_custom_badges')")) {
      if (Array.isArray(row) && row.length > 1) userBadgeColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name = (row as Record<string, unknown>).name;
        if (typeof name === "string") userBadgeColumns.push(name);
      }
    }
    const wrongShape =
      userBadgeColumns.length > 0 &&
      !(
        userBadgeColumns.length === 2 &&
        userBadgeColumns.includes("user_id") &&
        userBadgeColumns.includes("badge_id")
      );
    if (wrongShape) sqlite.run(`DROP TABLE IF EXISTS user_custom_badges`);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS role_custom_badges (
        role_id INTEGER NOT NULL,
        badge_id INTEGER NOT NULL,
        PRIMARY KEY (role_id, badge_id),
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
        FOREIGN KEY (badge_id) REFERENCES custom_badges(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS channel_post_roles (
        channel_name TEXT NOT NULL,
        role_id INTEGER NOT NULL,
        PRIMARY KEY (channel_name, role_id),
        FOREIGN KEY (channel_name) REFERENCES channels(name) ON DELETE CASCADE,
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS channel_view_roles (
        channel_name TEXT NOT NULL,
        role_id INTEGER NOT NULL,
        PRIMARY KEY (channel_name, role_id),
        FOREIGN KEY (channel_name) REFERENCES channels(name) ON DELETE CASCADE,
        FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
      )
    `);
    try {
      const oldRoleRows = sqlite.query(
        "SELECT name, post_role_id, view_role_id FROM channels WHERE post_role_id IS NOT NULL OR view_role_id IS NOT NULL",
      ) as unknown as { name: string; post_role_id: number | null; view_role_id: number | null }[];
      for (const row of oldRoleRows) {
        if (row.post_role_id != null) {
          sqlite.run(
            "INSERT OR IGNORE INTO channel_post_roles (channel_name, role_id) VALUES (?, ?)",
            [row.name, row.post_role_id],
          );
        }
        if (row.view_role_id != null) {
          sqlite.run(
            "INSERT OR IGNORE INTO channel_view_roles (channel_name, role_id) VALUES (?, ?)",
            [row.name, row.view_role_id],
          );
        }
      }
    } catch {
      // Backfill of view roles is best-effort; the table may predate them.
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'dm',
        name TEXT,
        owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS conversation_members (
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        last_read_at TEXT,
        accepted INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (conversation_id, user_id),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    for (const col of ["deleted_at TEXT", "last_message_at TEXT"]) {
      try {
        sqlite.run(`ALTER TABLE conversations ADD COLUMN ${col}`);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // An older build had a dm_declines of another shape (sender_id/recipient_id
    // evidence snapshots). Park it rather than drop it, so CREATE below makes the new one.
    {
      const cols = (sqlite.query("PRAGMA table_info('dm_declines')").all() as { name: string }[]).map((c) => c.name);
      if (cols.length && !cols.includes("from_user_id")) {
        sqlite.run("DROP TABLE IF EXISTS dm_declines_legacy");
        sqlite.run("ALTER TABLE dm_declines RENAME TO dm_declines_legacy");
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS dm_declines (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS dm_flags (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        message_id TEXT,
        sender_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        reporter_id TEXT,
        source TEXT NOT NULL,
        labels TEXT NOT NULL DEFAULT '[]',
        score REAL NOT NULL DEFAULT 0,
        excerpt TEXT NOT NULL,
        context_json TEXT NOT NULL DEFAULT '[]',
        image_url TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS dm_safety_notices (
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, user_id, kind)
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS dm_deleted_messages (
        id INTEGER PRIMARY KEY,
        conversation_id TEXT,
        from_user_id TEXT NOT NULL,
        username TEXT NOT NULL,
        content TEXT NOT NULL,
        image_url TEXT,
        sent_at TEXT NOT NULL,
        edited_at TEXT,
        reply_to_id INTEGER,
        deleted_by TEXT NOT NULL,
        deleted_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS email_verifications (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )
    `);
    for (const stmt of [
      "CREATE INDEX IF NOT EXISTS conversations_last_message_at_idx ON conversations(last_message_at)",
      "CREATE INDEX IF NOT EXISTS dm_declines_user_from_idx ON dm_declines(user_id, from_user_id)",
      "CREATE INDEX IF NOT EXISTS dm_flags_status_created_idx ON dm_flags(status, created_at)",
      "CREATE INDEX IF NOT EXISTS dm_flags_conversation_idx ON dm_flags(conversation_id)",
      "CREATE INDEX IF NOT EXISTS dm_safety_notices_user_idx ON dm_safety_notices(user_id, created_at)",
      "CREATE INDEX IF NOT EXISTS dm_deleted_messages_from_user_idx ON dm_deleted_messages(from_user_id, id)",
      "CREATE INDEX IF NOT EXISTS dm_deleted_messages_conversation_idx ON dm_deleted_messages(conversation_id, id)",
      "CREATE INDEX IF NOT EXISTS email_verifications_user_id_idx ON email_verifications(user_id)",
    ]) {
      sqlite.run(stmt);
    }
    const cmColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('conversation_members')")) {
      if (Array.isArray(row) && row.length > 1) cmColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") cmColumns.push(name);
      }
    }
    if (!cmColumns.includes("accepted")) {
      try {
        sqlite.run(
          "ALTER TABLE conversation_members ADD COLUMN accepted INTEGER NOT NULL DEFAULT 1",
        );
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    if (!cmColumns.includes("hidden_at")) {
      try {
        sqlite.run("ALTER TABLE conversation_members ADD COLUMN hidden_at TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS image_hash_blocklist (
        hash TEXT PRIMARY KEY,
        reason TEXT,
        uploader_id TEXT,
        uploader_username TEXT,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS message_reactions (
        message_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (message_id, user_id, emoji),
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS ai_usage_daily (
        actor_id TEXT NOT NULL,
        day TEXT NOT NULL,
        user_id TEXT,
        tier TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        input_chars INTEGER NOT NULL DEFAULT 0,
        images INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, day),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS roms (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        system TEXT NOT NULL,
        filename TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS cloud_saves (
        user_id TEXT PRIMARY KEY,
        ls TEXT NOT NULL,
        idb TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    const cloudSaveColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('cloud_saves')")) {
      if (Array.isArray(row) && row.length > 1) cloudSaveColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") cloudSaveColumns.push(name);
      }
    }
    if (!cloudSaveColumns.includes("idb")) {
      try {
        sqlite.run("ALTER TABLE cloud_saves ADD COLUMN idb TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS cloud_save_origins (
        user_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        ls TEXT NOT NULL,
        idb TEXT,
        hash TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, origin),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS hardware_bans (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL UNIQUE,
        reason TEXT,
        banned_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    // Added after the table shipped, so existing installs need the ALTER.
    const hwBanColumns = (
      sqlite.query("PRAGMA table_info('hardware_bans')").all() as { name: string }[]
    ).map((c) => c.name);
    if (!hwBanColumns.includes("no_appeal")) {
      try {
        sqlite.run("ALTER TABLE hardware_bans ADD COLUMN no_appeal INTEGER NOT NULL DEFAULT 0");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    if (!hwBanColumns.includes("expires_at")) {
      try {
        sqlite.run("ALTER TABLE hardware_bans ADD COLUMN expires_at TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    if (!hwBanColumns.includes("source_user_id")) {
      try {
        sqlite.run("ALTER TABLE hardware_bans ADD COLUMN source_user_id TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS hardware_bans_source_idx ON hardware_bans(source_user_id)",
    );
    // IP intelligence gate (server/lib/intelligence.ts): the mod-managed
    // allowlist, the provider verdict cache, and the log of refused signups.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS ip_allowlist (
        id TEXT PRIMARY KEY,
        ip TEXT NOT NULL UNIQUE,
        note TEXT,
        added_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS ip_intelligence_cache (
        ip TEXT PRIMARY KEY,
        blocked INTEGER NOT NULL DEFAULT 0,
        score INTEGER NOT NULL DEFAULT 0,
        reasons TEXT NOT NULL DEFAULT '[]',
        asn TEXT,
        asn_name TEXT,
        checked_at TEXT NOT NULL
      )
    `);
    const ipCacheColumns = (
      sqlite.query("PRAGMA table_info('ip_intelligence_cache')").all() as { name: string }[]
    ).map((c) => c.name);
    for (const col of ["asn_type", "company_type", "country", "region", "city", "timezone", "route", "privacy", "provider", "fresh_until"]) {
      if (ipCacheColumns.includes(col)) continue;
      try {
        sqlite.run(`ALTER TABLE ip_intelligence_cache ADD COLUMN ${col} TEXT`);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // Every risk decision, for the staff dossier and feeds (lib/intelligence.ts).
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS risk_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        event TEXT NOT NULL,
        user_id TEXT,
        username TEXT,
        did TEXT,
        hw TEXT,
        fp TEXT,
        ip TEXT,
        asn TEXT,
        score INTEGER NOT NULL DEFAULT 0,
        action TEXT NOT NULL,
        enforced INTEGER NOT NULL DEFAULT 1,
        signals TEXT NOT NULL DEFAULT '[]',
        detail TEXT
      )
    `);
    for (const stmt of [
      "CREATE INDEX IF NOT EXISTS risk_events_at_idx ON risk_events(at)",
      "CREATE INDEX IF NOT EXISTS risk_events_user_idx ON risk_events(user_id, at)",
      "CREATE INDEX IF NOT EXISTS risk_events_ip_idx ON risk_events(ip, at)",
      "CREATE INDEX IF NOT EXISTS risk_events_did_idx ON risk_events(did, at)",
      "CREATE INDEX IF NOT EXISTS risk_events_hw_idx ON risk_events(hw, at)",
      // The staff feeds and stats read one kind of event over a time range.
      "CREATE INDEX IF NOT EXISTS risk_events_event_idx ON risk_events(event, at)",
      // Partial: almost nobody is watched, and the watch list reads only them.
      "CREATE INDEX IF NOT EXISTS users_watched_idx ON users(watched_until) WHERE watched_until IS NOT NULL",
    ]) {
      sqlite.run(stmt);
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS blocked_signups (
        id TEXT PRIMARY KEY,
        ip TEXT NOT NULL,
        username TEXT,
        fingerprint TEXT,
        reasons TEXT NOT NULL DEFAULT '[]',
        score INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS warnings (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        issued_by TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'warn',
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    const warningColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('warnings')")) {
      if (Array.isArray(row) && row.length > 1) warningColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") warningColumns.push(name);
      }
    }
    if (!warningColumns.includes("kind")) {
      try {
        sqlite.run("ALTER TABLE warnings ADD COLUMN kind TEXT NOT NULL DEFAULT 'warn'");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    for (const col of ["excused_at", "excused_by"]) {
      if (warningColumns.includes(col)) continue;
      try {
        sqlite.run(`ALTER TABLE warnings ADD COLUMN ${col} TEXT`);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS audit_log_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        channel_name TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS chat_log_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        channel_name TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS staff_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        type TEXT NOT NULL,
        actor_id TEXT,
        actor_username TEXT,
        target_id TEXT,
        target_username TEXT,
        data TEXT NOT NULL DEFAULT '{}',
        at TEXT NOT NULL
      )
    `);
    sqlite.run("CREATE INDEX IF NOT EXISTS staff_log_kind_id_idx ON staff_log(kind, id)");
    sqlite.run("CREATE INDEX IF NOT EXISTS staff_log_target_id_idx ON staff_log(target_id, id)");
    // Word filter hits, reviewed in the Filter tab like reports.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS filter_hits (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        room TEXT NOT NULL,
        content TEXT NOT NULL,
        words TEXT NOT NULL,
        action TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'message',
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_by TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS filter_hits_status_created_idx ON filter_hits(status, created_at)",
    );
    // Device history for the alt list. Seeded once from each account's last
    // login fingerprint, the only history there was before this table.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_devices (
        user_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        PRIMARY KEY (user_id, fingerprint),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS user_devices_fingerprint_idx ON user_devices(fingerprint)",
    );
    sqlite.run(`
      INSERT OR IGNORE INTO user_devices (user_id, fingerprint, first_seen, last_seen)
      SELECT id, last_fingerprint, updated_at, updated_at FROM users
      WHERE last_fingerprint IS NOT NULL AND last_fingerprint != ''
        AND NOT EXISTS (SELECT 1 FROM user_devices)
    `);
    // Network history, for the alt suggestions a ban offers: a device match
    // alone catches strangers on identical school laptops. Seeded once from
    // each account's last login IP, the only history there was before this.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_ips (
        user_id TEXT NOT NULL,
        ip TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        PRIMARY KEY (user_id, ip),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run("CREATE INDEX IF NOT EXISTS user_ips_ip_idx ON user_ips(ip)");
    sqlite.run(`
      INSERT OR IGNORE INTO user_ips (user_id, ip, first_seen, last_seen)
      SELECT id, last_ip, updated_at, updated_at FROM users
      WHERE last_ip IS NOT NULL AND last_ip != ''
        AND NOT EXISTS (SELECT 1 FROM user_ips)
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_activity_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT,
        at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS user_activity_log_user_idx ON user_activity_log(user_id, id)",
    );
    // Self-deletion waits here for 7 days so staff can still act on the
    // account. No foreign key to users: the row outlives the account as the
    // record that it was deleted.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS account_deletions (
        user_id TEXT PRIMARY KEY,
        requested_at TEXT NOT NULL,
        due_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by TEXT,
        decided_at TEXT
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS account_deletion_votes (
        user_id TEXT NOT NULL,
        staff_id TEXT NOT NULL,
        vote TEXT NOT NULL DEFAULT 'deny',
        at TEXT NOT NULL,
        PRIMARY KEY (user_id, staff_id)
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS site_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        chat_locked INTEGER NOT NULL DEFAULT 0,
        signups_paused_until TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    for (const stmt of [
      "ALTER TABLE site_settings ADD COLUMN word_filter_enabled INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE site_settings ADD COLUMN word_filter_action TEXT NOT NULL DEFAULT 'block'",
      "ALTER TABLE site_settings ADD COLUMN word_filter_message TEXT",
      "ALTER TABLE site_settings ADD COLUMN automod_enabled INTEGER NOT NULL DEFAULT 1",
      "ALTER TABLE site_settings ADD COLUMN voice_locked INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE site_settings ADD COLUMN risk_mode TEXT NOT NULL DEFAULT 'log'",
      "ALTER TABLE site_settings ADD COLUMN dm_access TEXT NOT NULL DEFAULT 'off'",
      "ALTER TABLE site_settings ADD COLUMN play_access TEXT NOT NULL DEFAULT 'off'",
    ]) {
      try {
        sqlite.run(stmt);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_custom_badges (
        user_id TEXT NOT NULL,
        badge_id INTEGER NOT NULL,
        PRIMARY KEY (user_id, badge_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (badge_id) REFERENCES custom_badges(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS coin_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        delta INTEGER NOT NULL,
        reason TEXT NOT NULL,
        ref_id TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS coin_ledger_user_created_idx ON coin_ledger(user_id, created_at)",
    );
    // Escrow and secret state for #casino games. The public card lives on
    // messages.casino_json; nothing in `state` ever reaches a client. The
    // partial unique index is the backstop for "one live blackjack / mines /
    // crash bet per user" if two start requests race.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS casino_games (
        id TEXT PRIMARY KEY,
        game TEXT NOT NULL,
        room TEXT NOT NULL,
        message_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        opponent_id TEXT,
        stake INTEGER NOT NULL,
        status TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT '{}',
        payout INTEGER NOT NULL DEFAULT 0,
        winner_id TEXT,
        deadline_at TEXT,
        created_at TEXT NOT NULL,
        settled_at TEXT
      )
    `);
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS casino_games_message_idx ON casino_games(message_id)",
    );
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS casino_games_live_idx ON casino_games(deadline_at) WHERE status IN ('open','active')",
    );
    sqlite.run(
      "CREATE UNIQUE INDEX IF NOT EXISTS casino_games_one_active_idx ON casino_games(user_id, game) WHERE status = 'active' AND game IN ('blackjack','mines','crash')",
    );
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS play_matches (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        game TEXT NOT NULL,
        status TEXT NOT NULL,
        visibility TEXT NOT NULL,
        board TEXT,
        stake INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT '{}',
        version INTEGER NOT NULL DEFAULT 0,
        result TEXT,
        kicked TEXT NOT NULL DEFAULT '[]',
        deadline_at TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS play_seats (
        match_id TEXT NOT NULL,
        seat INTEGER NOT NULL,
        user_id TEXT,
        guest_id TEXT,
        name TEXT NOT NULL,
        username TEXT,
        pfp TEXT,
        left_at TEXT,
        place INTEGER,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (match_id, seat)
      )
    `);
    for (const stmt of [
      "ALTER TABLE play_matches ADD COLUMN thread TEXT",
      "ALTER TABLE play_matches ADD COLUMN card_message_id INTEGER",
      "ALTER TABLE play_matches ADD COLUMN ranked INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE play_matches ADD COLUMN pair_key TEXT",
      "ALTER TABLE play_seats ADD COLUMN rating_delta INTEGER",
      "ALTER TABLE play_matches ADD COLUMN turn_seconds INTEGER",
      "ALTER TABLE play_matches ADD COLUMN acted_at TEXT",
      "ALTER TABLE play_matches ADD COLUMN same_network_seats INTEGER",
    ]) {
      try {
        sqlite.run(stmt);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    for (const stmt of [
      // A code is only taken while its match is live, so five characters go round.
      "CREATE UNIQUE INDEX IF NOT EXISTS play_matches_code_idx ON play_matches(code) WHERE status IN ('lobby','active')",
      "CREATE INDEX IF NOT EXISTS play_matches_deadline_idx ON play_matches(deadline_at) WHERE status IN ('lobby','active')",
      "CREATE INDEX IF NOT EXISTS play_matches_public_idx ON play_matches(created_at) WHERE visibility = 'public' AND status IN ('lobby','active')",
      "CREATE INDEX IF NOT EXISTS play_matches_ended_idx ON play_matches(ended_at) WHERE ended_at IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_seats_user_idx ON play_seats(user_id, match_id) WHERE user_id IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_seats_guest_idx ON play_seats(guest_id, match_id) WHERE guest_id IS NOT NULL",
      `CREATE TABLE IF NOT EXISTS play_scores (
        id TEXT PRIMARY KEY,
        game TEXT NOT NULL,
        board TEXT NOT NULL,
        user_id TEXT,
        guest_id TEXT,
        value INTEGER NOT NULL,
        match_id TEXT NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0,
        at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS play_ratings (
        user_id TEXT NOT NULL,
        game TEXT NOT NULL,
        rating INTEGER NOT NULL DEFAULT 1000,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        draws INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, game)
      )`,
      `CREATE TABLE IF NOT EXISTS play_prizes (
        week TEXT NOT NULL,
        game TEXT NOT NULL,
        board TEXT NOT NULL,
        rank INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (week, game, board, rank)
      )`,
      // Every board build reads one of these rather than the table, because a build
      // blocks the process (routes/play.ts).
      "CREATE INDEX IF NOT EXISTS play_scores_board_idx ON play_scores(game, board, value, user_id, at) WHERE user_id IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_scores_game_at_idx ON play_scores(game, at, user_id, value, claimed) WHERE user_id IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_scores_guest_idx ON play_scores(guest_id) WHERE guest_id IS NOT NULL",
      // One ranked attempt per account on a once-a-day puzzle, whatever the code above does.
      "CREATE UNIQUE INDEX IF NOT EXISTS play_scores_once_idx ON play_scores(game, board, user_id) WHERE game = 'dailyword' AND user_id IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_ratings_board_idx ON play_ratings(game, rating, user_id, wins, losses, draws)",
      "CREATE INDEX IF NOT EXISTS play_matches_ranked_idx ON play_matches(game, ended_at) WHERE ranked = 1 AND ended_at IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS play_matches_pair_idx ON play_matches(pair_key, started_at) WHERE pair_key IS NOT NULL",
      `CREATE TABLE IF NOT EXISTS play_rating_log (
        match_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        opp_id TEXT NOT NULL,
        game TEXT NOT NULL,
        delta INTEGER NOT NULL,
        at TEXT NOT NULL,
        refunded_at TEXT,
        PRIMARY KEY (match_id, user_id)
      )`,
      "CREATE INDEX IF NOT EXISTS play_rating_log_opp_idx ON play_rating_log(opp_id, game)",
      "CREATE INDEX IF NOT EXISTS play_rating_log_at_idx ON play_rating_log(at)",
      `CREATE TABLE IF NOT EXISTS chess_reviews (
        match_id TEXT NOT NULL,
        seat INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        white INTEGER NOT NULL,
        moves TEXT NOT NULL,
        spent TEXT,
        rating INTEGER,
        opp_rating INTEGER,
        place INTEGER,
        counted INTEGER,
        near INTEGER,
        slips INTEGER,
        t1 INTEGER,
        t3 INTEGER,
        acpl INTEGER,
        hard_seen INTEGER,
        hard_hit INTEGER,
        blunders INTEGER,
        plies TEXT,
        engine TEXT,
        at TEXT NOT NULL,
        PRIMARY KEY (match_id, seat)
      )`,
      "CREATE INDEX IF NOT EXISTS chess_reviews_status_idx ON chess_reviews(status, at)",
      "CREATE INDEX IF NOT EXISTS chess_reviews_user_idx ON chess_reviews(user_id, at)",
    ])
      sqlite.run(stmt);
    for (const stmt of ["ALTER TABLE chess_reviews ADD COLUMN near INTEGER", "ALTER TABLE chess_reviews ADD COLUMN slips INTEGER"]) {
      try {
        sqlite.run(stmt);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    // Ranked games from before reviews existed, while their matches are still around. An
    // aborted game never reaches 20 moves (REVIEW_MIN_PLIES), so that takes care of those.
    // First boot only, and OR IGNORE, as with the rating log below.
    if (!sqlite.query("SELECT 1 FROM chess_reviews LIMIT 1").get())
      sqlite.run(`
        INSERT OR IGNORE INTO chess_reviews (match_id, seat, user_id, white, moves, place, at)
        SELECT m.id, s.seat, s.user_id, json_extract(m.state, '$.white') = s.seat, json_extract(m.state, '$.moves'), s.place, COALESCE(m.ended_at, m.started_at, m.created_at)
        FROM play_matches m
        JOIN play_seats s ON s.match_id = m.id
        WHERE m.game = 'chess' AND m.status = 'done' AND m.ranked = 1 AND s.user_id IS NOT NULL
          AND json_array_length(m.state, '$.moves') >= 20
      `);
    // Games from before the log existed, while their seats are still around. Only on the
    // first boot with an empty log, so it isn't a join over play_seats on every restart.
    // OR IGNORE because v3 and v3-media both run this when they boot together.
    if (!sqlite.query("SELECT 1 FROM play_rating_log LIMIT 1").get())
      sqlite.run(`
        INSERT OR IGNORE INTO play_rating_log (match_id, user_id, opp_id, game, delta, at)
        SELECT s.match_id, s.user_id, o.user_id, m.game, s.rating_delta, COALESCE(m.ended_at, m.started_at, m.created_at)
        FROM play_seats s
        JOIN play_seats o ON o.match_id = s.match_id AND o.seat != s.seat
        JOIN play_matches m ON m.id = s.match_id
        WHERE s.rating_delta IS NOT NULL AND s.user_id IS NOT NULL AND o.user_id IS NOT NULL
      `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS achievements (
        user_id TEXT NOT NULL,
        code TEXT NOT NULL,
        unlocked_at TEXT NOT NULL,
        PRIMARY KEY (user_id, code),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS shop_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        sub TEXT,
        price_coins INTEGER NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_inventory (
        user_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        PRIMARY KEY (user_id, item_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_equipped (
        user_id TEXT NOT NULL,
        slot TEXT NOT NULL,
        item_id TEXT NOT NULL,
        equipped_at TEXT NOT NULL,
        PRIMARY KEY (user_id, slot, item_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // user_equipped used to key on (user_id, slot), which capped every slot at
    // one item; name tags now allow two. SQLite cannot change a primary key in
    // place, so a table still on the old key is rebuilt.
    const equippedCols = sqlite
      .query("PRAGMA table_info('user_equipped')")
      .all() as { name: string; pk: number }[];
    if (!equippedCols.some((c) => c.name === "item_id" && c.pk > 0)) {
      sqlite.run("BEGIN");
      try {
        sqlite.run(`
          CREATE TABLE user_equipped_next (
            user_id TEXT NOT NULL,
            slot TEXT NOT NULL,
            item_id TEXT NOT NULL,
            equipped_at TEXT NOT NULL,
            PRIMARY KEY (user_id, slot, item_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `);
        sqlite.run(
          "INSERT INTO user_equipped_next SELECT user_id, slot, item_id, equipped_at FROM user_equipped",
        );
        sqlite.run("DROP TABLE user_equipped");
        sqlite.run("ALTER TABLE user_equipped_next RENAME TO user_equipped");
        sqlite.run("COMMIT");
      } catch (err) {
        sqlite.run("ROLLBACK");
        throw err;
      }
    }
    sweepNameTagsPastCap(sqlite);
    try {
      sqlite.run("ALTER TABLE shop_items ADD COLUMN created_by TEXT");
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
    try {
      sqlite.run("ALTER TABLE shop_items ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
    try {
      sqlite.run("ALTER TABLE shop_items ADD COLUMN collection_id TEXT");
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS shop_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        starts_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS view_as_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        status INTEGER
      )
    `);
    sqlite.run("CREATE INDEX IF NOT EXISTS view_as_log_user_idx ON view_as_log(user_id, id)");
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS profile_view_log (
        profile_user_id TEXT NOT NULL,
        viewer_user_id TEXT NOT NULL,
        last_viewed_at TEXT NOT NULL,
        PRIMARY KEY (profile_user_id, viewer_user_id)
      )
    `);
    // Backfill account_number by createdAt order. Runs on every boot but
    // only touches rows that don't already have one, so it's cheap after the
    // first pass.
    try {
      sqlite.run(`
        UPDATE users
        SET account_number = (
          SELECT COUNT(*) FROM users u2
          WHERE u2.created_at <= users.created_at
        )
        WHERE account_number IS NULL
      `);
    } catch { /* ignore on empty db */ }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS ban_appeals (
        id TEXT PRIMARY KEY,
        username TEXT,
        email TEXT,
        ip TEXT NOT NULL,
        fingerprint TEXT,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      )
    `);
    // An appeal against one of CherriBot's infractions names it. Unique so an
    // infraction can be appealed once; SQLite lets ban appeals share NULL.
    const appealColumns = (
      sqlite.query("PRAGMA table_info('ban_appeals')").all() as { name: string }[]
    ).map((c) => c.name);
    if (!appealColumns.includes("warning_id")) {
      try {
        sqlite.run("ALTER TABLE ban_appeals ADD COLUMN warning_id TEXT");
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    for (const col of ["ban_reason", "ban_key"]) {
      if (appealColumns.includes(col)) continue;
      try {
        sqlite.run(`ALTER TABLE ban_appeals ADD COLUMN ${col} TEXT`);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }
    sqlite.run(
      "CREATE UNIQUE INDEX IF NOT EXISTS ban_appeals_warning_idx ON ban_appeals(warning_id)",
    );
    sqlite.run(
      "CREATE UNIQUE INDEX IF NOT EXISTS ban_appeals_ban_key_idx ON ban_appeals(ban_key)",
    );
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS message_reports (
        id TEXT PRIMARY KEY,
        message_id INTEGER NOT NULL,
        reporter_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'other',
        reported_user_id TEXT,
        conversation_id TEXT,
        snapshot TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_by TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL,
        assistant TEXT,
        FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // Reports gained evidence columns: they used to store only a message id and
    // resolve the content by live lookup, so a deleted message (or a declined
    // DM, which deletes the whole room) left the moderator with nothing.
    const reportColumns: string[] = [];
    for (const row of sqlite.query("PRAGMA table_info('message_reports')")) {
      if (Array.isArray(row) && row.length > 1) reportColumns.push(String(row[1]));
      else if (row && typeof row === "object") {
        const name =
          (row as Record<string, unknown>).name ||
          (row as Record<string, unknown>)["NAME"];
        if (typeof name === "string") reportColumns.push(name);
      }
    }
    for (const [column, ddl] of [
      ["category", "category TEXT NOT NULL DEFAULT 'other'"],
      ["reported_user_id", "reported_user_id TEXT"],
      ["conversation_id", "conversation_id TEXT"],
      ["snapshot", "snapshot TEXT NOT NULL DEFAULT '[]'"],
      ["assistant", "assistant TEXT"],
    ] as const) {
      if (reportColumns.includes(column)) continue;
      try {
        sqlite.run(`ALTER TABLE message_reports ADD COLUMN ${ddl}`);
      } catch (err) {
        if (!String(err).includes("duplicate column")) throw err;
      }
    }

    // Directional user blocks (see server/lib/blocks.ts). The unique pair index
    // keeps a double-block from creating duplicate rows; enforcement checks both
    // directions.
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS user_blocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        blocker_id TEXT NOT NULL,
        blocked_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);

    // Indices for hot query paths (chat cursor pagination, permission
    // lookups, session/friend lookups by user, audit log queries) — none of
    // this data is migrated via drizzle-kit, so indices are created here
    // alongside the rest of the ad-hoc schema evolution above.
    for (const stmt of [
      "CREATE INDEX IF NOT EXISTS messages_room_id_idx ON messages(room, id)",
      "CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id)",
      "CREATE INDEX IF NOT EXISTS friends_user_one_id_idx ON friends(user_one_id)",
      "CREATE INDEX IF NOT EXISTS friends_user_two_id_idx ON friends(user_two_id)",
      "CREATE INDEX IF NOT EXISTS conversation_members_user_id_idx ON conversation_members(user_id)",
      "CREATE UNIQUE INDEX IF NOT EXISTS user_blocks_pair_idx ON user_blocks(blocker_id, blocked_id)",
      "CREATE INDEX IF NOT EXISTS user_blocks_blocker_id_idx ON user_blocks(blocker_id)",
      "CREATE INDEX IF NOT EXISTS user_blocks_blocked_id_idx ON user_blocks(blocked_id)",
      "CREATE INDEX IF NOT EXISTS blocked_signups_created_at_idx ON blocked_signups(created_at)",
      "CREATE INDEX IF NOT EXISTS blocked_signups_ip_idx ON blocked_signups(ip)",
      "CREATE INDEX IF NOT EXISTS warnings_user_created_idx ON warnings(user_id, created_at)",
      // Added for scale: each of these backed a full-table scan on a route
      // that runs per request or per keystroke (see the plan in git history).
      "CREATE INDEX IF NOT EXISTS users_display_idx ON users(display)",
      "CREATE INDEX IF NOT EXISTS users_chat_banned_idx ON users(chat_banned_until) WHERE chat_banned_until IS NOT NULL",
      // The 30 s voice-mute sweep (lib/voiceMute.ts) read every account without it.
      "CREATE INDEX IF NOT EXISTS users_voice_muted_until_idx ON users(voice_muted_until) WHERE voice_muted_until IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS users_last_fingerprint_idx ON users(last_fingerprint)",
      "CREATE INDEX IF NOT EXISTS playlists_owner_idx ON playlists(owner_id)",
      "CREATE INDEX IF NOT EXISTS playlist_collaborators_user_idx ON playlist_collaborators(user_id)",
      "CREATE INDEX IF NOT EXISTS message_reports_status_created_idx ON message_reports(status, created_at)",
      "CREATE INDEX IF NOT EXISTS roms_user_idx ON roms(user_id)",
      // /api/mod/ai-usage reads only the staff rows of the last 30 days. The
      // table is never pruned and has a row per anonymous IP per day, so
      // without this the mod panel tab scans all of it.
      "CREATE INDEX IF NOT EXISTS ai_usage_daily_tier_day_idx ON ai_usage_daily(tier, day)",
      // The leaderboards (routes/leaderboard.ts) rebuild each board once a
      // minute while anyone looks. Each of these holds only what one board
      // reads, so a rebuild walks a small index instead of the whole ledger or
      // games table. The partial conditions are repeated word for word in the
      // queries: SQLite only uses a partial index when the query says so.
      "CREATE INDEX IF NOT EXISTS users_coins_idx ON users(coins)",
      "CREATE INDEX IF NOT EXISTS coin_ledger_casino_idx ON coin_ledger(user_id, created_at, delta, reason) WHERE reason >= 'casino:' AND reason < 'casino;'",
      "CREATE INDEX IF NOT EXISTS casino_games_big_win_idx ON casino_games(settled_at, user_id, winner_id, opponent_id, payout, stake) WHERE status = 'settled' AND payout > stake",
      "CREATE INDEX IF NOT EXISTS casino_games_winner_idx ON casino_games(winner_id, settled_at) WHERE winner_id IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS achievements_unlocked_idx ON achievements(unlocked_at, user_id)",
      // Minimal tombstone for deleted accounts so IP/device/ban trails survive
      // account deletion while personal data is purged.
      `CREATE TABLE IF NOT EXISTS deleted_accounts (
        user_id TEXT PRIMARY KEY NOT NULL,
        username TEXT NOT NULL,
        last_ip TEXT,
        created_at TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        chat_banned_until TEXT,
        ban_reason TEXT,
        ban_no_appeal INTEGER NOT NULL DEFAULT 0
      )`,
      "CREATE INDEX IF NOT EXISTS deleted_accounts_banned_idx ON deleted_accounts(chat_banned_until) WHERE chat_banned_until IS NOT NULL",
    ]) {
      sqlite.run(stmt);
    }

    // Typed device keys (lib/userDevices.ts), once. The library's bare visitor
    // ids (32 hex) and fb_ fallbacks, recorded before fingerprints were
    // salted, become hw: rows, and every IPv6 address gets its /64 row.
    // The first boot leaves hw: rows behind (and every sign-in after it
    // writes one), so later boots stop at one index probe. Should a database
    // have none to copy, the rerun is a scan and no writes.
    const hasHwKeys = sqlite
      .query("SELECT 1 FROM user_devices WHERE fingerprint >= 'hw:' AND fingerprint < 'hw;' LIMIT 1")
      .get();
    if (!hasHwKeys) {
      sqlite.transaction(() => {
        sqlite.run(`
          INSERT OR IGNORE INTO user_devices (user_id, fingerprint, first_seen, last_seen)
          SELECT user_id, 'hw:' || fingerprint, first_seen, last_seen FROM user_devices
          WHERE (length(fingerprint) = 32 AND fingerprint NOT GLOB '*[^0-9a-f]*')
            OR fingerprint GLOB 'fb_*'
        `);
        const addNet = sqlite.prepare(`
          INSERT INTO user_ips (user_id, ip, first_seen, last_seen) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, ip) DO UPDATE SET
            first_seen = min(first_seen, excluded.first_seen),
            last_seen = max(last_seen, excluded.last_seen)
        `);
        const v6 = sqlite
          .query("SELECT user_id, ip, first_seen, last_seen FROM user_ips WHERE ip GLOB '*:*' AND ip NOT GLOB '*/*'")
          .all() as { user_id: string; ip: string; first_seen: string; last_seen: string }[];
        for (const row of v6) {
          const net = ipNetKey(row.ip);
          if (net !== row.ip) addNet.run(row.user_id, net, row.first_seen, row.last_seen);
        }
      })();
    }

    backfillSplitPermissions(sqlite);

    // Usernames are compared case-insensitively. SQLite's default BINARY
    // collation made `User` and `user` two different accounts, so the column
    // is rebuilt with COLLATE NOCASE — which fixes the unique constraint and
    // every `where username = ?` in one go. Idempotent, so this is a no-op on
    // every boot after the first.
    //
    // A collision (two accounts already differing only by case) cannot be
    // resolved without deciding which one keeps the name, so it is logged
    // loudly and left alone rather than crashing the server on startup.
    try {
      const result = migrateUsernameCollation(sqlite);
      if (result.status === "migrated")
        console.log(`[schema] usernames are now case-insensitive (${result.rows} accounts)`);
    } catch (err) {
      if (err instanceof UsernameCollisionError) {
        console.error(
          "[schema] usernames are still CASE-SENSITIVE: these accounts differ only by case:",
        );
        for (const c of err.collisions) console.error(`  ${c.usernames.join("  vs  ")}`);
        console.error(
          "[schema] rename one side of each pair, then restart to apply the migration.",
        );
      } else throw err;
    }
  } finally {
    sqlite.close();
  }
}

// Bits from server/lib/permissions.ts, copied rather than imported: that
// module opens the shared drizzle connection, and this file runs on its own
// before anything else does. permissions.test.ts keeps the two in step.
export const SPLIT_PERMISSIONS = {
  BAN_MEMBERS: 1 << 5,
  MANAGE_TRUST: 1 << 25,
  MANAGE_NETWORK_BANS: 1 << 27,
} as const;

/**
 * Trust overrides and the device/network tools used to need BAN_MEMBERS.
 * Every role that could ban gets the two new bits once, so nobody loses a
 * tool on deploy. Marked done in migration_marks, because an owner who then
 * unticks one on a role must not see it come back on the next boot.
 * (MANAGE_BADGES and RESET_PASSWORDS need no backfill: they came off
 * MANAGE_ROLES and are implied for every holder of it.)
 */
export function backfillSplitPermissions(sqlite: Database): boolean {
  sqlite.run(
    "CREATE TABLE IF NOT EXISTS migration_marks (name TEXT PRIMARY KEY NOT NULL, at TEXT NOT NULL)",
  );
  const name = "split-ban-members-2026-10";
  if (sqlite.query("SELECT 1 FROM migration_marks WHERE name = ?").get(name)) return false;
  const { BAN_MEMBERS, MANAGE_TRUST, MANAGE_NETWORK_BANS } = SPLIT_PERMISSIONS;
  sqlite.transaction(() => {
    sqlite
      .query("UPDATE roles SET permissions = permissions | ? WHERE (permissions & ?) != 0")
      .run(MANAGE_TRUST | MANAGE_NETWORK_BANS, BAN_MEMBERS);
    sqlite.query("INSERT INTO migration_marks (name, at) VALUES (?, ?)").run(name, new Date().toISOString());
  })();
  return true;
}
