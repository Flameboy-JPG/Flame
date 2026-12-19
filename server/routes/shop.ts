import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import sharp from "sharp";
import { FastifyInstance } from "fastify";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../data/db";
import {
  shopCollections,
  shopItems,
  userEquipped,
  userInventory,
  users,
} from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { coinMoveRefused } from "../lib/coinGuard";
import {
  ACHIEVEMENTS,
  credit,
  getWallet,
  listUnlocked,
  tryDebit,
} from "../lib/economy";
import { PERMISSIONS, hasPlusEntitlement } from "../lib/permissions";
import { broadcast } from "../lib/realtime";
import { broadcastUserUpdate } from "../lib/userMeta";
import { writeAuditEvent } from "../lib/auditLog";
import { addEquippedRow, nameTagCapFor } from "../lib/shopTags";
import { invalidateUser } from "../lib/userCache";
import { requireActor } from "../lib/requireActor";
import { decodeBudgetError, magicBytesOk, moderateUpload, rejectionFor } from "../lib/imageModeration";
import { SharpBusyError } from "../lib/sharpLimiter";
import {
  SHOP_UPLOAD_MAX_BYTES,
  type ShopImageKind,
  checkShopImage,
  makeStill,
  shopImageMime,
} from "../lib/shopUpload";
import {
  MANAGED_KINDS,
  type ManagedKind,
  collectionState,
  isOnSale,
  validateCollectionDraft,
  validateItemDraft,
  validateItemOrder,
} from "../lib/shopCatalog";

// Cherri+ shoppers get 10% off cosmetics. Plus passes are excluded so the
// entitlement can't cascade into cheaper renewals.
const PLUS_DISCOUNT = 0.1;
function effectivePrice(basePrice: number, kind: string, isPlus: boolean): number {
  if (!isPlus || kind === "plus_pass") return basePrice;
  return Math.max(1, Math.round(basePrice * (1 - PLUS_DISCOUNT)));
}

// Gifting surcharge: covers the cost of giving something to someone else.
// Higher on Plus passes because the receiver keeps something the gifter
// otherwise pays a monthly subscription for.
const GIFT_SURCHARGE_COSMETIC = 0.1;
const GIFT_SURCHARGE_PLUS = 0.2;
function giftPrice(basePrice: number, kind: string): number {
  const rate = kind === "plus_pass" ? GIFT_SURCHARGE_PLUS : GIFT_SURCHARGE_COSMETIC;
  return Math.max(1, Math.round(basePrice * (1 + rate)));
}

// Built-in items. Each is inserted once on boot (ensureSeed); after that the
// shop manager owns its row, price included. Payload is JSON blobs specific to the item kind
// (avatar_decoration: { url }; username_color: { color }; name_tag: { text,
// color }; profile_effect: { css }; plus_pass: { days }).
type SeedItem = {
  id: string;
  kind:
    | "avatar_decoration"
    | "username_color"
    | "name_tag"
    | "profile_effect"
    | "plus_pass";
  name: string;
  sub?: string;
  priceCoins: number;
  payload: Record<string, unknown>;
  /** A SEED_COLLECTIONS id. Only read when the item or the collection is first created. */
  collection?: string;
};

const WINTER_2026 = "col_winter_2026";

// Seasonal sets that ship with code. Like the items, each is inserted once and
// then belongs to the shop manager: dates, name and membership edited in the
// manage UI are never reset on boot. endsAt is exclusive.
const SEED_COLLECTIONS = [
  { id: WINTER_2026, name: "Winter 2026", startsAt: "2026-11-01T00:00:00.000Z", endsAt: "2027-03-01T00:00:00.000Z", sortOrder: 0 },
];

