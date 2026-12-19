import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { channels, chatLogConfig, messages, staffLog } from "../data/schema";
import { viaSuffix, type Via } from "./auditLog";
import { cherribotMessage, ensureCherribot, postAsCherribot } from "./cherribot";
import { PERMISSIONS, can } from "./permissions";
import { broadcast } from "./realtime";
import { recordStaffLog, staffLogRow, type StaffLogEntry } from "./staffLog";

export type ChatLogActor = { id: string; username: string };

type ChatLogBase = {
  messageId: number;
  author: ChatLogActor;
  room: string;
  at: string;
  /** The message's uploaded image, re-attached to the log entry so the
   * picture itself survives the original being deleted. */
  imageUrl?: string | null;
};

export type ChatLogEvent =
  | (ChatLogBase & {
      type: "message.sent";
      content: string;
      attachments?: string[];
    })
  | (ChatLogBase & {
      type: "message.edited";
      previousContent: string;
      content: string;
    })
  | (ChatLogBase & {
      type: "message.deleted";
      actor: ChatLogActor;
      content: string;
      attachments?: string[];
      via?: Via;
    });

type DeletedRow = Pick<
  typeof messages.$inferSelect,
  | "id"
  | "room"
  | "fromUserId"
  | "username"
  | "content"
  | "imageUrl"
  | "trackShareJson"
  | "sharedPlaylistId"
  | "partyInviteJson"
  | "linkCheckJson"
  | "pollId"
>;

/** The log's record of a message row that is being deleted. */
export function deletedEvent(row: DeletedRow, actor: ChatLogActor, at: string, via?: Via) {
  return {
    type: "message.deleted" as const,
    messageId: row.id,
    author: { id: row.fromUserId, username: row.username },
    actor,
    room: row.room ?? "",
    at,
    content: row.content,
    imageUrl: row.imageUrl,
    attachments: [
      ...(row.imageUrl ? ["image"] : []),
      ...(row.trackShareJson ? ["track"] : []),
      ...(row.sharedPlaylistId ? ["playlist"] : []),
      ...(row.partyInviteJson ? ["party invite"] : []),
      ...(row.linkCheckJson ? ["link check"] : []),
      ...(row.pollId ? ["poll"] : []),
    ],
    via,
  };
}

export function canManageChatLog(permissionBits: number): boolean {
  return can(permissionBits, PERMISSIONS.ADMINISTRATOR);
}

export function canUseAsChatLogChannel(kind: string): boolean {
  return kind === "text";
}

