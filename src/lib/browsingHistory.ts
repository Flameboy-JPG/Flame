export type BrowsingHistoryEntry = {
  url: string;
  title: string;
  visitedAt: number;
};

const STORAGE_KEY = "flame-browsing-history-v1";
const MAX_ENTRIES = 500;

export function getBrowsingHistory(): BrowsingHistoryEntry[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is BrowsingHistoryEntry =>
      !!entry &&
      typeof entry.url === "string" &&
      typeof entry.title === "string" &&
      typeof entry.visitedAt === "number"
    ).sort((a, b) => b.visitedAt - a.visitedAt);
  } catch {
    return [];
  }
}

export function recordBrowsingVisit(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    const url = parsed.href;
    const current = getBrowsingHistory();
    const now = Date.now();
    if (current[0]?.url === url && now - current[0].visitedAt < 1500) return;
    const title = parsed.hostname || url;
    const next = [{ url, title, visitedAt: now }, ...current.filter((entry) => entry.url !== url)]
      .slice(0, MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new Event("flame:history"));
  } catch {
    // Invalid URLs and unavailable storage are ignored.
  }
}

export function clearBrowsingHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage may be unavailable in a private or restricted context.
  }
  window.dispatchEvent(new Event("flame:history"));
}
