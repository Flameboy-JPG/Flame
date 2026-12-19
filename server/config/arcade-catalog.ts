// Arcade catalog sources beyond Homebrew Hub.
//
// Homebrew Hub (hh.gbdev.io) is a gbdev project, so it only ever covers Game
// Boy / GBC / GBA / NES — there are zero SNES or N64 entries in its ~1.1k-entry
// index. Everything below exists to widen the Arcade console selection without
// giving up the property that makes Homebrew Hub safe to surface: the source is
// curated, so we are not the ones vetting each entry, and it carries no
// commercial ROM dumps.

/**
 * retrobrews (github.com/retrobrews) publishes one repo per console, each a
 * curated collection of author-released homebrew. Every repo has the same flat
 * layout — a `gamelist.xml` alongside `<slug>.<ext>` ROMs and `<slug>.png`
 * cover art — so a single parser handles all of them.
 */
export interface RetrobrewsCollection {
  /** Repo name under the retrobrews org. */
  repo: string;
  /** EmulatorJS core id. See https://emulatorjs.org/docs/system-list. */
  system: string;
  /** Display label for the console tab. */
  platform: string;
}

export const RETROBREWS_COLLECTIONS: RetrobrewsCollection[] = [
  { repo: "snes-games", system: "snes", platform: "SNES" },
  { repo: "md-games", system: "segaMD", platform: "Genesis" },
  { repo: "sms-games", system: "segaMS", platform: "Master System" },
  { repo: "colecovision-games", system: "coleco", platform: "ColecoVision" },
  { repo: "atari2600-games", system: "atari2600", platform: "Atari 2600" },
  // These three overlap Homebrew Hub, which has richer metadata and far more
  // entries. We still ingest them — the collections are largely disjoint — and
  // dedupe by title, letting the Homebrew Hub copy win.
  { repo: "nes-games", system: "nes", platform: "NES" },
  { repo: "gba-games", system: "gba", platform: "GBA" },
  { repo: "gbc-games", system: "gb", platform: "GBC" },
];

export const RETROBREWS_RAW = "https://raw.githubusercontent.com/retrobrews";
export const RETROBREWS_BRANCH = "master";

/**
 * A game we point at directly, rather than getting from an upstream index.
 *
 * There is no retrobrews-style collection for the N64, so its homebrew scene
 * (largely the N64brew game jams) is hand-listed here. Every entry is an
 * open-source, author-released ROM published as a GitHub release asset, and the
 * ROM is streamed from that URL — we never rehost it.
 */
export interface CuratedGame {
  slug: string;
  name: string;
  author: string;
  system: string;
  platform: string;
  description: string;
  romUrl: string;
}

/** Repos rarely ship cover art, so fall back to GitHub's OpenGraph card. */
const ghCover = (repo: string) => `https://opengraph.githubassets.com/1/${repo}`;

const n64 = (
  repo: string,
  name: string,
  description: string,
  romUrl: string,
): CuratedGame => ({
  slug: repo.split("/")[1].toLowerCase(),
  name,
  author: repo.split("/")[0],
  system: "n64",
  platform: "N64",
  description,
  romUrl,
  img: ghCover(repo),
});

export const CURATED_GAMES: (CuratedGame & { img: string })[] = [
  n64(
    "meeq/flappybird-n64",
    "Flappy Bird 64",
    "Clone of Flappy Bird for Nintendo 64, built with the open source libdragon SDK.",
    "https://github.com/meeq/flappybird-n64/releases/download/v1.7/FlappyBird-v1.7.z64",
  ),
  n64(
    "buu342/N64-Platform64",
    "Platform64",
    "A 2.5D side-scroller adventure game for the Nintendo 64.",
    "https://github.com/buu342/N64-Platform64/releases/download/009/platform.n64",
  ),
  n64(
    "SpookyIluha/Driving-Strikers-64",
    "Driving Strikers 64",
    "A port of the Driving Strikers indie game to the N64, using libdragon and Tiny3D.",
    "https://github.com/SpookyIluha/Driving-Strikers-64/releases/download/release_103/drivingstrikers64.z64",
  ),
  n64(
    "thekovic/vlak64",
    "Vlak 64",
    "Reimplementation of the classic DOS game Vlak for Nintendo 64.",
    "https://github.com/thekovic/vlak64/releases/download/v1.3/vlak64.z64",
  ),
  n64(
    "Cyd0n1a/Superbounce64",
    "Superbounce 64",
    "A minimal KBounce-style territory game with a psychedelic Space Giraffe aesthetic.",
    "https://github.com/Cyd0n1a/Superbounce64/releases/download/v0.15a/Superbounce64-v0.15a-alpha.z64",
  ),
  n64(
    "vrgl117-games/sblobber64",
    "SBlobber 64",
    "Made for N64brew jam #1, on the theme of SIZE.",
    "https://github.com/vrgl117-games/sblobber64/releases/download/n64brew-jam-1/sblobber64.z64",
  ),
  n64(
    "ptimonen/n64-riistahillo",
    "Kumi-Daiko Beatoff 64",
    "A physics-based combat game for one to four players, fighting off waves of tengu masks with taiko drums.",
    "https://github.com/ptimonen/n64-riistahillo/releases/download/1.0/Kumi-Daiko-Beatoff-64.n64",
  ),
  n64(
    "farisawan-2000/n64gamejam-2",
    "sUGGOH",
    "Written for N64brew Game Jam #2 — the first homebrew built on the Turbo3D graphics system.",
    "https://github.com/farisawan-2000/n64gamejam-2/releases/download/v2.0/sUGGOH_day2_Patch.z64",
  ),
  n64(
    "n64brew/N64brew-GameJam2024",
    "N64brew Game Jam 2024",
    "A collaborative minigame collection built for the N64brew Game Jam 2024.",
    "https://github.com/n64brew/N64brew-GameJam2024/releases/download/1.2.1/gamejam2024.z64",
  ),
  n64(
    "TheShaders/Tecto",
    "Tecto",
    "An N64brew Game Jam entry.",
    "https://github.com/TheShaders/Tecto/releases/download/jam-fix/tecto.z64",
  ),
  n64(
    "lambertjamesd/n64brew2025",
    "Junk Runner 64",
    "Team entry for the 2025 N64brew game jam.",
    "https://github.com/lambertjamesd/n64brew2025/releases/download/v3.1/junkrunner64-v3.1-ntsc.z64",
  ),
];
