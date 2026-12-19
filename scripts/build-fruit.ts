// Scans the games library (scripts/fruit-sync.sh) and writes the list the
// games page reads, public/assets/json/fruit.json. Ported from breeze's
// build-games.mjs.
//
//   bun scripts/build-fruit.ts            (FRUIT_DIR overrides vendor/games)
//
// Three kinds of entry: top-level game folders, the folders under atlas-games/,
// and the single pages in html/. A name seen twice keeps its first, so a
// top-level copy wins over the others.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type FruitGame = { id: string; name: string; path: string; img?: string };

// Not games: a site mirror and an empty Flash loader.
const HIDDEN = new Set(["3kh0v4", "WAFLASH"]);

const NAME_OVERRIDES: Record<string, string> = {
  "1on1soccer": "1 on 1 Soccer",
  "1v1lol": "1v1.LOL",
  "2048-Cupcakes": "2048 Cupcakes",
  "2drocketleague": "2D Rocket League",
  "3kh0v4": "3kh0 v4",
  "8ball": "8 Ball Pool",
  "achieveunlocked": "Achievement Unlocked",
  "achieveunlocked2": "Achievement Unlocked 2",
  "ageofwar": "Age of War",
  "ageofwar2": "Age of War 2",
  "alienhom": "Alien Hominid",
  "alienshooter": "Alien Shooter",
  "amongus": "Among Us",
  "asmallworldcup": "A Small World Cup",
  "awesometanks": "Awesome Tanks",
  "awesometanks2": "Awesome Tanks 2",
  "basketballstars": "Basketball Stars",
  "basketbros": "Basket Bros",
  "basketrandom": "Basket Random",
  "bit-planes": "Bit Planes",
  "bitlife": "BitLife",
  "blockblast": "Block Blast",
  "bloontd5": "Bloons TD 5",
  "bloxorz": "Bloxorz",
  "bottleflipidle": "Bottle Flip Idle",
  "boxingphysics2": "Boxing Physics 2",
  "bottleflip": "Bottle Flip 3D",
  "boxingrandom": "Boxing Random",
  "btd": "Bloons TD",
  "btd2": "Bloons TD 2",
  "btd3": "Bloons TD 3",
  "btd4": "Bloons TD 4",
  "btd5": "Bloons TD 5",
  "btts": "Break the Stacks",
  "burritobison": "Burrito Bison",
  "classicube": "ClassiCube",
  "clusterrush": "Cluster Rush",
  "cookieclicker": "Cookie Clicker",
  "crazycattle": "Crazy Cattle",
  "crazyflips3d": "Crazy Flips 3D",
  "cubefield": "Cubefield",
  "dadish": "Dadish",
  "dadish-2": "Dadish 2",
  "dadish3": "Dadish 3",
  "death-run-3d": "Death Run 3D",
  "deepersleep": "Don't Escape 2",
  "deepsleep": "Don't Escape",
  "drift-boss": "Drift Boss",
  "driftboss": "Drift Boss",
  "drivemad": "Drive Mad",
  "ducklife": "Duck Life",
  "eggycar": "Eggy Car",
  "fancypants": "Fancy Pants Adventures",
  "fireboywatergirl": "Fireboy & Watergirl",
  "five-nights-at-winstons": "Five Nights at Winston's",
  "fnaf": "Five Nights at Freddy's",
  "fnaf2": "Five Nights at Freddy's 2",
  "fnaf3": "Five Nights at Freddy's 3",
  "fnaf4": "Five Nights at Freddy's 4",
  "fnf": "Friday Night Funkin'",
  "fnf-bang-bang": "FNF Bang Bang",
  "fnf-vs-impostor": "FNF VS Impostor",
  "football-bros": "Football Bros",
  "funnyshooter": "Funny Shooter",
  "gd": "Geometry Dash",
  "getawayshooter": "Getaway Shooter",
  "gladihoppers": "Gladihoppers",
  "gunmayhem": "Gun Mayhem",
  "gunmayhem2": "Gun Mayhem 2",
  "houseofhazards": "House of Hazards",
  "impossiblequiz": "The Impossible Quiz",
  "impossiblequiz2": "The Impossible Quiz 2",
  "insaneorb": "Insane Orb",
  "interactivebuddy": "Interactive Buddy",
  "interactivebuddy2": "Interactive Buddy 2",
  "learntofly": "Learn to Fly",
  "learntofly2": "Learn to Fly 2",
  "minecrafttowerdefense": "Minecraft Tower Defense",
  "monkeymart": "Monkey Mart",
  "motox3m": "Moto X3M",
  "motox3m-pool": "Moto X3M Pool Party",
  "motox3m-spooky": "Moto X3M Spooky",
  "motox3m-winter": "Moto X3M Winter",
  "motox3m2": "Moto X3M 2",
  "motox3m3": "Moto X3M 3",
  "noomiclone": "Noomiclone",
  "nzp": "NZP: Nazi Zombies Portable",
  "orangeroulette": "Orange Roulette",
  "ovo": "OvO",
  "owt1": "OWT 1",
  "owt2": "OWT 2",
  "papaburger": "Papa's Burgeria",
  "papaCheese": "Papa's Cheeseria",
  "papaCupcake": "Papa's Cupcakeria",
  "papaDonut": "Papa's Donuteria",
  "papafreezer": "Papa's Freezeria",
  "papaHotDog": "Papa's Hot Doggeria",
  "papapancake": "Papa's Pancakeria",
  "papaPastaria": "Papa's Pastaria",
  "papapizzera": "Papa's Pizzeria",
  "papasbakeria": "Papa's Bakeria",
  "papasburgeria": "Papa's Burgeria",
  "papascheeseria": "Papa's Cheeseria",
  "papaScooperia": "Papa's Scooperia",
  "papasdonuteria": "Papa's Donuteria",
  "papasfreezeria": "Papa's Freezeria",
  "papashotdogeria": "Papa's Hot Doggeria",
  "papaspancakeria": "Papa's Pancakeria",
  "papaspastaria": "Papa's Pastaria",
  "papaspizzeria": "Papa's Pizzeria",
  "papasscooperia": "Papa's Scooperia",
  "papassushiria": "Papa's Sushiria",
  "papaSushiria": "Papa's Sushiria",
  "papaswingeria": "Papa's Wingeria",
  "papaTacoMia": "Papa's Taco Mia!",
  "papaWingeria": "Papa's Wingeria",
  "paperio": "Paper.io",
  "paperio2": "Paper.io 2",
  "papery-planes": "Paper Planes",
  "picoschool": "Pico's School",
  "pizzatron3000": "Pizzatron 3000",
  "pokemon": "Pokémon",
  "polytrack": "PolyTrack",
  "portalflash": "Portal: The Flash Version",
  "profootball": "Pro Football",
  "qwop": "QWOP",
  "rb-college": "Retro Bowl College",
  "recoil": "Recoil",
  "retro-bowl": "Retro Bowl",
  "riddleschool": "Riddle School",
  "riddleschool2": "Riddle School 2",
  "riddleschool3": "Riddle School 3",
  "roaring-knight-simulator": "Roaring Knight Simulator",
  "rocketleague": "Rocket League",
  "rooftopsnipers": "Rooftop Snipers",
  "rooftopsnipers2": "Rooftop Snipers 2",
  "sandboxels": "Sandboxels",
  "sandtris": "Sandtris",
  "sk": "Smash Karts",
  "skibiditoilet": "Skibidi Toilet",
  "sm63": "Super Mario 63",
  "snowrider": "Snow Rider",
  "soccerrandom": "Soccer Random",
  "sportsheadssoccer": "Sports Heads: Football Championship",
  "ssf": "Super Smash Flash",
  "ssf2": "Super Smash Flash 2",
  "superhot": "SUPERHOT",
  "supermario64": "Super Mario 64",
  "territorial": "Territorial.io",
  "tetris": "Tetris",
  "tic-tac-toe": "Tic Tac Toe",
  "timeshooter1": "Time Shooter",
  "timeshooter2": "Time Shooter 2",
  "timeshooter3": "Time Shooter 3",
  "tinyfishing": "Tiny Fishing",
  "tosstheturtle": "Toss the Turtle",
  "trees-hate-you": "Trees Hate You",
  "trickyball": "Tricky Ball",
  "tubejumpers": "Tube Jumpers",
  "undertale-last-breath": "Undertale Last Breath",
  "undertale-yellow": "Undertale Yellow",
  "vex": "Vex",
  "vex2": "Vex 2",
  "vex6": "Vex 6",
  "volleyrandom": "Volley Random",
  "wackyflip": "Wacky Flip",
  "wastedsky": "Wasted Sky",
  "whackboss": "Whack Your Boss",
  "whackcomputer": "Whack Your Computer",
  "wheeliebike": "Wheelie Bike",
  "wordle": "Wordle",
  "worldhardgame": "World's Hardest Game",
  "worldshardestgame": "World's Hardest Game",
  "yetanotherworld": "Yet Another World",
  "yohoho": "Yo Ho Ho",
};

