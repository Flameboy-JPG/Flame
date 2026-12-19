import { createHash } from "crypto";
import type { Rng } from "./types";

// No vowels, so a code can't spell anything, and none of 0 O 1 I, so it reads aloud.
const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ23456789";
export const CODE_LENGTH = 5;

export function newCode(rng: Rng): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[rng(CODE_ALPHABET.length)];
  return code;
}

/** A typed code in the form it is stored, or null when it can't be one. */
export function normalizeCode(raw: unknown): string | null {
  const code = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (code.length !== CODE_LENGTH) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}

const ADJECTIVES = [
  "Swift", "Brave", "Sunny", "Lucky", "Clever", "Mellow", "Bold", "Calm", "Cosmic", "Dizzy",
  "Fuzzy", "Giddy", "Happy", "Jolly", "Kind", "Mighty", "Nimble", "Plucky", "Quick", "Rowdy",
  "Silly", "Sleepy", "Snappy", "Spicy", "Sparkly", "Tiny", "Wacky", "Witty", "Zesty", "Breezy",
];
const ANIMALS = [
  "Otter", "Panda", "Fox", "Koala", "Moose", "Gecko", "Heron", "Lemur", "Llama", "Marmot",
  "Newt", "Owl", "Puffin", "Quokka", "Raccoon", "Seal", "Sloth", "Tapir", "Turtle", "Walrus",
  "Wombat", "Yak", "Zebra", "Badger", "Beaver", "Bison", "Capybara", "Dolphin", "Ferret", "Hedgehog",
];

/** A guest's name. Generated, never typed: a typed name is free text on screen with
 * no account behind it, which is what guests are kept away from. The same browser and
 * reroll count always gives the same name, so nothing has to be stored. */
export function guestName(guestId: string, roll: number): string {
  const hash = createHash("sha256").update(`${guestId}:${roll}`).digest();
  return `${ADJECTIVES[hash.readUInt16BE(0) % ADJECTIVES.length]} ${ANIMALS[hash.readUInt16BE(2) % ANIMALS.length]}`;
}

/** A reroll count from the wire; anything unusable is the browser's first name. */
export function parseRoll(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n < 100_000 ? n : 0;
}
