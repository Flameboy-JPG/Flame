// Local-only accounts: no backend. Accounts live in this browser's
// localStorage, mirrored into a cookie so they survive either being cleared
// on its own. That means an account only exists on the device/browser (and
// network) where it was made: signing in somewhere else finds nothing.

export type LocalAccount = {
  username: string;
  password: string;
  createdAt: number;
};

const ACCOUNTS_KEY = "flame_local_accounts";
const COOKIE_KEY = "flame_local_accounts";
export const LOCAL_TOKEN_PREFIX = "local:";

function readCookieAccounts(): LocalAccount[] {
  try {
    const row = document.cookie
      .split("; ")
      .find((c) => c.startsWith(`${COOKIE_KEY}=`));
    if (!row) return [];
    const parsed: unknown = JSON.parse(
      decodeURIComponent(row.slice(COOKIE_KEY.length + 1)),
    );
    return Array.isArray(parsed) ? (parsed as LocalAccount[]) : [];
  } catch {
    return [];
  }
}

export function loadLocalAccounts(): LocalAccount[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as LocalAccount[];
    }
  } catch {
    /* fall through to the cookie */
  }
  return readCookieAccounts();
}

function saveLocalAccounts(accounts: LocalAccount[]): void {
  const raw = JSON.stringify(accounts);
  try {
    localStorage.setItem(ACCOUNTS_KEY, raw);
  } catch {
    /* cookie below is the backup */
  }
  try {
    document.cookie =
      `${COOKIE_KEY}=${encodeURIComponent(raw)}; max-age=${60 * 60 * 24 * 365}` +
      `; path=/; SameSite=Lax`;
  } catch {
    /* ignore */
  }
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export function registerLocal(
  username: string,
  password: string,
): { token: string } {
  const name = username.trim();
  if (!name) throw new Error("Pick a username first.");
  if (!password) throw new Error("Pick a password first.");
  const accounts = loadLocalAccounts();
  if (accounts.some((a) => sameName(a.username, name))) {
    throw new Error(
      "That username already has an account on this device. Sign in instead.",
    );
  }
  accounts.push({ username: name, password, createdAt: Date.now() });
  saveLocalAccounts(accounts);
  return { token: LOCAL_TOKEN_PREFIX + name };
}

export function loginLocal(
  username: string,
  password: string,
): { token: string } {
  const accounts = loadLocalAccounts();
  const account = accounts.find((a) => sameName(a.username, username));
  if (!account) {
    throw new Error(
      "Your account wasn't found. No account with that username was made on this device yet — sign up first.",
    );
  }
  if (account.password !== password) {
    throw new Error("Wrong password for that account. Try again.");
  }
  return { token: LOCAL_TOKEN_PREFIX + account.username };
}

export function localUsernameFromToken(
  token: string | null | undefined,
): string | null {
  if (!token || !token.startsWith(LOCAL_TOKEN_PREFIX)) return null;
  const name = token.slice(LOCAL_TOKEN_PREFIX.length).trim();
  return name || null;
}