// A second copy of a game shares the first one's cover.
const COVER_ALIASES: Record<string, string> = {
  "bloontd5": "btd5",
  "drift-boss": "driftboss",
  "papaburger": "papasburgeria",
  "papaCheese": "papascheeseria",
  "papaDonut": "papasdonuteria",
  "papafreezer": "papasfreezeria",
  "papaHotDog": "papashotdogeria",
  "papapancake": "papaspancakeria",
  "papaPastaria": "papaspastaria",
  "papapizzera": "papaspizzeria",
  "papaScooperia": "papasscooperia",
  "papaSushiria": "papassushiria",
  "papaWingeria": "papaswingeria",
  "worldhardgame": "worldshardestgame",
};

export function titleOf(slug: string): string {
  return (
    NAME_OVERRIDES[slug] ??
    slug
      .replace(/[-_]+/g, " ")
      .replace(/([a-z])(\d)/g, "$1 $2")
      .replace(/(\d)([a-z])/g, "$1 $2")
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

/** The list for a library at `dir`, given the cover ids there are files for. */
export function fruitCatalog(dir: string, covers: Set<string>): FruitGame[] {
  const seen = new Set<string>();
  const games: FruitGame[] = [];
  const add = (id: string, path: string) => {
    if (seen.has(id) || HIDDEN.has(id)) return;
    seen.add(id);
    const cover = COVER_ALIASES[id] ?? id;
    games.push({ id, name: titleOf(id), path, ...(covers.has(cover) ? { img: `assets/img/fruit/${cover}.webp` } : {}) });
  };
  const folders = (at: string) =>
    existsSync(at) ? readdirSync(at, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(at, d.name, "index.html"))) : [];
  for (const d of folders(dir)) if (d.name !== "atlas-games" && d.name !== "html") add(d.name, `${d.name}/index.html`);
  for (const d of folders(join(dir, "atlas-games"))) add(d.name, `atlas-games/${d.name}/index.html`);
  const pages = join(dir, "html");
  if (existsSync(pages)) for (const f of readdirSync(pages)) if (f.endsWith(".html")) add(f.slice(0, -5), `html/${f}`);
  return games.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const dir = process.env.FRUIT_DIR || join(root, "vendor", "games");
  if (!existsSync(dir)) {
    console.error(`[build-fruit] no library at ${dir}: run sh scripts/fruit-sync.sh`);
    process.exit(1);
  }
  const coverDir = join(root, "public", "assets", "img", "fruit");
  const covers = new Set(readdirSync(coverDir).filter((f) => f.endsWith(".webp")).map((f) => f.slice(0, -5)));
  const games = fruitCatalog(dir, covers);
  writeFileSync(join(root, "public", "assets", "json", "fruit.json"), `${JSON.stringify(games)}\n`);
  console.log(`[build-fruit] ${games.length} games, ${games.filter((g) => g.img).length} with a cover`);
}