const SEED: SeedItem[] = [
  // Decorations — image drawn around the pfp. `asset` is a filename inside
  // /public/elements/pfpdeco (png/gif/apng/webp all work). If the file is
  // missing the client falls back to the colored ring keyed by `style`.
  { id: "deco_foxtail", kind: "avatar_decoration", name: "Foxtail", sub: "Sleepy fox curled around your pfp", priceCoins: 1200, payload: { asset: "foxtail.png" } },
  { id: "deco_aurora_frame", kind: "avatar_decoration", name: "Aurora", sub: "Soft aurora frame", priceCoins: 1500, payload: { asset: "aurora.png" } },
  { id: "deco_swirl", kind: "avatar_decoration", name: "Swirl", sub: "Painted swirl border", priceCoins: 900, payload: { asset: "swirl.png" } },
  { id: "deco_angelwings", kind: "avatar_decoration", name: "Angel Wings", sub: "Feathered wings spread either side", priceCoins: 1600, payload: { asset: "angelwings.png" } },
  { id: "deco_dragon", kind: "avatar_decoration", name: "Dragon", sub: "Neon dragon coiled around the frame", priceCoins: 1700, payload: { asset: "dragon.png" } },
  { id: "deco_orbital", kind: "avatar_decoration", name: "Orbital", sub: "Cosmic orb wrapped in sparkling rings", priceCoins: 1600, payload: { asset: "orbital.png" } },
  { id: "deco_whiteroses", kind: "avatar_decoration", name: "White Roses", sub: "Thorned white roses climbing your pfp", priceCoins: 1600, payload: { asset: "whiteroses.png" } },
  { id: "deco_purplesparkles", kind: "avatar_decoration", name: "Stardust", sub: "Violet nebula flecked with sparkles", priceCoins: 1500, payload: { asset: "purplesparkles.png" } },
  { id: "deco_airforce", kind: "avatar_decoration", name: "Air Force", sub: "Fighter pilot helmet, visor down", priceCoins: 1400, payload: { asset: "airforce.png" } },
  { id: "deco_moon", kind: "avatar_decoration", name: "Crescent", sub: "Crescent moon and scattered stars", priceCoins: 1400, payload: { asset: "moon.png" } },
  { id: "deco_chomp", kind: "avatar_decoration", name: "Chomp", sub: "A ring of very bad teeth", priceCoins: 1300, payload: { asset: "chomp.png" } },
  { id: "deco_petals", kind: "avatar_decoration", name: "Blossom", sub: "Cherri blossom branch in bloom", priceCoins: 1200, payload: { asset: "petals.png" } },
  { id: "deco_flames", kind: "avatar_decoration", name: "Flames", sub: "Licks of fire circling your pfp", priceCoins: 1100, payload: { asset: "flames.png" } },
  { id: "deco_purplering", kind: "avatar_decoration", name: "Halo", sub: "Glowing purple neon ring", priceCoins: 1000, payload: { asset: "purplering.png" } },
  { id: "deco_spacetravel", kind: "avatar_decoration", name: "Wormhole", sub: "Pale stone portal ring", priceCoins: 1000, payload: { asset: "spacetravel.png" } },
  { id: "deco_surprised", kind: "avatar_decoration", name: "Surprised", sub: "Manga shock lines and a startled あ!", priceCoins: 800, payload: { asset: "surprised.png" } },
  { id: "deco_skillissue", kind: "avatar_decoration", name: "Skill Issue", sub: "Say it without saying it", priceCoins: 800, payload: { asset: "skillissue.png" } },
  { id: "deco_cloudnine", kind: "avatar_decoration", name: "Cloud Nine", sub: "Sunlit clouds drifting around your pfp", priceCoins: 1600, payload: { asset: "cloudnine.png" } },
  { id: "deco_sweetdreams", kind: "avatar_decoration", name: "Sweet Dreams", sub: "Crescent moon tucked into starlit clouds", priceCoins: 1600, payload: { asset: "sweetdreams.png" } },
  { id: "deco_sakuraink", kind: "avatar_decoration", name: "Sakura Ink", sub: "Ink brush sweep scattered with blossoms", priceCoins: 1400, payload: { asset: "sakuraink.png" } },
  { id: "deco_lonewolf", kind: "avatar_decoration", name: "Lone Wolf", sub: "Wolf pup howling among the stars", priceCoins: 1300, payload: { asset: "lonewolf.png" } },
  { id: "deco_catearsblack", kind: "avatar_decoration", name: "Cat Ears", sub: "Black cat ears and a pair of whiskers", priceCoins: 900, payload: { asset: "catearsblack.png" } },
  { id: "deco_cometsdusk", kind: "avatar_decoration", name: "Comet's Dusk", sub: "A ring of glittering stars at nightfall", priceCoins: 1500, payload: { asset: "cometsdusk.png" } },
  { id: "deco_deepseadreams", kind: "avatar_decoration", name: "Deep Sea Dreams", sub: "A deep blue bubble full of drifting stars", priceCoins: 1500, payload: { asset: "deepseadreams.png" } },
  { id: "deco_sweatdrops", kind: "avatar_decoration", name: "Sweatdrops", sub: "Anime panic, rendered literally", priceCoins: 800, payload: { asset: "sweatdrops.png" } },
  { id: "deco_hallelujamountains", kind: "avatar_decoration", name: "Hallelujah Mountains", sub: "Floating islands strung together with rope bridges", priceCoins: 1600, payload: { asset: "hallelujamountains.png" } },

  { id: "deco_fallfoliage", kind: "avatar_decoration", name: "Fall Foliage", sub: "Autumn leaves tumbling around your pfp", priceCoins: 1300, payload: { asset: "fallfoliage.png" } },
  { id: "deco_japanesemaple", kind: "avatar_decoration", name: "Japanese Maple", sub: "Crimson maple leaves on a quiet breeze", priceCoins: 1400, payload: { asset: "japanesemaple.png" } },
  { id: "deco_leafloaf", kind: "avatar_decoration", name: "Leaf Loaf", sub: "Tucked in a pile of fallen leaves", priceCoins: 1200, payload: { asset: "leafloaf.png" } },
  { id: "deco_ritualcircle", kind: "avatar_decoration", name: "Ritual Circle", sub: "A glowing summoning circle, mid-chant", priceCoins: 1700, payload: { asset: "ritualcircle.png" } },
  { id: "deco_spirits", kind: "avatar_decoration", name: "Spirits", sub: "Restless spirits drifting around your pfp", priceCoins: 1500, payload: { asset: "spirits.png" } },
  { id: "deco_witchinghour", kind: "avatar_decoration", name: "Witching Hour", sub: "Midnight, a full moon and something stirring", priceCoins: 1700, payload: { asset: "witchinghour.png" } },
  { id: "deco_witchinghour2", kind: "avatar_decoration", name: "Witching Hour II", sub: "The same hour, a little later", priceCoins: 1700, payload: { asset: "witchinghour2.png" } },

  // Winter.
  { id: "deco_borealis", kind: "avatar_decoration", name: "Borealis", sub: "A ring of shimmering northern lights", priceCoins: 1700, payload: { asset: "borealis.png" }, collection: WINTER_2026 },
  { id: "deco_starwaves", kind: "avatar_decoration", name: "Starwaves", sub: "Ribbons of starlight rising either side", priceCoins: 1600, payload: { asset: "starwaves.png" }, collection: WINTER_2026 },
  { id: "deco_winterfox", kind: "avatar_decoration", name: "Winter Fox", sub: "An arctic fox hood, ears up", priceCoins: 1400, payload: { asset: "winterfox.png" }, collection: WINTER_2026 },
  { id: "deco_starry", kind: "avatar_decoration", name: "Shooting Star", sub: "A star streaking over your pfp", priceCoins: 1100, payload: { asset: "starry.png" }, collection: WINTER_2026 },

  // Christmas.
  { id: "deco_snowglobe", kind: "avatar_decoration", name: "Snow Globe", sub: "Shake it and watch the snow settle", priceCoins: 1600, payload: { asset: "snowglobe.png" }, collection: WINTER_2026 },
  { id: "deco_stringlights", kind: "avatar_decoration", name: "String Lights", sub: "Fairy lights blinking around your pfp", priceCoins: 1300, payload: { asset: "stringlights.png" }, collection: WINTER_2026 },
  { id: "deco_freshpine", kind: "avatar_decoration", name: "Fresh Pine", sub: "Snow-dusted pine sprigs and pinecones", priceCoins: 1300, payload: { asset: "freshpine.png" }, collection: WINTER_2026 },
  { id: "deco_winterbuddy", kind: "avatar_decoration", name: "Winter Buddy", sub: "A fluffy little friend bundled up for the cold", priceCoins: 1200, payload: { asset: "winterbuddy.png" }, collection: WINTER_2026 },

  // Username styles are no longer sold — Cherri+ subscribers customize
  // their own via /api/users/username-style (see Profile page).

  // Name tags — short text badge shown next to display name, like "cool"
  // or "vip". Preset only, so we don't have to moderate arbitrary strings.
  { id: "tag_yummy", kind: "name_tag", name: "Yummy", sub: "Delicious", priceCoins: 300, payload: { text: "YUMMY", color: "#ff8fab" } },
  { id: "tag_gay", kind: "name_tag", name: "Gay", sub: "Out and proud", priceCoins: 400, payload: { text: "GAY", color: "#c94fff" } },
  { id: "tag_star", kind: "name_tag", name: "Star", priceCoins: 500, payload: { text: "STAR", color: "#8be9fd" } },
  { id: "tag_cool", kind: "name_tag", name: "Cool", sub: "Effortlessly", priceCoins: 600, payload: { text: "COOL", color: "#7dd3fc" } },
  { id: "tag_tuff", kind: "name_tag", name: "Tuff", sub: "Certified tuff", priceCoins: 800, payload: { text: "TUFF", color: "#ff5555" } },
  { id: "tag_special", kind: "name_tag", name: "Special", sub: "One of a kind", priceCoins: 900, payload: { text: "SPECIAL", color: "#bd93f9" } },
  { id: "tag_femboy", kind: "name_tag", name: "Femboy", sub: "Thigh highs equipped", priceCoins: 500, payload: { text: "FEMBOY", color: "#ff9ed8" } },
  { id: "tag_aura", kind: "name_tag", name: "Aura", sub: "+1000 aura", priceCoins: 700, payload: { text: "AURA", color: "#9d7bff" } },
  { id: "tag_larp", kind: "name_tag", name: "LARP", sub: "None of it was real", priceCoins: 600, payload: { text: "LARP", color: "#7ee787" } },
  { id: "tag_jew", kind: "name_tag", name: "Jew", sub: "Mazel tov", priceCoins: 400, payload: { text: "JEW", color: "#7cc0ff" } },
  { id: "tag_name", kind: "name_tag", name: "Name", sub: "It just says NAME", priceCoins: 300, payload: { text: "NAME", color: "#d4d4d8" } },

  // Halloween.
  { id: "tag_boo", kind: "name_tag", name: "Boo", sub: "Did I scare you?", priceCoins: 400, payload: { text: "BOO", color: "#e5e5e5" } },
  { id: "tag_spooky", kind: "name_tag", name: "Spooky", sub: "Spooky season is here", priceCoins: 500, payload: { text: "SPOOKY", color: "#ff8c2b" } },
  { id: "tag_witch", kind: "name_tag", name: "Witch", sub: "Brewing something", priceCoins: 600, payload: { text: "WITCH", color: "#b26bff" } },
  { id: "tag_haunted", kind: "name_tag", name: "Haunted", sub: "Not alone in here", priceCoins: 600, payload: { text: "HAUNTED", color: "#9ae6b4" } },
  { id: "tag_cursed", kind: "name_tag", name: "Cursed", sub: "Do not ask why", priceCoins: 700, payload: { text: "CURSED", color: "#a3e635" } },
  { id: "tag_ghoul", kind: "name_tag", name: "Ghoul", sub: "Cool ghouls only", priceCoins: 500, payload: { text: "GHOUL", color: "#7ee787" } },
  { id: "tag_vampire", kind: "name_tag", name: "Vampire", sub: "Allergic to daylight", priceCoins: 700, payload: { text: "VAMPIRE", color: "#e11d48" } },
  { id: "tag_trickortreat", kind: "name_tag", name: "Trick or Treat", sub: "Candy or chaos", priceCoins: 600, payload: { text: "TRICK/TREAT", color: "#fb923c" } },
  { id: "tag_pumpkin", kind: "name_tag", name: "Pumpkin", sub: "Carved with love", priceCoins: 400, payload: { text: "PUMPKIN", color: "#f97316" } },
  { id: "tag_nightmare", kind: "name_tag", name: "Nightmare", sub: "Sleep tight", priceCoins: 800, payload: { text: "NIGHTMARE", color: "#8b5cf6" } },

  // Winter 2026.
  { id: "tag_jolly", kind: "name_tag", name: "Jolly", sub: "Full of holiday cheer", priceCoins: 500, payload: { text: "JOLLY", color: "#f87171" }, collection: WINTER_2026 },
  { id: "tag_merry", kind: "name_tag", name: "Merry", sub: "Merry and bright", priceCoins: 400, payload: { text: "MERRY", color: "#4ade80" }, collection: WINTER_2026 },
  { id: "tag_hohoho", kind: "name_tag", name: "Ho Ho Ho", sub: "Laughing like a bowl full of jelly", priceCoins: 600, payload: { text: "HO HO HO", color: "#ef4444" }, collection: WINTER_2026 },
  { id: "tag_frosty", kind: "name_tag", name: "Frosty", sub: "Cool as ice", priceCoins: 500, payload: { text: "FROSTY", color: "#a5f3fc" }, collection: WINTER_2026 },
  { id: "tag_cozy", kind: "name_tag", name: "Cozy", sub: "Blanket, cocoa, no plans", priceCoins: 400, payload: { text: "COZY", color: "#fbbf24" }, collection: WINTER_2026 },
  { id: "tag_snowedin", kind: "name_tag", name: "Snowed In", sub: "Not going anywhere", priceCoins: 600, payload: { text: "SNOWED IN", color: "#e0f2fe" }, collection: WINTER_2026 },
  { id: "tag_naughty", kind: "name_tag", name: "Naughty", sub: "Straight to the coal list", priceCoins: 600, payload: { text: "NAUGHTY", color: "#f43f5e" }, collection: WINTER_2026 },
  { id: "tag_nice", kind: "name_tag", name: "Nice", sub: "On the good list", priceCoins: 500, payload: { text: "NICE", color: "#86efac" }, collection: WINTER_2026 },
  { id: "tag_elf", kind: "name_tag", name: "Elf", sub: "Santa's little helper", priceCoins: 500, payload: { text: "ELF", color: "#22c55e" }, collection: WINTER_2026 },
  { id: "tag_grinch", kind: "name_tag", name: "Grinch", sub: "Stole Christmas, kept it", priceCoins: 700, payload: { text: "GRINCH", color: "#84cc16" }, collection: WINTER_2026 },
  { id: "tag_mistletoe", kind: "name_tag", name: "Mistletoe", sub: "Meet me underneath", priceCoins: 700, payload: { text: "MISTLETOE", color: "#34d399" }, collection: WINTER_2026 },
  { id: "tag_cocoa", kind: "name_tag", name: "Cocoa", sub: "Extra marshmallows", priceCoins: 400, payload: { text: "COCOA", color: "#d6a77a" }, collection: WINTER_2026 },

  // Profile effects — overlay drawn over the whole card. `asset` points
  // at /public/elements/profiledeco/<file>. Fades in on card open, fades
  // out on close (Discord-style). Animated formats loop.
  { id: "effect_doves", kind: "profile_effect", name: "Doves", sub: "Doves in flight across your card", priceCoins: 1800, payload: { asset: "doves.png" } },
  { id: "effect_mists", kind: "profile_effect", name: "Mists", sub: "Drifting mist over your profile", priceCoins: 1600, payload: { asset: "mists.png" } },
  { id: "effect_pinkflowers", kind: "profile_effect", name: "Pink Flowers", sub: "Cherri blossoms scattered across the card", priceCoins: 2000, payload: { asset: "pinkflowers.png" } },
  { id: "effect_whiteroses", kind: "profile_effect", name: "White Roses", sub: "Rose petals framing your profile", priceCoins: 2000, payload: { asset: "whiteroses.png" } },
  { id: "effect_samurai", kind: "profile_effect", name: "Cyber Samurai", sub: "Neon ronin on a glowing hex grid", priceCoins: 2400, payload: { asset: "samurai.png" } },
  { id: "effect_hellokitty", kind: "profile_effect", name: "Hello Kitty", sub: "Perched in a blossoming tree", priceCoins: 2200, payload: { asset: "hellokitty.png" } },
  { id: "effect_celestial", kind: "profile_effect", name: "Celestial", sub: "An eclipse drifting through deep space", priceCoins: 2000, payload: { asset: "celestial.png" } },
  { id: "effect_glitch", kind: "profile_effect", name: "Glitch", sub: "Your card, thoroughly datamoshed", priceCoins: 2000, payload: { asset: "glitch.png" } },
  { id: "effect_duck", kind: "profile_effect", name: "Duck Pond", sub: "Lily pads above, sunbeams below", priceCoins: 1900, payload: { asset: "duck.png" } },
  { id: "effect_leaves", kind: "profile_effect", name: "Wind Chime", sub: "Bamboo leaves and a swaying furin", priceCoins: 1800, payload: { asset: "leaves.png" } },
  { id: "effect_comet", kind: "profile_effect", name: "Comet", sub: "A starfield streaked with comets", priceCoins: 1700, payload: { asset: "comet.png" } },
  { id: "effect_purplemists", kind: "profile_effect", name: "Purple Mists", sub: "Violet haze pouring down the card", priceCoins: 1700, payload: { asset: "purplemists.png" } },
  { id: "effect_fog", kind: "profile_effect", name: "Fog", sub: "Grey fog rolling over your profile", priceCoins: 1500, payload: { asset: "fog.png" } },
  { id: "effect_unlimitedvoid", kind: "profile_effect", name: "Unlimited Void", sub: "Infinite space poured into your card", priceCoins: 2400, payload: { asset: "unlimitedvoid.png" } },
  { id: "effect_alwayswatching", kind: "profile_effect", name: "Always Watching", sub: "Something behind the card is looking back", priceCoins: 2200, payload: { asset: "alwayswatching.png" } },
  { id: "effect_starstruck", kind: "profile_effect", name: "Starstruck", sub: "Stars bursting across your profile", priceCoins: 2100, payload: { asset: "starstruck.png" } },
  { id: "effect_bonsai", kind: "profile_effect", name: "Bonsai Eternity", sub: "A bonsai shedding leaves forever", priceCoins: 2000, payload: { asset: "bonsaieternity.png" } },
  { id: "effect_lonewolf", kind: "profile_effect", name: "Lone Wolf", sub: "A wolf silhouetted against the moon", priceCoins: 1800, payload: { asset: "lonewolf.png" } },
  { id: "effect_hallelujamountains", kind: "profile_effect", name: "Hallelujah Mountains", sub: "Waterfalls pouring off islands in the clouds", priceCoins: 2100, payload: { asset: "hallelujamountains.png" } },
  { id: "effect_candlelight", kind: "profile_effect", name: "Candlelight", sub: "Flickering candles lighting up your card", priceCoins: 1800, payload: { asset: "candlelight.png" } },
  { id: "effect_fallfoliage", kind: "profile_effect", name: "Fall Foliage", sub: "Autumn leaves blowing across the card", priceCoins: 1900, payload: { asset: "fallfoliage.png" } },
  { id: "effect_greengoo", kind: "profile_effect", name: "Green Goo", sub: "Slime oozing down your profile", priceCoins: 1900, payload: { asset: "greengoo.png" } },
  { id: "effect_witchinghour", kind: "profile_effect", name: "Witching Hour", sub: "A haunted midnight over your profile", priceCoins: 2300, payload: { asset: "witchinghour.png" } },

  // Winter.
  { id: "effect_aurora", kind: "profile_effect", name: "Northern Lights", sub: "The aurora rippling across your card", priceCoins: 2300, payload: { asset: "aurora.png" }, collection: WINTER_2026 },
  { id: "effect_starwaves", kind: "profile_effect", name: "Starwaves", sub: "Starlight pouring down your card", priceCoins: 2200, payload: { asset: "starwaves.png" }, collection: WINTER_2026 },
  { id: "effect_slidingpenguins", kind: "profile_effect", name: "Sliding Penguins", sub: "Penguins sliding along an icy frame", priceCoins: 2100, payload: { asset: "slidingpenguins.png" }, collection: WINTER_2026 },
  { id: "effect_bluemoon", kind: "profile_effect", name: "Blue Moon", sub: "A dreamy blue night of moons and stars", priceCoins: 2000, payload: { asset: "bluemoon.png" }, collection: WINTER_2026 },

  // Christmas.
  { id: "effect_snowangel", kind: "profile_effect", name: "Snow Angel", sub: "Making snow angels with headphones on", priceCoins: 2100, payload: { asset: "snowangel.png" }, collection: WINTER_2026 },
  { id: "effect_snowman", kind: "profile_effect", name: "Snowman", sub: "Frosty, and far too cool for it", priceCoins: 2000, payload: { asset: "snowman.png" }, collection: WINTER_2026 },

  // Plus passes — max 3 days per purchase.
  { id: "plus_1d", kind: "plus_pass", name: "Cherri+ for 1 day", sub: "24 hours of Plus", priceCoins: 3500, payload: { days: 1 } },
  { id: "plus_3d", kind: "plus_pass", name: "Cherri+ for 3 days", sub: "72 hours of Plus", priceCoins: 8500, payload: { days: 3 } },
];

