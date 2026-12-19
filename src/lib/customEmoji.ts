/**
 * Custom emoji packs — image emoji typed as `:d_name:`, alongside the unicode
 * set that comes from emojibase/twemoji.
 *
 * The registry is a static list rather than a directory scan because the files
 * live in /public and are served as-is: nothing at runtime can enumerate them,
 * and a typo'd `:d_whatever:` has to fall back to plain text rather than a
 * broken image. Adding a pack means dropping the files in
 * public/elements/emoji/<pack>/ and listing their names here.
 *
 * Shortcodes are prefix-namespaced per pack (`d_` dominum, `w_` winter, `s_` snow) so a pack can
 * never collide with a unicode shortcode like `:cry:` or `:no_entry:`.
 */
import { assetUrl } from "./assetUrl";

export interface CustomEmoji {
  /** Shortcode without the colons, e.g. "d_cry". */
  name: string;
  url: string;
  /** Extra search terms for the picker and `:` autocomplete. */
  keywords: string[];
}

const DOMINUM_DIR = assetUrl("elements/emoji/dominum");

/** The dominum cat pack. Names are the file basenames, prefixed `d_`. */
const DOMINUM: [file: string, keywords: string[]][] = [
  ["hi", ["hello", "wave", "hey"]],
  ["love", ["heart", "hearts", "adore", "cute"]],
  ["cry", ["sad", "sob", "tears", "crying"]],
  ["angry", ["mad", "rage", "furious", "steam"]],
  ["glare", ["annoyed", "side", "eye", "suspicious", "unimpressed"]],
  ["confused", ["what", "huh", "question", "lost"]],
  ["nervous", ["sweat", "awkward", "worried", "yikes"]],
  ["sleepy", ["tired", "sleep", "zzz", "bored"]],
  ["shush", ["quiet", "hush", "secret", "shh"]],
  ["point", ["this", "pointing", "look"]],
  ["no", ["nope", "deny", "sign", "stop"]],
  ["ban", ["hammer", "banned", "mod", "gavel"]],
  ["gun", ["pistol", "threat", "shoot"]],
];

const WINTER_DIR = assetUrl("elements/emoji/winter");

/** The dominum cat dressed for winter. Drawn for Cherri, prefixed `w_`. */
const WINTER: [file: string, keywords: string[]][] = [
  ["wave", ["hi", "hello", "santa", "christmas", "hat"]],
  ["santa", ["christmas", "hat", "happy", "xmas", "jolly"]],
  ["scarf", ["cozy", "warm", "winter", "cold"]],
  ["cocoa", ["hot", "chocolate", "drink", "mug", "cozy", "warm"]],
  ["snowball", ["throw", "fight", "snow", "smirk"]],
  ["cold", ["freezing", "brr", "shiver", "frozen", "ice"]],
  ["gift", ["present", "christmas", "box", "xmas"]],
  ["snowflake", ["snow", "flake", "nose", "winter"]],
  ["lights", ["christmas", "tangled", "string", "fairy", "xmas"]],
  ["earmuffs", ["sleepy", "warm", "zzz", "cozy"]],
  ["tree", ["christmas", "xmas", "pine", "happy"]],
];

const SNOW_DIR = assetUrl("elements/emoji/snow");

/** Emoji.gg pack 81943 ("winter"), shrunk to 128px webp; prefixed `s_`. */
const SNOW: [file: string, keywords: string[]][] = [
  ["snowflake", ["snow", "flake", "winter", "blue"]],
  ["whiteflake", ["snow", "flake", "white", "winter"]],
  ["bigflake", ["snow", "flake", "winter", "ice"]],
  ["snowheart", ["heart", "love", "snow", "white"]],
  ["snow", ["snowing", "falling", "winter"]],
  ["fallingsnow", ["snowing", "falling", "winter"]],
  ["powder", ["powder", "snow", "bucket", "minecraft"]],
  ["foxspin", ["fox", "spin", "minecraft", "arctic"]],
  ["foxspin2", ["fox", "spin", "minecraft", "arctic"]],
  ["foxspinfast", ["fox", "spin", "fast", "minecraft"]],
  ["pat", ["headpat", "pet", "vulpix", "cute"]],
  ["sleep", ["sleepy", "tired", "vulpix", "smug"]],
  ["cry", ["sad", "tears", "vulpix", "sob"]],
  ["xmasbear", ["bear", "polar", "christmas", "xmas"]],
  ["redpanda", ["panda", "red", "play", "snow"]],
  ["seriously", ["really", "unimpressed", "annoyed", "bruh"]],
];

const pack = (prefix: string, dir: string, list: [string, string[]][]): CustomEmoji[] =>
  list.map(([file, keywords]) => ({ name: `${prefix}_${file}`, url: `${dir}/${file}.webp`, keywords }));

/** Packs as the picker shows them, one heading each. */
export const CUSTOM_EMOJI_PACKS: { label: string; emoji: CustomEmoji[] }[] = [
  { label: "Dominum", emoji: pack("d", DOMINUM_DIR, DOMINUM) },
  { label: "Winter", emoji: pack("w", WINTER_DIR, WINTER) },
  { label: "Snow", emoji: pack("s", SNOW_DIR, SNOW) },
];

export const CUSTOM_EMOJI: CustomEmoji[] = CUSTOM_EMOJI_PACKS.flatMap((p) => p.emoji);

const BY_NAME = new Map(CUSTOM_EMOJI.map((e) => [e.name, e]));

/**
 * Matches a `:shortcode:` token. Deliberately loose about the name — the
 * lookup decides whether it is real, so an unknown `:foo:` stays plain text
 * instead of rendering as a missing image.
 */
export const CUSTOM_EMOJI_RE = /:([a-zA-Z0-9_+-]{2,30}):/g;

/** The image URL for `:name:` or a bare `name`, or null if it isn't one of ours. */
export function customEmojiUrl(token: string): string | null {
  const name = token.startsWith(":") && token.endsWith(":")
    ? token.slice(1, -1)
    : token;
  return BY_NAME.get(name)?.url ?? null;
}

/** Name-first, then keywords — same ordering the unicode search uses. */
export function searchCustomEmoji(query: string, limit = 8): CustomEmoji[] {
  const q = query.toLowerCase().replace(/^:/, "");
  if (!q) return CUSTOM_EMOJI.slice(0, limit);
  const starts: CustomEmoji[] = [];
  const contains: CustomEmoji[] = [];
  const kw: CustomEmoji[] = [];
  for (const e of CUSTOM_EMOJI) {
    // The pack prefix ("d_", "w_", "s_") is noise to type, so `:cry` finds `:d_cry:`.
    const bare = e.name.slice(2);
    if (e.name.startsWith(q) || bare.startsWith(q)) starts.push(e);
    else if (e.name.includes(q)) contains.push(e);
    else if (e.keywords.some((k) => k.includes(q))) kw.push(e);
  }
  return [...starts, ...contains, ...kw].slice(0, limit);
}
