import { expect, test } from "bun:test";
import {
  canManageChatLog,
  canUseAsChatLogChannel,
  chatLogEntry,
  createChatLogger,
  formatChatLogEvent,
  sentLogRow,
} from "./chatLog";
import { PERMISSIONS } from "./permissions";

function harness() {
  let channel: string | null = null;
  const posts: { room: string; content: string }[] = [];
  const stored: string[] = [];
  const errors: unknown[] = [];
  const batches: { room: string; ids: number[] }[] = [];
  const logger = createChatLogger({
    readChannel: async () => channel,
    saveChannel: async (next) => { channel = next; },
    channelExists: async (name) => name !== "missing",
    post: async (room, content) => { posts.push({ room, content }); },
    store: async (event) => { stored.push(event.type); },
    writeDeletions: async (room, events) => { batches.push({ room, ids: events.map((e) => e.messageId) }); },
    reportError: (error) => { errors.push(error); },
  });
  return { logger, posts, stored, batches, errors, getChannel: () => channel };
}

test("formats sent messages with safe author, channel, content, and attachments", () => {
  const text = formatChatLogEvent({
    type: "message.sent",
    messageId: 42,
    author: { id: "u1", username: "sam" },
    room: "general",
    at: "2026-09-15T12:00:00.000Z",
    content: "hello @everyone\n# forged",
    attachments: ["image", "poll"],
  });

  expect(text).toBe(
    "💬 #general @sam sent message 42 at 2026-09-15T12:00:00.000Z\n" +
    "Content: hello ＠everyone # forged\nAttachments: image, poll",
  );
});

test("formats edits with the previous and replacement text", () => {
  expect(formatChatLogEvent({
    type: "message.edited",
    messageId: 7,
    author: { id: "u1", username: "sam" },
    room: "general",
    at: "2026-09-15T12:01:00.000Z",
    previousContent: "before",
    content: "after",
  })).toBe(
    "✏️ #general @sam edited message 7 at 2026-09-15T12:01:00.000Z\n" +
    "Before: before\nAfter: after",
  );
});

test("formats deletions with the original text and deleting actor", () => {
  expect(formatChatLogEvent({
    type: "message.deleted",
    messageId: 9,
    author: { id: "u1", username: "sam" },
    actor: { id: "mod", username: "alex" },
    room: "general",
    at: "2026-09-15T12:02:00.000Z",
    content: "removed text",
  })).toBe(
    "🗑️ #general @sam's message 9 was deleted by @alex at 2026-09-15T12:02:00.000Z\n" +
    "Content: removed text",
  );
});

test("enables, moves, and stops logging with destination notices", async () => {
  const { logger, posts, getChannel } = harness();
  const actor = { id: "a", username: "alex" };

  expect(await logger.setChatLogChannel("chat-log", actor)).toBe("enabled");
  expect(await logger.setChatLogChannel("chat-log", actor)).toBe("unchanged");
  expect(await logger.setChatLogChannel("owners", actor)).toBe("moved");
  expect(posts.map((post) => post.room)).toEqual(["chat-log", "chat-log", "owners"]);
  expect(await logger.stopChatLog(actor)).toBe("disabled");
  expect(await logger.stopChatLog(actor)).toBe("already_disabled");
  expect(getChannel()).toBeNull();
});

test("does not copy messages sent in the log destination", async () => {
  const { logger, posts } = harness();
  await logger.setChatLogChannel("chat-log", { id: "a", username: "alex" });
  posts.length = 0;

  await logger.writeChatLogEvent({
    type: "message.sent",
    messageId: 1,
    author: { id: "u", username: "sam" },
    room: "chat-log",
    at: "2026-09-15T12:00:00.000Z",
    content: "do not echo",
  });

  expect(posts).toHaveLength(0);
});

test("only administrators can manage chat logging into text channels", () => {
  expect(canManageChatLog(0)).toBe(false);
  expect(canManageChatLog(PERMISSIONS.MANAGE_CHANNELS)).toBe(false);
  expect(canManageChatLog(PERMISSIONS.ADMINISTRATOR)).toBe(true);
  expect(canUseAsChatLogChannel("text")).toBe(true);
  expect(canUseAsChatLogChannel("voice")).toBe(false);
});

test("rejects a missing destination without changing configuration", async () => {
  const { logger, getChannel } = harness();
  await expect(
    logger.setChatLogChannel("missing", { id: "a", username: "alex" }),
  ).rejects.toThrow("Channel not found");
  expect(getChannel()).toBeNull();
});

test("disables a stale destination and contains delivery failures", async () => {
  let channel: string | null = "missing";
  const errors: unknown[] = [];
  const logger = createChatLogger({
    readChannel: async () => channel,
    saveChannel: async (next) => { channel = next; },
    channelExists: async (name) => name !== "missing",
    post: async () => { throw new Error("write failed"); },
    store: async () => {},
    writeDeletions: async () => {},
    reportError: (error) => { errors.push(error); },
  });
  const event = {
    type: "message.sent" as const,
    messageId: 1,
    author: { id: "u", username: "sam" },
    room: "general",
    at: "2026-09-15T12:00:00.000Z",
    content: "hello",
  };

  await expect(logger.writeChatLogEvent(event)).resolves.toBeUndefined();
  expect(channel).toBeNull();

  channel = "chat-log";
  await expect(logger.writeChatLogEvent(event)).resolves.toBeUndefined();
  expect(errors).toHaveLength(1);
});