function safeText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/@/g, "＠")
    .replace(/([\\`*_{}()|>~])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function userLabel(actor: ChatLogActor): string {
  return `@${safeText(actor.username, 64) || "unknown"}`;
}

function channelLabel(room: string): string {
  return `#${safeText(room, 64) || "unknown"}`;
}

function contentLine(label: string, content: string, max = 1200): string {
  return `${label}: ${safeText(content, max) || "(no text)"}`;
}

export function formatChatLogEvent(event: ChatLogEvent): string {
  const timestamp = new Date(event.at).toISOString();
  const room = channelLabel(event.room);
  const author = userLabel(event.author);
  let lines: string[];

  if (event.type === "message.sent") {
    lines = [
      `💬 ${room} ${author} sent message ${event.messageId} at ${timestamp}`,
      contentLine("Content", event.content),
    ];
  } else if (event.type === "message.edited") {
    lines = [
      `✏️ ${room} ${author} edited message ${event.messageId} at ${timestamp}`,
      contentLine("Before", event.previousContent, 750),
      contentLine("After", event.content, 750),
    ];
  } else {
    lines = [
      `🗑️ ${room} ${author}'s message ${event.messageId} was deleted by ${userLabel(event.actor)}${viaSuffix(event.via)} at ${timestamp}`,
      contentLine("Content", event.content),
    ];
  }

  if (event.type !== "message.edited" && event.attachments?.length) {
    lines.push(`Attachments: ${event.attachments.map((item) => safeText(item, 40)).join(", ")}`);
  }
  // The path, not just the word "image": the log is what a moderator has
  // left once the message is gone. Not run through safeText, which would
  // escape the underscores in upload names.
  if (event.imageUrl) {
    lines.push(`Image: ${String(event.imageUrl).replace(/\s+/g, "").slice(0, 300)}`);
  }
  return lines.join("\n").slice(0, 1990);
}

/** Only edits and deletes reach the mod panel: a sent message is still in
 * `messages`, so storing it again would copy the whole chat for nothing. */
export function chatLogEntry(
  event: Exclude<ChatLogEvent, { type: "message.sent" }>,
): StaffLogEntry {
  const data: Record<string, unknown> = {
    room: event.room,
    messageId: event.messageId,
    content: event.content,
  };
  if (event.type === "message.edited") data.previousContent = event.previousContent;
  if (event.type === "message.deleted" && event.attachments?.length) {
    data.attachments = event.attachments;
  }
  if (event.type === "message.deleted" && event.via) data.via = event.via;
  if (event.imageUrl) data.imageUrl = event.imageUrl;
  return {
    kind: "chat",
    type: event.type,
    at: event.at,
    actor: event.type === "message.deleted" ? event.actor : event.author,
    target: event.author,
    data,
  };
}

export type ChatLogDependencies = {
  readChannel(): Promise<string | null>;
  saveChannel(channel: string | null, actor: ChatLogActor): Promise<void>;
  channelExists(channel: string): Promise<boolean>;
  post(room: string, content: string, imageUrl?: string | null): Promise<unknown>;
  store(event: Exclude<ChatLogEvent, { type: "message.sent" }>): Promise<unknown>;
  /** Stores and posts every deletion in one transaction. */
  writeDeletions(channel: string, events: DeletedEvent[]): Promise<void>;
  reportError(error: unknown): void;
};

type DeletedEvent = Extract<ChatLogEvent, { type: "message.deleted" }>;

export function createChatLogger(deps: ChatLogDependencies) {
  const postSafely = async (room: string, content: string) => {
    try {
      await deps.post(room, content);
    } catch (error) {
      deps.reportError(error);
    }
  };

  const getChatLogChannel = () => deps.readChannel();
  const isChatLogChannel = async (channel: string) =>
    (await deps.readChannel()) === channel;

  const setChatLogChannel = async (channel: string, actor: ChatLogActor) => {
    if (!(await deps.channelExists(channel))) throw new Error("Channel not found");
    const previous = await deps.readChannel();
    if (previous === channel) return "unchanged" as const;
    const at = new Date().toISOString();
    if (previous) {
      await postSafely(
        previous,
        `📝 ${userLabel(actor)} moved chat logging to ${channelLabel(channel)} at ${at}`,
      );
    }
    await deps.saveChannel(channel, actor);
    await postSafely(
      channel,
      `📝 ${userLabel(actor)} enabled chat logging in ${channelLabel(channel)} at ${at}` +
        (previous ? `\nPrevious: ${channelLabel(previous)}` : ""),
    );
    return previous ? "moved" as const : "enabled" as const;
  };

  const stopChatLog = async (actor: ChatLogActor) => {
    const channel = await deps.readChannel();
    if (!channel) return "already_disabled" as const;
    await postSafely(
      channel,
      `📝 ${userLabel(actor)} disabled chat logging at ${new Date().toISOString()}`,
    );
    await deps.saveChannel(null, actor);
    return "disabled" as const;
  };

  /** Where an event in `room` is logged, or null for nowhere. */
  const destinationFor = async (room: string, author: ChatLogActor): Promise<string | null> => {
    const channel = await deps.readChannel();
    if (!channel || channel === room) return null;
    if (!(await deps.channelExists(channel))) {
      await deps.saveChannel(null, author);
      return null;
    }
    return channel;
  };

  const writeChatLogEvent = async (event: ChatLogEvent): Promise<void> => {
    try {
      const channel = await destinationFor(event.room, event.author);
      if (!channel) return;
      if (event.type !== "message.sent") await deps.store(event).catch(deps.reportError);
      await deps.post(channel, formatChatLogEvent(event), event.imageUrl ?? null);
    } catch (error) {
      deps.reportError(error);
    }
  };

  // The chat send writes its own copy (sentLogRow) in the transaction that
  // stores the message, so all it needs from here is where that copy goes.
  // Null on any failure, like every other path: no log line is worth a send.
  const sentLogChannel = async (room: string, author: ChatLogActor): Promise<string | null> => {
    try {
      return await destinationFor(room, author);
    } catch (error) {
      deps.reportError(error);
      return null;
    }
  };

  // A purge deletes up to 100 messages in one request. Through
  // writeChatLogEvent that was a channel lookup and two commits per message;
  // here the channel is resolved once and the rows are committed together.
  const writeDeletions = async (events: DeletedEvent[]): Promise<void> => {
    try {
      const channel = await deps.readChannel();
      if (!channel) return;
      const wanted = events.filter((event) => event.room !== channel);
      if (!wanted.length) return;
      if (!(await deps.channelExists(channel))) {
        await deps.saveChannel(null, wanted[0].author);
        return;
      }
      await deps.writeDeletions(channel, wanted);
    } catch (error) {
      deps.reportError(error);
    }
  };

  return {
    getChatLogChannel,
    isChatLogChannel,
    setChatLogChannel,
    stopChatLog,
    writeChatLogEvent,
    sentLogChannel,
    writeDeletions,
  };
}

/** The log channel's copy of a message that was just stored, as the row to
 * insert: what writeChatLogEvent would have posted for it. */
export function sentLogRow(channel: string, message: typeof messages.$inferSelect) {
  const content = formatChatLogEvent({
    type: "message.sent",
    messageId: message.id,
    author: { id: message.fromUserId, username: message.username },
    room: message.room ?? "",
    at: message.sentAt,
    content: message.content,
    imageUrl: message.imageUrl,
    attachments: [
      ...(message.imageUrl ? ["image"] : []),
      ...(message.trackShareJson ? ["track"] : []),
      ...(message.sharedPlaylistId ? ["playlist"] : []),
      ...(message.partyInviteJson ? ["party invite"] : []),
      ...(message.linkCheckJson ? ["link check"] : []),
      ...(message.pollId ? ["poll"] : []),
    ],
  });
  return { ...cherribotMessage(channel, content), imageUrl: message.imageUrl ?? null };
}

// Read on every logged event (every message); it changes when a moderator
// moves the log. saveChannel below is the only writer and drops the memo.
const CHANNEL_TTL_MS = 60_000;
let channelMemo: { at: number; value: string | null } | null = null;

const productionDependencies: ChatLogDependencies = {
  async readChannel() {
    if (channelMemo && Date.now() - channelMemo.at < CHANNEL_TTL_MS) return channelMemo.value;
    const [row] = await db
      .select({ channelName: chatLogConfig.channelName })
      .from(chatLogConfig)
      .where(eq(chatLogConfig.id, 1))
      .limit(1);
    const value = row?.channelName ?? null;
    channelMemo = { at: Date.now(), value };
    return value;
  },
  async saveChannel(channel, actor) {
    channelMemo = null;
    await db.insert(chatLogConfig).values({
      id: 1,
      channelName: channel,
      updatedBy: actor.id,
      updatedAt: new Date().toISOString(),
    }).onConflictDoUpdate({
      target: chatLogConfig.id,
      set: {
        channelName: channel,
        updatedBy: actor.id,
        updatedAt: new Date().toISOString(),
      },
    });
  },
  async channelExists(channel) {
    const [row] = await db
      .select({ name: channels.name })
      .from(channels)
      .where(eq(channels.name, channel))
      .limit(1);
    return !!row;
  },
  post: (room, content, imageUrl) => postAsCherribot(room, content, null, imageUrl),
  store: (event) => recordStaffLog(chatLogEntry(event)),
  async writeDeletions(channel, events) {
    await ensureCherribot();
    // Synchronous on purpose: an awaited query inside the callback would run
    // after bun:sqlite had already committed.
    const posted = db.transaction((tx) =>
      events.map((event) => {
        tx.insert(staffLog).values(staffLogRow(chatLogEntry(event))).run();
        return tx
          .insert(messages)
          .values({
            ...cherribotMessage(channel, formatChatLogEvent(event)),
            imageUrl: event.imageUrl ?? null,
          })
          .returning()
          .get();
      }),
    );
    for (const message of posted) broadcast(channel, message);
  },
  reportError(error) {
    console.error("[chat-log] delivery failed", error);
  },
};

const logger = createChatLogger(productionDependencies);
export const {
  getChatLogChannel,
  isChatLogChannel,
  setChatLogChannel,
  stopChatLog,
  writeChatLogEvent,
  writeDeletions: writeChatLogDeletions,
} = logger;

export async function sentLogChannel(room: string, author: ChatLogActor): Promise<string | null> {
  const channel = await logger.sentLogChannel(room, author);
  if (!channel) return null;
  try {
    // The copy is inserted as the bot inside the sender's transaction, which
    // cannot stop to create the account the way postAsCherribot does.
    await ensureCherribot();
    return channel;
  } catch (error) {
    productionDependencies.reportError(error);
    return null;
  }
}
