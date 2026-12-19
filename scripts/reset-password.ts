/**
 * Set a user's password from the command line.
 *
 *   bun run scripts/reset-password.ts --user x8r2                 # show who matched, no change
 *   bun run scripts/reset-password.ts --user x8r2 --apply         # generate a password
 *   bun run scripts/reset-password.ts --user x8r2 --password "hunter2hunter2" --apply
 *   bun run scripts/reset-password.ts --user x8r2 --apply --keep-sessions
 *   bun run scripts/reset-password.ts --user x8r2 --apply --db /path/to/cherri.db
 *
 * --user takes a username (case-insensitive), a user id, an email, or an
 * account number, so you can reach an account even when the username is the
 * thing that's unreadable.
 *
 * Dry run by default, like user-tags.ts and fix-fk-orphans.ts: without --apply
 * it prints the matched account and stops. TAKE A BACKUP FIRST: bun run backup
 *
 * With no --password, a random 20-character password is generated and printed
 * once. It is never stored anywhere but the user's row (hashed) and this
 * terminal — copy it before you clear the scrollback.
 *
 * Resetting drops every session row for the user, matching what POST
 * /api/auth/reset does: a password change that leaves live sessions behind
 * doesn't actually lock anyone out. Pass --keep-sessions if you're resetting
 * your own password from a box you're currently signed in on. Any pending
 * email reset token is always cleared, since it now points at a password the
 * account no longer has.
 */
import { Database } from "bun:sqlite";
import { randomBytes, scryptSync } from "node:crypto";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const KEEP_SESSIONS = args.includes("--keep-sessions");
const argOf = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const USER = argOf("--user");
const PASSWORD = argOf("--password");
const DB_PATH = resolve(process.cwd(), argOf("--db") ?? "./server/data/db/cherri.db");

if (!USER) {
  console.error("Usage: bun run scripts/reset-password.ts --user <name|id|email|#> [--password <pw>] --apply");
  process.exit(2);
}

// Same floor the signup and reset routes enforce (server/routes/auth.ts).
const MIN_LENGTH = 8;
if (PASSWORD !== undefined && PASSWORD.length < MIN_LENGTH) {
  console.error(`Password must be at least ${MIN_LENGTH} characters`);
  process.exit(2);
}

/** scrypt in the `salt:hash` shape verifyPassword() expects — kept identical
 * to hashPassword() in server/lib/auth.ts. Reimplemented rather than imported
 * because that module pulls in the db singleton, which opens a hardcoded path
 * and would ignore --db. If the auth format ever changes, change it here too. */
function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

/** Unambiguous alphabet: no O/0, l/1/I. These get read off a screen and typed
 * back in by hand, usually over chat, so a lookalike costs a support round. */
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generatePassword(length = 20) {
  const bytes = randomBytes(length * 2);
  let out = "";
  // Reject bytes past the largest whole multiple of the alphabet so the
  // modulo doesn't bias the low characters.
  const limit = 256 - (256 % ALPHABET.length);
  for (const b of bytes) {
    if (b >= limit) continue;
    out += ALPHABET[b % ALPHABET.length];
    if (out.length === length) break;
  }
  return out.length === length ? out : out + generatePassword(length - out.length);
}

const db = APPLY ? new Database(DB_PATH) : new Database(DB_PATH, { readonly: true });

interface UserRow {
  id: string;
  username: string;
  display: string;
  email: string | null;
  account_number: number | null;
  password_hash: string;
}

/** Username / id / email are matched case-insensitively; a bare number is
 * also tried as an account number. Ordered so an exact username wins over an
 * account-number collision. */
function findUser(needle: string): UserRow[] {
  const numeric = /^#?\d+$/.test(needle) ? Number(needle.replace("#", "")) : null;
  return db
    .query(
      `SELECT id, username, display, email, account_number, password_hash
         FROM users
        WHERE id = ?
           OR lower(username) = lower(?)
           OR lower(email) = lower(?)
           OR (? IS NOT NULL AND account_number = ?)
        ORDER BY CASE WHEN lower(username) = lower(?) THEN 0 ELSE 1 END
        LIMIT 5`,
    )
    .all(needle, needle, needle, numeric, numeric, needle) as UserRow[];
}

const matches = findUser(USER);
if (matches.length === 0) {
  console.error(`No user matching "${USER}"`);
  process.exit(1);
}
if (matches.length > 1) {
  console.error(`"${USER}" is ambiguous — ${matches.length} accounts matched:`);
  for (const m of matches) {
    console.error(`  ${m.id}  @${m.username}  (${m.display})  #${m.account_number ?? "?"}`);
  }
  console.error("Re-run with the user id.");
  process.exit(1);
}

const user = matches[0]!;
const sessionCount = (
  db.query("SELECT count(*) AS n FROM sessions WHERE user_id = ?").get(user.id) as { n: number }
).n;

console.log(`user     @${user.username} (${user.display})`);
console.log(`id       ${user.id}`);
console.log(`account  #${user.account_number ?? "?"}`);
console.log(`email    ${user.email ?? "(none)"}`);
console.log(`hash     ${user.password_hash.includes(":") ? "scrypt" : "legacy bcrypt/plain"}`);
console.log(`sessions ${sessionCount}`);

if (!APPLY) {
  console.log("\nDry run. Re-run with --apply to set a new password.");
  process.exit(0);
}

const password = PASSWORD ?? generatePassword();
const now = new Date().toISOString();

// One transaction: a password that lands without its session wipe leaves the
// old sessions valid, which is the failure this whole script exists to fix.
db.transaction(() => {
  db.query(
    `UPDATE users
        SET password_hash = ?,
            password_reset_token_hash = NULL,
            password_reset_expires_at = NULL,
            updated_at = ?
      WHERE id = ?`,
  ).run(hashPassword(password), now, user.id);
  if (!KEEP_SESSIONS) {
    db.query("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  }
})();

console.log(`\nPassword updated for @${user.username}.`);
if (!PASSWORD) console.log(`\n  new password: ${password}\n`);
console.log(
  KEEP_SESSIONS
    ? `Kept ${sessionCount} existing session(s) — they stay signed in.`
    : `Revoked ${sessionCount} session(s); every device has to sign in again.`,
);
db.close();