test("stores edits and deletes but not sends", async () => {
  const { logger, stored } = harness();
  const author = { id: "u", username: "sam" };
  const base = { messageId: 7, author, room: "general", at: "2026-09-15T12:00:00.000Z" };
  await logger.setChatLogChannel("chat-log", { id: "a", username: "alex" });
  await logger.writeChatLogEvent({ ...base, type: "message.sent", content: "hi" });
  await logger.writeChatLogEvent({ ...base, type: "message.edited", previousContent: "hi", content: "hey" });
  await logger.writeChatLogEvent({
    ...base, type: "message.deleted", actor: { id: "m", username: "mod" }, content: "hey",
  });
  expect(stored).toEqual(["message.edited", "message.deleted"]);
});

test("a deletion through the report assistant says so in the log", () => {
  const event = {
    type: "message.deleted" as const,
    messageId: 9,
    author: { id: "u1", username: "sam" },
    actor: { id: "mod", username: "alex" },
    room: "general",
    at: "2026-10-06T14:00:00.000Z",
    content: "removed text",
    via: "report_assistant" as const,
  };
  expect(formatChatLogEvent(event).split("\n")[0]).toBe(
    "🗑️ #general @sam's message 9 was deleted by @alex via Report assistant at 2026-10-06T14:00:00.000Z",
  );
  expect(chatLogEntry(event).data.via).toBe("report_assistant");
});

test("a deleted message is filed under its author, done by the deleter", () => {
  const entry = chatLogEntry({
    type: "message.deleted",
    messageId: 7,
    author: { id: "u", username: "sam" },
    actor: { id: "m", username: "mod" },
    room: "general",
    at: "2026-09-15T12:00:00.000Z",
    content: "gone",
    imageUrl: "/uploads/x.png",
  });
  expect(entry).toEqual({
    kind: "chat",
    type: "message.deleted",
    at: "2026-09-15T12:00:00.000Z",
    actor: { id: "m", username: "mod" },
    target: { id: "u", username: "sam" },
    data: { room: "general", messageId: 7, content: "gone", imageUrl: "/uploads/x.png" },
  });
});

test("a purge's deletions go out as one batch, minus any made in the log itself", async () => {
  const { logger, batches, posts, stored } = harness();
  const deleted = (messageId: number, room: string) => ({
    type: "message.deleted" as const,
    messageId,
    author: { id: "u", username: "sam" },
    actor: { id: "m", username: "mod" },
    room,
    at: "2026-10-10T12:00:00.000Z",
    content: "gone",
  });

  await logger.writeDeletions([deleted(1, "general")]);
  expect(batches).toEqual([]);

  await logger.setChatLogChannel("chat-log", { id: "a", username: "alex" });
  posts.length = 0;
  await logger.writeDeletions([deleted(1, "general"), deleted(2, "chat-log"), deleted(3, "general")]);
  await logger.writeDeletions([deleted(4, "chat-log")]);
  expect(batches).toEqual([{ room: "chat-log", ids: [1, 3] }]);
  // Nothing went through the one-at-a-time path as well.
  expect(posts).toEqual([]);
  expect(stored).toEqual([]);
});

test("a send is told where its copy goes, or nowhere", async () => {
  const { logger, getChannel } = harness();
  const author = { id: "u", username: "sam" };
  expect(await logger.sentLogChannel("general", author)).toBeNull();

  await logger.setChatLogChannel("chat-log", { id: "a", username: "alex" });
  expect(await logger.sentLogChannel("general", author)).toBe("chat-log");
  // The log does not log itself.
  expect(await logger.sentLogChannel("chat-log", author)).toBeNull();

  // A destination that has since been deleted switches logging off.
  let channel: string | null = "missing";
  const errors: unknown[] = [];
  const stale = createChatLogger({
    readChannel: async () => {
      if (channel === "broken") throw new Error("read failed");
      return channel;
    },
    saveChannel: async (next) => { channel = next; },
    channelExists: async (name) => name !== "missing",
    post: async () => {},
    store: async () => {},
    writeDeletions: async () => {},
    reportError: (error) => { errors.push(error); },
  });
  expect(await stale.sentLogChannel("general", author)).toBeNull();
  expect(channel).toBeNull();
  // A failure is no destination, and never an error for the send.
  channel = "broken";
  expect(await stale.sentLogChannel("general", author)).toBeNull();
  expect(errors).toHaveLength(1);
  expect(getChannel()).toBe("chat-log");
});

test("the copy a send stores is the post the log used to make", () => {
  const stored = {
    id: 42,
    fromUserId: "u1",
    username: "sam",
    room: "general",
    sentAt: "2026-09-15T12:00:00.000Z",
    content: "look at this",
    imageUrl: "/uploads/a_b.webp",
    pollId: "p1",
  } as Parameters<typeof sentLogRow>[1];
  const row = sentLogRow("chat-log", stored);
  expect(row).toMatchObject({ room: "chat-log", fromUserId: "cherribot", imageUrl: "/uploads/a_b.webp" });
  expect(row.content).toBe(
    formatChatLogEvent({
      type: "message.sent",
      messageId: 42,
      author: { id: "u1", username: "sam" },
      room: "general",
      at: "2026-09-15T12:00:00.000Z",
      content: "look at this",
      imageUrl: "/uploads/a_b.webp",
      attachments: ["image", "poll"],
    }),
  );
});
