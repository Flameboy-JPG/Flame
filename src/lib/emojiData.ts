




export interface EmojiEntry {
  name: string;
  char: string;
  keywords: string[];
}

const VERSION = "17.0.0";
const COMPACT_URL = `https://cdn.jsdelivr.net/npm/emojibase-data@${VERSION}/en/compact.json`;

const SHORTCODES_URL = `https://cdn.jsdelivr.net/npm/emojibase-data@${VERSION}/en/shortcodes/iamcal.json`;

let cache: EmojiEntry[] | null = null;
let loading: Promise<EmojiEntry[]> | null = null;

interface CompactEmoji {
  hexcode: string;
  label?: string;
  unicode: string;
  /** emojibase category index — see GROUP_LABELS. Absent on a few entries. */
  group?: number;
  /** Position within the group, so the picker matches the usual ordering. */
  order?: number;
}
type ShortcodeMap = Record<string, string | string[]>;

// One fetch of compact.json shared by the shortcode index and the picker
// catalogue below — they need the same payload, and it is not small.
let compactCache: Promise<CompactEmoji[]> | null = null;
function loadCompact(): Promise<CompactEmoji[]> {
  compactCache =
    compactCache ??
    fetch(COMPACT_URL)
      .then((r) => r.json() as Promise<CompactEmoji[]>)
      .catch(() => {
        // Let the next caller retry rather than caching the failure forever.
        compactCache = null;
        return [] as CompactEmoji[];
      });
  return compactCache;
}

export function loadEmojiIndex(): Promise<EmojiEntry[]> {
  if (cache) return Promise.resolve(cache);
  if (loading) return loading;
  loading = (async () => {
    try {
      const [compact, shortcodes] = await Promise.all([
        loadCompact(),
        fetch(SHORTCODES_URL).then((r) => r.json() as Promise<ShortcodeMap>),
      ]);

      const charByHex: Record<string, string> = {};
      const kwByHex: Record<string, string[]> = {};
      for (const e of compact) {
        charByHex[e.hexcode] = e.unicode;
        kwByHex[e.hexcode] = String(e.label ?? "")
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter(Boolean);
      }

      const entries: EmojiEntry[] = [];
      for (const hex in shortcodes) {
        const char = charByHex[hex];
        if (!char) continue;
        const raw = shortcodes[hex];
        const names = Array.isArray(raw) ? raw : [raw];
        const keywords = kwByHex[hex] ?? [];
        for (const name of names) entries.push({ name, char, keywords });
      }
      cache = entries;
      return entries;
    } catch {
      cache = [];
      return cache;
    } finally {
      loading = null;
    }
  })();
  return loading;
}


/** A picker section: every emoji in one emojibase group, in the usual order. */
export interface EmojiGroup {
  key: string;
  label: string;
  emoji: string[];
}

// emojibase group indexes. 2 (Component — bare skin tones and hair colours)
// is deliberately absent: those are modifiers, not emoji anyone picks.
const GROUP_LABELS: Record<number, string> = {
  0: "Smileys & Emotion",
  1: "People & Body",
  3: "Animals & Nature",
  4: "Food & Drink",
  5: "Travel & Places",
  6: "Activities",
  7: "Objects",
  8: "Symbols",
  9: "Flags",
};
const GROUP_ORDER = [0, 1, 3, 4, 5, 6, 7, 8, 9];

let catalogCache: EmojiGroup[] | null = null;
let catalogLoading: Promise<EmojiGroup[]> | null = null;

/**
 * The full emoji set, grouped for the picker. Skin-tone variants stay folded
 * into their base emoji (compact.json nests them under `skins`, which this
 * ignores) so the grid isn't five near-identical hands wide.
 *
 * Resolves to an empty array if the CDN is unreachable — callers fall back to
 * their built-in shortlist rather than showing an empty panel.
 */
export function loadEmojiCatalog(): Promise<EmojiGroup[]> {
  if (catalogCache) return Promise.resolve(catalogCache);
  if (catalogLoading) return catalogLoading;
  catalogLoading = (async () => {
    try {
      const compact = await loadCompact();
      const byGroup = new Map<number, CompactEmoji[]>();
      for (const e of compact) {
        if (e.group == null || !(e.group in GROUP_LABELS)) continue;
        const list = byGroup.get(e.group);
        if (list) list.push(e);
        else byGroup.set(e.group, [e]);
      }
      const groups: EmojiGroup[] = [];
      for (const g of GROUP_ORDER) {
        const list = byGroup.get(g);
        if (!list?.length) continue;
        list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        groups.push({
          key: String(g),
          label: GROUP_LABELS[g],
          emoji: list.map((e) => e.unicode),
        });
      }
      // Only cache a real catalogue: an empty one means the CDN was down, and
      // caching that would leave the picker stuck on its fallback all session.
      if (groups.length) catalogCache = groups;
      return groups;
    } finally {
      catalogLoading = null;
    }
  })();
  return catalogLoading;
}

export function searchEmojiIndex(
  index: EmojiEntry[],
  query: string,
  limit = 8,
): EmojiEntry[] {
  const q = query.toLowerCase();
  const exact: EmojiEntry[] = [];
  const starts: EmojiEntry[] = [];
  const contains: EmojiEntry[] = [];
  const kw: EmojiEntry[] = [];
  for (const e of index) {
    if (e.name === q) exact.push(e);
    else if (e.name.startsWith(q)) starts.push(e);
    else if (e.name.includes(q)) contains.push(e);
    else if (e.keywords.some((k) => k.includes(q))) kw.push(e);
  }
  return [...exact, ...starts, ...contains, ...kw].slice(0, limit);
}
