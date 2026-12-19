/**
 * Cherribot — the reserved account that fun slash commands (/flip, /roll,
 * /8ball) answer as, so a result reads as the bot speaking rather than as the
 * person who typed the command posting text about themselves.
 *
 * The roll happens here, not in the browser: a client-side result is a client-
 * side claim, and anything posted under the bot's name has to be something the
 * server decided. The command routes are the only way to write a message with
 * this account as its author.
 */
import { db } from "../data/db";
import { messages, users } from "../data/schema";
import { broadcast } from "./realtime";
import { defaultPfp } from "./avatar";

/** Fixed id, so the row is recognisable and can only ever exist once. */
export const CHERRIBOT_ID = "cherribot";
/** Real username: it satisfies USERNAME_REGEX so the profile route can resolve
 * it, and its presence in the users table is what stops anyone registering the
 * name and impersonating the bot. */
export const CHERRIBOT_USERNAME = "cherribot";
export const CHERRIBOT_DISPLAY = "Cherribot";
const CHERRIBOT_PFP = defaultPfp("cherribot");
/** Cosmetic only, like every badge — it just marks the sender as not a person. */
const CHERRIBOT_BADGES = JSON.stringify(["BOT"]);

/**
 * Creates the bot account if it is missing. Safe to call on boot.
 *
 * Memoized after the first success: postAsCherribot calls this on every bot
 * message (the chat log posts one per human message), and each call was a
 * write-lock attempt for a row that already exists.
 */
let ensured: Promise<void> | null = null;
export function ensureCherribot(): Promise<void> {
  if (!ensured) {
    ensured = createCherribotRow().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

async function createCherribotRow(): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(users)
    .values({
      id: CHERRIBOT_ID,
      username: CHERRIBOT_USERNAME,
      // Not a hash of anything. Password checks compare against a stored hash,
      // and this value cannot be produced by the hasher, so no input matches.
      passwordHash: "!cherribot-cannot-log-in",
      display: CHERRIBOT_DISPLAY,
      pfp: CHERRIBOT_PFP,
      badges: CHERRIBOT_BADGES,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

/** The commands that answer as the bot. */
export const BOT_COMMANDS = ["flip", "roll", "8ball"] as const;
export type BotCommand = (typeof BOT_COMMANDS)[number];

export function isBotCommand(v: unknown): v is BotCommand {
  return BOT_COMMANDS.includes(String(v) as BotCommand);
}

const EIGHTBALL = [
  "It is certain.", "Without a doubt.", "Yes — definitely.", "You may rely on it.",
  "Most likely.", "Outlook good.", "Signs point to yes.", "Reply hazy, try again.",
  "Ask again later.", "Cannot predict now.", "Don't count on it.", "My reply is no.",
  "Very doubtful.", "Outlook not so good.", "Absolutely not.",
];

export const MAX_QUESTION = 300;

/**
 * Runs a command and returns what the bot should say, or an error string for
 * the caller to reject with (`/8ball` with nothing to answer).
 */
export function runBotCommand(
  cmd: BotCommand,
  arg: string,
  asker: string,
): { content: string } | { error: string } {
  switch (cmd) {
    case "flip":
      return {
        content: `🪙 @${asker} flipped a coin: **${
          Math.random() < 0.5 ? "Heads" : "Tails"
        }**`,
      };
    case "roll": {
      const max = Math.max(
        1,
        Math.min(parseInt(arg.split(/\s+/)[0]) || 6, 1_000_000),
      );
      return {
        content: `🎲 @${asker} rolled **${
          1 + Math.floor(Math.random() * max)
        }** (1–${max})`,
      };
    }
    case "8ball": {
      const question = arg.trim().slice(0, MAX_QUESTION);
      if (!question) return { error: "Ask the 8-ball a question!" };
      return {
        content: `🎱 @${asker} asked: **${question}**\n${
          EIGHTBALL[Math.floor(Math.random() * EIGHTBALL.length)]
        }`,
      };
    }
  }
}

/** The row values for a bot-authored message, for callers that insert it
 * themselves inside their own transaction (the casino cards) rather than going
 * through postAsCherribot. */
export function cherribotMessage(room: string, content: string) {
  return {
    fromUserId: CHERRIBOT_ID,
    username: CHERRIBOT_USERNAME,
    avatarUrl: CHERRIBOT_PFP,
    content,
    badges: CHERRIBOT_BADGES,
    sentAt: new Date().toISOString(),
    room,
  };
}

/**
 * Posts a message authored by the bot into `room` (a channel name or a DM
 * conversation id — both live in messages.room) and broadcasts it, so every
 * client in the room gets it over SSE the same way a human message arrives.
 *
 * The bot row is ensured lazily as well as on boot: a server that has been
 * running since before this existed still gets a working /flip.
 */
export async function postAsCherribot(
  room: string,
  content: string,
  replyToId?: number | null,
  imageUrl?: string | null,
) {
  await ensureCherribot();
  const [inserted] = await db
    .insert(messages)
    .values({
      ...cherribotMessage(room, content),
      replyToId: replyToId ?? null,
      imageUrl: imageUrl ?? null,
    })
    .returning();
  broadcast(room, inserted);
  return inserted;
}