// Insert-only: code introduces a built-in item once, and from then on the
// row belongs to the shop manager. An upsert here reset every manager edit
// (price, on-sale, collection) on each boot.
export async function ensureSeed(): Promise<void> {
  for (const c of SEED_COLLECTIONS) {
    const created = await db
      .insert(shopCollections)
      .values({ ...c, createdBy: null, createdAt: new Date().toISOString() })
      .onConflictDoNothing({ target: shopCollections.id })
      .returning({ id: shopCollections.id });
    // Items that reached the database before their collection did (an earlier
    // boot of this release) join it once, here. Ones a manager already put
    // somewhere else keep their place.
    if (created.length) {
      const members = SEED.filter((i) => i.collection === c.id).map((i) => i.id);
      if (members.length)
        await db
          .update(shopItems)
          .set({ collectionId: c.id })
          .where(and(inArray(shopItems.id, members), isNull(shopItems.collectionId)));
    }
  }
  for (const item of SEED) {
    await db
      .insert(shopItems)
      .values({
        id: item.id,
        kind: item.kind,
        name: item.name,
        sub: item.sub ?? null,
        priceCoins: item.priceCoins,
        payload: JSON.stringify(item.payload),
        active: true,
        collectionId: item.collection ?? null,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing({ target: shopItems.id });
  }
}

type CollectionRow = typeof shopCollections.$inferSelect;

async function collectionsById(): Promise<Map<string, CollectionRow>> {
  const rows = await db.select().from(shopCollections);
  return new Map(rows.map((c) => [c.id, c]));
}

/** The item if it can be bought right now, for buy and gift. */
export async function loadOnSale(
  itemId: string,
): Promise<{ item: typeof shopItems.$inferSelect } | { status: 404 | 410; error: string }> {
  const [item] = await db.select().from(shopItems).where(eq(shopItems.id, itemId)).limit(1);
  if (!item) return { status: 404 as const, error: "Item not found" };
  const [collection] = item.collectionId
    ? await db.select().from(shopCollections).where(eq(shopCollections.id, item.collectionId)).limit(1)
    : [];
  if (!isOnSale(item, collection ?? null, Date.now()))
    return { status: 410 as const, error: "This item is no longer on sale" };
  return { item };
}

export async function shopRoutes(fastify: FastifyInstance) {
  await ensureSeed();

  fastify.get("/api/shop", async (req, reply) => {
    // Best-effort auth — /api/shop is public, but if the caller is signed
    // in and has Plus we tell them their discounted price up front so the
    // shop tiles show the real number they'll pay.
    const me = await getUserFromAccessToken(req).catch(() => null);
    const isPlus = me ? await hasPlusEntitlement(me) : false;
    const owned = new Set(
      me
        ? (
            await db
              .select({ itemId: userInventory.itemId })
              .from(userInventory)
              .where(eq(userInventory.userId, me.id))
          ).map((o) => o.itemId)
        : [],
    );
    const collections = await collectionsById();
    const now = Date.now();
    const rows = await db
      .select()
      .from(shopItems)
      .orderBy(asc(shopItems.sortOrder), sql`rowid`);
    const out = [];
    for (const r of rows) {
      const c = r.collectionId ? (collections.get(r.collectionId) ?? null) : null;
      const onSale = isOnSale(r, c, now);
      // An owner still needs a seasonal item listed after its season, or the
      // Wearing list and the Owned filter lose it and it can't be put back on.
      if (!onSale && !owned.has(r.id)) continue;
      out.push({
        ...r,
        payload: JSON.parse(r.payload || "{}"),
        onSale,
        collection:
          c && onSale ? { id: c.id, name: c.name, endsAt: c.endsAt, sortOrder: c.sortOrder } : null,
        effectivePriceCoins: effectivePrice(r.priceCoins, r.kind, isPlus),
        plusDiscount: isPlus ? PLUS_DISCOUNT : 0,
        giftPriceCoins: giftPrice(r.priceCoins, r.kind),
      });
    }
    return reply.send(out);
  });

  fastify.get("/api/me/wallet", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    return reply.send(await getWallet(me.id));
  });

  fastify.get("/api/me/inventory", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const owned = await db
      .select({ itemId: userInventory.itemId })
      .from(userInventory)
      .where(eq(userInventory.userId, me.id));
    const equipped = await db
      .select({ slot: userEquipped.slot, itemId: userEquipped.itemId })
      .from(userEquipped)
      .where(eq(userEquipped.userId, me.id));
    const bySlot: Record<string, string[]> = {};
    for (const e of equipped) (bySlot[e.slot] ??= []).push(e.itemId);
    return reply.send({
      owned: owned.map((o) => o.itemId),
      equipped: bySlot,
      maxNameTags: await nameTagCapFor(me.id),
    });
  });

  const ID_PREFIX: Record<ManagedKind, string> = {
    name_tag: "tag",
    avatar_decoration: "deco",
    profile_effect: "effect",
  };
  const asKind = (raw: unknown): ManagedKind | null =>
    MANAGED_KINDS.includes(raw as ManagedKind) ? (raw as ManagedKind) : null;
  // Tags carry their text and color at the top level of the body (as the old
  // tag routes did); images carry a payload.
  const draftInput = (body: Record<string, unknown>, fallback: { name: string; sub: string | null; priceCoins: number; payload: Record<string, unknown> }) => ({
    name: body.name ?? fallback.name,
    sub: body.sub === undefined ? fallback.sub : body.sub,
    priceCoins: body.priceCoins ?? fallback.priceCoins,
    text: body.text ?? fallback.payload.text,
    color: body.color ?? fallback.payload.color,
    payload: body.payload ?? fallback.payload,
  });
  const collectionExists = async (id: unknown): Promise<boolean> => {
    if (id === null) return true;
    if (typeof id !== "string") return false;
    const [row] = await db.select({ id: shopCollections.id }).from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    return !!row;
  };

  // Manager view of one kind, retired items included, so an item can be
  // brought back without recreating it.
  fastify.get("/api/shop/manage/items", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const kind = asKind((req.query as { kind?: string }).kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const rows = await db.select().from(shopItems).where(eq(shopItems.kind, kind)).orderBy(asc(shopItems.sortOrder), sql`rowid`);
    const ids = rows.map((r) => r.id);
    const ownedRows = ids.length
      ? await db.select({ itemId: userInventory.itemId }).from(userInventory).where(inArray(userInventory.itemId, ids))
      : [];
    const owners = new Map<string, number>();
    for (const r of ownedRows) owners.set(r.itemId, (owners.get(r.itemId) ?? 0) + 1);
    return reply.send(rows.map((r) => ({ ...r, payload: JSON.parse(r.payload || "{}"), owners: owners.get(r.id) ?? 0 })));
  });

  fastify.post("/api/shop/manage/items", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const kind = asKind(body.kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const draft = validateItemDraft(kind, draftInput(body, { name: "", sub: null, priceCoins: NaN, payload: {} }));
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const collectionId = body.collectionId ?? null;
    if (!(await collectionExists(collectionId))) return reply.status(400).send({ error: "Unknown collection" });
    // A seed-style id keeps the item readable in the inventory tables; the
    // random suffix keeps two managers from colliding on the same name.
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
    const id = `${ID_PREFIX[kind]}_${slug}_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    // New items go last, not first (they would sort ahead on the default 0).
    const [{ top }] = await db
      .select({ top: sql<number>`coalesce(max(${shopItems.sortOrder}), 0)` })
      .from(shopItems)
      .where(eq(shopItems.kind, kind));
    await db.insert(shopItems).values({
      id, kind, name: draft.name, sub: draft.sub, priceCoins: draft.priceCoins,
      payload: JSON.stringify(draft.payload), active: true, createdAt: now, createdBy: me.id,
      sortOrder: Number(top) + 1, collectionId: collectionId as string | null,
    });
    await writeAuditEvent({
      type: "shop.item_created",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${kind}, ${draft.priceCoins} coins`,
      at: now,
    });
    return reply.send({ id });
  });

  fastify.patch("/api/shop/manage/items/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopItems).where(eq(shopItems.id, id)).limit(1);
    const kind = row ? asKind(row.kind) : null;
    if (!row || !kind) return reply.status(404).send({ error: "Item not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const draft = validateItemDraft(kind, draftInput(body, { ...row, payload: JSON.parse(row.payload || "{}") }));
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    if (body.active !== undefined && typeof body.active !== "boolean")
      return reply.status(400).send({ error: "active must be a boolean" });
    if (body.collectionId !== undefined && !(await collectionExists(body.collectionId)))
      return reply.status(400).send({ error: "Unknown collection" });
    const active = typeof body.active === "boolean" ? body.active : row.active;
    const collectionId = body.collectionId === undefined ? row.collectionId : (body.collectionId as string | null);
    await db
      .update(shopItems)
      .set({ name: draft.name, sub: draft.sub, priceCoins: draft.priceCoins, payload: JSON.stringify(draft.payload), active, collectionId })
      .where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.item_updated",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.priceCoins} coins, ${active ? "on sale" : "retired"}, collection ${collectionId ?? "none"}`,
      at: new Date().toISOString(),
    });
    // Wearers see the new look on their next equipped lookup; the shop page
    // reloads its catalog on its own.
    return reply.send({ ok: true });
  });

  // An item nobody owns is removed outright. One that has been bought is
  // retired instead, so buyers keep what they paid for.
  fastify.delete("/api/shop/manage/items/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select({ id: shopItems.id, name: shopItems.name, kind: shopItems.kind }).from(shopItems).where(eq(shopItems.id, id)).limit(1);
    if (!row || !asKind(row.kind)) return reply.status(404).send({ error: "Item not found" });
    const [owner] = await db.select({ userId: userInventory.userId }).from(userInventory).where(eq(userInventory.itemId, id)).limit(1);
    if (owner) await db.update(shopItems).set({ active: false }).where(eq(shopItems.id, id));
    else await db.delete(shopItems).where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.item_deleted",
      actor: { id: me.id, username: me.username },
      target: { label: `${row.name} (${id})` },
      note: owner ? "Retired: someone owns it" : null,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, retired: !!owner });
  });

  // Sets the order items of one kind appear in on the shop, which is how
  // related ones get grouped together. The body is every id of that kind,
  // retired ones included, in the new order.
  fastify.post("/api/shop/manage/items/reorder", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const kind = asKind((req.body as { kind?: unknown } | null)?.kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const known = await db.select({ id: shopItems.id }).from(shopItems).where(eq(shopItems.kind, kind));
    const order = validateItemOrder(req.body, known.map((k) => k.id));
    if ("error" in order) return reply.status(400).send({ error: order.error });
    for (const [i, id] of order.entries())
      await db.update(shopItems).set({ sortOrder: i + 1 }).where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.items_reordered",
      actor: { id: me.id, username: me.username },
      target: { label: kind },
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });

  fastify.get("/api/shop/manage/collections", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const rows = await db.select().from(shopCollections).orderBy(asc(shopCollections.sortOrder), asc(shopCollections.startsAt));
    const counts = await db
      .select({ id: shopItems.collectionId, n: sql<number>`count(*)` })
      .from(shopItems)
      .where(sql`${shopItems.collectionId} is not null`)
      .groupBy(shopItems.collectionId);
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    const now = Date.now();
    return reply.send(rows.map((c) => ({ ...c, state: collectionState(c, now), items: byId.get(c.id) ?? 0 })));
  });

  fastify.post("/api/shop/manage/collections", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const draft = validateCollectionDraft(req.body);
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
    const id = `col_${slug}_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await db.insert(shopCollections).values({ id, ...draft, createdBy: me.id, createdAt: now });
    await writeAuditEvent({
      type: "shop.collection_created",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.startsAt} to ${draft.endsAt}`,
      at: now,
    });
    return reply.send({ id });
  });

  fastify.patch("/api/shop/manage/collections/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Collection not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const draft = validateCollectionDraft({
      name: body.name ?? row.name,
      startsAt: body.startsAt ?? row.startsAt,
      endsAt: body.endsAt ?? row.endsAt,
    });
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const sortOrder = body.sortOrder === undefined ? row.sortOrder : Number(body.sortOrder);
    if (!Number.isInteger(sortOrder)) return reply.status(400).send({ error: "sortOrder must be a whole number" });
    await db.update(shopCollections).set({ ...draft, sortOrder }).where(eq(shopCollections.id, id));
    await writeAuditEvent({
      type: "shop.collection_updated",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.startsAt} to ${draft.endsAt}`,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });

  // Deleting a collection leaves its items as they were, just no longer
  // seasonal: an item a manager wants gone is retired on its own.
  fastify.delete("/api/shop/manage/collections/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Collection not found" });
    const linked = await db.select({ id: shopItems.id }).from(shopItems).where(eq(shopItems.collectionId, id));
    await db.update(shopItems).set({ collectionId: null }).where(eq(shopItems.collectionId, id));
    await db.delete(shopCollections).where(eq(shopCollections.id, id));
    await writeAuditEvent({
      type: "shop.collection_deleted",
      actor: { id: me.id, username: me.username },
      target: { label: `${row.name} (${id})` },
      note: linked.length ? `${linked.length} items unlinked` : null,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, unlinked: linked.length });
  });

  fastify.post(
    "/api/shop/manage/upload",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
      if (!me) return;
      const kind = (req.query as { kind?: string }).kind;
      if (kind !== "avatar_decoration" && kind !== "profile_effect")
        return reply.status(400).send({ error: "Unknown kind" });
      const data = await req.file({ limits: { fileSize: SHOP_UPLOAD_MAX_BYTES } });
      if (!data) return reply.status(400).send({ error: "No file uploaded" });
      const ext = shopImageMime(data.mimetype);
      if (!ext) return reply.status(400).send({ error: "Only PNG, GIF or WebP images are allowed" });
      const buf = await data.toBuffer();
      if (data.file.truncated) return reply.status(413).send({ error: "Image too large (max 4 MB)" });
      if (!magicBytesOk(buf, data.mimetype))
        return reply.status(400).send({ error: "File content doesn't match its type" });
      // Headers only: the decode budget has to be checked before anything
      // decodes the frames it protects against.
      const meta = await sharp(buf).metadata().catch(() => null);
      if (!meta) return reply.status(400).send({ error: "Couldn't read that image" });
      const bad = decodeBudgetError(meta) ?? checkShopImage(meta, kind as ShopImageKind);
      if (bad) return reply.status(400).send({ error: bad });

      const name = randomUUID();
      // Staff are trusted, but what they upload is drawn on every profile
      // that wears it, and a staff account can be taken over.
      const mod = await moderateUpload({
        processed: buf,
        processedMime: data.mimetype,
        original: buf,
        filename: `${name}.${ext}`,
        uploaderId: me.id,
        uploaderUsername: me.username,
      });
      if (mod.flagged) {
        const { status, error } = rejectionFor(mod);
        return reply.status(status).send({ error });
      }
      let still: Buffer;
      try {
        still = await makeStill(buf, kind as ShopImageKind);
      } catch (e) {
        if (e instanceof SharpBusyError) return reply.status(503).send({ error: "Busy, try again in a moment" });
        return reply.status(400).send({ error: "Couldn't read that image" });
      }
      // Stored byte for byte: re-encoding would flatten or re-time an
      // animation (see shrinkChatImage).
      const dir = path.join(process.cwd(), "public", "uploads", "shop");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${name}.${ext}`), buf);
      await fs.writeFile(path.join(dir, `${name}.still.webp`), still);
      return reply.send({ url: `/uploads/shop/${name}.${ext}`, stillUrl: `/uploads/shop/${name}.still.webp` });
    },
  );

  fastify.get("/api/me/achievements", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const unlocked = new Set(await listUnlocked(me.id));
    return reply.send(
      ACHIEVEMENTS.map((a) => ({ ...a, unlocked: unlocked.has(a.code) })),
    );
  });

  fastify.post(
    "/api/shop/buy",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { itemId } = (req.body as { itemId?: string }) ?? {};
      if (!itemId) return reply.status(400).send({ error: "Missing itemId" });

      const found = await loadOnSale(itemId);
      if ("error" in found) return reply.status(found.status).send({ error: found.error });
      const { item } = found;

      const payload = JSON.parse(item.payload || "{}") as Record<string, unknown>;

      // Plus passes are consumable — extend plus_until off the greater of
      // "now" or the current plus_until, then just record the ledger.
      // Cosmetic items are one-time and go into inventory instead.
      const isPlus = await hasPlusEntitlement(me);
      const price = effectivePrice(item.priceCoins, item.kind, isPlus);

      if (item.kind === "plus_pass") {
        const days = Math.min(3, Math.max(1, Number(payload.days) || 1));
        const ok = await tryDebit(me.id, price, `buy:${item.id}`, item.id);
        if (!ok) return reply.status(402).send({ error: "Not enough coins" });
        const [row] = await db
          .select({ plusUntil: users.plusUntil })
          .from(users)
          .where(eq(users.id, me.id))
          .limit(1);
        const cur = row?.plusUntil ? new Date(row.plusUntil).getTime() : 0;
        const base = Math.max(cur, Date.now());
        const nextUntil = new Date(base + days * 86_400_000).toISOString();
        await db
          .update(users)
          .set({ plusUntil: nextUntil })
          .where(eq(users.id, me.id));
        invalidateUser(me.id);
        broadcastUserUpdate(me.id).catch(() => {});
        return reply.send({ ok: true, plusUntil: nextUntil });
      }

      // Cosmetics: reject if already owned so the user doesn't burn coins.
      const [already] = await db
        .select()
        .from(userInventory)
        .where(
          and(eq(userInventory.userId, me.id), eq(userInventory.itemId, item.id)),
        )
        .limit(1);
      if (already) return reply.status(409).send({ error: "Already owned" });

      const ok = await tryDebit(me.id, price, `buy:${item.id}`, item.id);
      if (!ok) return reply.status(402).send({ error: "Not enough coins" });
      await db.insert(userInventory).values({
        userId: me.id,
        itemId: item.id,
        acquiredAt: new Date().toISOString(),
      });
      return reply.send({ ok: true });
    },
  );

  // Gift a shop item to another user. Sender pays the base price plus a
  // surcharge (10% cosmetics, 20% Plus passes). Plus discount does not apply
  // to gifts — the surcharge is meant to be a real cost the gifter bears.
  fastify.post(
    "/api/shop/gift",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { itemId, toUsername } =
        (req.body as { itemId?: string; toUsername?: string }) ?? {};
      if (!itemId || !toUsername)
        return reply.status(400).send({ error: "Missing itemId or toUsername" });

      const [recipient] = await db
        .select({ id: users.id, username: users.username, plusUntil: users.plusUntil })
        .from(users)
        .where(eq(users.username, toUsername))
        .limit(1);
      if (!recipient) return reply.status(404).send({ error: "User not found" });
      if (recipient.id === me.id)
        return reply.status(400).send({ error: "Can't gift to yourself" });

      const found = await loadOnSale(itemId);
      if ("error" in found) return reply.status(found.status).send({ error: found.error });
      const { item } = found;

      const payload = JSON.parse(item.payload || "{}") as Record<string, unknown>;
      const price = giftPrice(item.priceCoins, item.kind);
      const refused = await coinMoveRefused(me.id, [recipient.id], "gift_item", price);
      if (refused) return reply.status(403).send({ error: refused });

      if (item.kind === "plus_pass") {
        const days = Math.min(3, Math.max(1, Number(payload.days) || 1));
        const ok = await tryDebit(me.id, price, `gift:${item.id}`, item.id);
        if (!ok) return reply.status(402).send({ error: "Not enough coins" });
        const cur = recipient.plusUntil ? new Date(recipient.plusUntil).getTime() : 0;
        const base = Math.max(cur, Date.now());
        const nextUntil = new Date(base + days * 86_400_000).toISOString();
        await db
          .update(users)
          .set({ plusUntil: nextUntil })
          .where(eq(users.id, recipient.id));
        invalidateUser(recipient.id);
        broadcastUserUpdate(recipient.id).catch(() => {});
        broadcast(`user:${recipient.id}`, {
          type: "gift_received",
          from: me.username,
          kind: item.kind,
          itemName: item.name,
        });
        return reply.send({ ok: true });
      }

      // Cosmetic: reject if the recipient already owns it, so we don't burn
      // the gifter's coins on a no-op.
      const [already] = await db
        .select()
        .from(userInventory)
        .where(
          and(
            eq(userInventory.userId, recipient.id),
            eq(userInventory.itemId, item.id),
          ),
        )
        .limit(1);
      if (already)
        return reply.status(409).send({ error: "They already own this" });

      const ok = await tryDebit(me.id, price, `gift:${item.id}`, item.id);
      if (!ok) return reply.status(402).send({ error: "Not enough coins" });
      try {
        await db.insert(userInventory).values({
          userId: recipient.id,
          itemId: item.id,
          acquiredAt: new Date().toISOString(),
        });
      } catch {
        // Race with a self-buy or a concurrent gift — refund and report.
        await credit(me.id, price, `refund:gift:${item.id}`, item.id);
        return reply.status(409).send({ error: "They already own this" });
      }
      broadcast(`user:${recipient.id}`, {
        type: "gift_received",
        from: me.username,
        kind: item.kind,
        itemName: item.name,
      });
      return reply.send({ ok: true });
    },
  );

  // Gift coins to another user. No surcharge — this is a direct transfer.
  fastify.post(
    "/api/wallet/gift",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { toUsername, amount } =
        (req.body as { toUsername?: string; amount?: number }) ?? {};
      const amt = Math.floor(Number(amount));
      if (!toUsername || !Number.isFinite(amt) || amt <= 0)
        return reply.status(400).send({ error: "Missing recipient or amount" });
      if (amt > 100_000)
        return reply.status(400).send({ error: "Amount too large" });

      const [recipient] = await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(eq(users.username, toUsername))
        .limit(1);
      if (!recipient) return reply.status(404).send({ error: "User not found" });
      if (recipient.id === me.id)
        return reply.status(400).send({ error: "Can't gift to yourself" });
      const refused = await coinMoveRefused(me.id, [recipient.id], "gift_coins", amt);
      if (refused) return reply.status(403).send({ error: refused });

      const ok = await tryDebit(me.id, amt, `gift_coins:${recipient.username}`);
      if (!ok) return reply.status(402).send({ error: "Not enough coins" });
      // Deliberately not routed through earn() — coins moving between users
      // must not count against either party's daily cap or lose value to it.
      await credit(recipient.id, amt, `gift_coins_from:${me.username}`);
      broadcast(`user:${recipient.id}`, {
        type: "gift_received",
        from: me.username,
        kind: "coins",
        amount: amt,
      });
      return reply.send({ ok: true });
    },
  );

  fastify.post("/api/shop/equip", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { itemId, unequip } =
      (req.body as { itemId?: string | null; unequip?: boolean }) ?? {};

    // Passing null/empty unequips whatever the given slot currently holds
    // (client sends the slot via the itemId's kind after resolving).
    if (!itemId) {
      const { slot } = (req.body as { slot?: string }) ?? {};
      if (!slot) return reply.status(400).send({ error: "Missing itemId or slot" });
      await db
        .delete(userEquipped)
        .where(and(eq(userEquipped.userId, me.id), eq(userEquipped.slot, slot)));
      broadcastUserUpdate(me.id).catch(() => {});
      return reply.send({ ok: true });
    }

    const [item] = await db
      .select({ kind: shopItems.kind })
      .from(shopItems)
      .where(eq(shopItems.id, itemId))
      .limit(1);
    if (!item) return reply.status(404).send({ error: "Item not found" });
    if (item.kind === "plus_pass")
      return reply.status(400).send({ error: "Plus passes aren't equipped" });

    const [owned] = await db
      .select()
      .from(userInventory)
      .where(
        and(eq(userInventory.userId, me.id), eq(userInventory.itemId, itemId)),
      )
      .limit(1);
    if (!owned) return reply.status(403).send({ error: "You don't own this" });

    // `unequip: true` takes off this one item and leaves the rest of the
    // slot alone, which is how one of two name tags comes off.
    if (unequip) {
      await db
        .delete(userEquipped)
        .where(and(eq(userEquipped.userId, me.id), eq(userEquipped.itemId, itemId)));
      broadcastUserUpdate(me.id).catch(() => {});
      return reply.send({ ok: true });
    }

    const worn = await db
      .select({ itemId: userEquipped.itemId })
      .from(userEquipped)
      .where(and(eq(userEquipped.userId, me.id), eq(userEquipped.slot, item.kind)));
    if (worn.some((w) => w.itemId === itemId)) return reply.send({ ok: true });

    // Name tags stack up to the cap; every other slot swaps.
    if (item.kind === "name_tag") {
      const cap = await nameTagCapFor(me.id);
      if (worn.length >= cap)
        return reply.status(409).send({
          error:
            cap === 0
              ? "Your custom tags take every place beside your name."
              : cap === 1
                ? "With a custom tag you can wear one name tag from the shop. Unequip it first."
                : `You can wear ${cap} name tags at once. Unequip one first.`,
        });
    } else if (worn.length > 0) {
      await db
        .delete(userEquipped)
        .where(and(eq(userEquipped.userId, me.id), eq(userEquipped.slot, item.kind)));
    }

    await db.insert(userEquipped).values({
      userId: me.id,
      slot: item.kind,
      itemId,
      equippedAt: new Date().toISOString(),
    });
    broadcastUserUpdate(me.id).catch(() => {});
    return reply.send({ ok: true });
  });

  // Public view of what someone is wearing — used by the profile card to
  // render decoration/username-color/tag/effect without a lookup per field.
  fastify.get("/api/users/:username/equipped", async (req, reply) => {
    const { username } = req.params as { username: string };
    const [u] = await db
      .select({ id: users.id, usernameStyle: users.usernameStyle })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "User not found" });

    const rows = await db
      .select({
        slot: userEquipped.slot,
        itemId: userEquipped.itemId,
        kind: shopItems.kind,
        payload: shopItems.payload,
      })
      .from(userEquipped)
      .innerJoin(shopItems, eq(shopItems.id, userEquipped.itemId))
      .where(eq(userEquipped.userId, u.id))
      .orderBy(userEquipped.equippedAt);

    const out: Record<string, unknown> = {};
    for (const r of rows) addEquippedRow(out, r.slot, r.itemId, r.payload);
    // The self-customized username style lands under the same slot the
    // old shop items used to occupy, so the client's useUsernameStyle
    // hook picks it up without knowing about the pivot.
    if (u.usernameStyle) {
      try {
        out.username_color = { itemId: "custom", payload: JSON.parse(u.usernameStyle) };
      } catch { /* ignore corrupt json */ }
    }
    return reply.send(out);
  });

  // Batch form of the above. The member list renders every member and the
  // message list every distinct author, so one request per user meant a busy
  // server could fire hundreds of requests on mount and trip the caller's own
  // 300/min rate limit. Two queries total regardless of how many are asked for.
  fastify.post("/api/users/equipped", async (req, reply) => {
    const body = (req.body ?? {}) as { usernames?: unknown };
    if (!Array.isArray(body.usernames))
      return reply.status(400).send({ error: "usernames must be an array" });

    // Deduped and capped: the cap bounds the SQL parameter count, and the
    // client already chunks, so hitting it means something is wrong.
    const usernames = [
      ...new Set(
        body.usernames.filter((u): u is string => typeof u === "string" && u.length > 0),
      ),
    ].slice(0, 200);
    if (usernames.length === 0) return reply.send({});

    const found = await db
      .select({ id: users.id, username: users.username, usernameStyle: users.usernameStyle })
      .from(users)
      .where(inArray(users.username, usernames));

    const rows = found.length
      ? await db
          .select({
            userId: userEquipped.userId,
            slot: userEquipped.slot,
            itemId: userEquipped.itemId,
            payload: shopItems.payload,
          })
          .from(userEquipped)
          .innerJoin(shopItems, eq(shopItems.id, userEquipped.itemId))
          .where(inArray(userEquipped.userId, found.map((u) => u.id)))
          .orderBy(userEquipped.equippedAt)
      : [];

    const byUserId = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      const slots = byUserId.get(r.userId) ?? {};
      addEquippedRow(slots, r.slot, r.itemId, r.payload);
      byUserId.set(r.userId, slots);
    }

    const out: Record<string, Record<string, unknown>> = {};
    for (const u of found) {
      const slots = byUserId.get(u.id) ?? {};
      if (u.usernameStyle) {
        try {
          slots.username_color = { itemId: "custom", payload: JSON.parse(u.usernameStyle) };
        } catch { /* ignore corrupt json */ }
      }
      out[u.username] = slots;
    }
    // Unknown names are returned as empty rather than omitted, so the client
    // caches the answer instead of asking again on every render.
    for (const name of usernames) out[name] ??= {};

    return reply.send(out);
  });
}
