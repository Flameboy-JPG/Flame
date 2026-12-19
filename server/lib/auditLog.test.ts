import { expect, test } from "bun:test";
import {
  ACTION_LABELS,
  AUDIT_EVENT_TYPES,
  canManageAudit,
  auditLogEntry,
  canUseAsAuditChannel,
  createAuditLogger,
  formatAuditEvent,
  viaOf,
  type AuditEvent,
} from "./auditLog";
import { PERMISSIONS } from "./permissions";

function harness() {
  let channel: string | null = null;
  const posts: { room: string; content: string }[] = [];
  const stored: AuditEvent[] = [];
  const errors: unknown[] = [];
  const logger = createAuditLogger({
    readChannel: async () => channel,
    saveChannel: async (next) => { channel = next; },
    channelExists: async (name) => name !== "missing",
    post: async (room, content) => { posts.push({ room, content }); },
    store: async (event) => { stored.push(event); },
    reportError: (error) => { errors.push(error); },
  });
  return { logger, posts, stored, errors, getChannel: () => channel };
}

test("formats a ban with actor, target, time, duration, and reason", () => {
  expect(formatAuditEvent({
    type: "member.banned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T20:31:08.000Z",
    duration: "7 days",
    reason: "repeated harassment",
  })).toBe(
    "🛡️ @alex banned @sam at 2026-09-14T20:31:08.000Z\n" +
    "Duration: 7 days\nReason: repeated harassment",
  );
});

test("names the report assistant in the headline and the stored entry", () => {
  const event: AuditEvent = {
    type: "member.warned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-10-06T14:00:00.000Z",
    reason: "Sexual comments",
    via: "report_assistant",
  };
  expect(formatAuditEvent(event)).toBe(
    "🛡️ @alex warned @sam via Report assistant at 2026-10-06T14:00:00.000Z\n" +
    "Reason: Sexual comments",
  );
  expect(auditLogEntry(event).data.via).toBe("report_assistant");
});

test("via only accepts the known value, from the body or the query", () => {
  expect(viaOf({ body: { via: "report_assistant" } })).toBe("report_assistant");
  expect(viaOf({ body: undefined, query: { via: "report_assistant" } })).toBe("report_assistant");
  expect(viaOf({ body: { via: "the owner said so" } })).toBeUndefined();
  expect(viaOf({ body: { via: "constructor" } })).toBeUndefined();
  expect(viaOf({ body: null, query: {} })).toBeUndefined();
});

test("redacts network identifiers and neutralizes mentions and newlines", () => {
  const text = formatAuditEvent({
    type: "network.hardware_banned",
    actor: { id: "a", username: "alex" },
    at: "2026-09-14T20:34:12.000Z",
    reason: "@everyone\n# forged",
  });
  expect(text).toContain("Target: [redacted]");
  expect(text).not.toContain("@everyone");
  expect(text).not.toContain("\n# forged");
});

test("redacts sensitive values pasted into a reason", () => {
  const text = formatAuditEvent({
    type: "member.banned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T20:34:12.000Z",
    reason: "IPs 203.0.113.42 and 2001:db8::1234 token=secret-token-123 fingerprint=abcdef0123456789abcdef0123456789",
  });
  expect(text).not.toContain("203.0.113.42");
  expect(text).not.toContain("2001:db8::1234");
  expect(text).not.toContain("secret-token-123");
  expect(text).not.toContain("abcdef0123456789abcdef0123456789");
  expect(text.match(/\[redacted\]/g)?.length).toBe(4);
});

test("includes safe structured details for role administration", () => {
  const text = formatAuditEvent({
    type: "role.assigned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T20:34:12.000Z",
    role: "Moderator",
  });
  expect(text).toContain("assigned a role to @sam");
  expect(text).toContain("Role: Moderator");
});

test("enables, moves, and stops logging with destination notices", async () => {
  const { logger, posts, getChannel } = harness();
  const actor = { id: "a", username: "alex" };

  expect(await logger.setAuditChannel("staff-log", actor)).toBe("enabled");
  expect(await logger.setAuditChannel("staff-log", actor)).toBe("unchanged");
  expect(await logger.setAuditChannel("owners", actor)).toBe("moved");
  expect(posts.map((p) => p.room)).toEqual(["staff-log", "staff-log", "owners"]);
  expect(await logger.stopAuditLog(actor)).toBe("disabled");
  expect(await logger.stopAuditLog(actor)).toBe("already_disabled");
  expect(getChannel()).toBeNull();
});

test("does not deliver normal events after logging is stopped", async () => {
  const { logger, posts } = harness();
  await logger.writeAuditEvent({
    type: "member.unbanned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T21:00:00.000Z",
  });
  expect(posts).toHaveLength(0);
});

test("contains audit delivery failures", async () => {
  const errors: unknown[] = [];
  const logger = createAuditLogger({
    readChannel: async () => "staff-log",
    saveChannel: async () => {},
    channelExists: async () => true,
    post: async () => { throw new Error("write failed"); },
    store: async () => {},
    reportError: (error) => { errors.push(error); },
  });

  await expect(logger.writeAuditEvent({
    type: "member.unbanned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T21:00:00.000Z",
  })).resolves.toBeUndefined();
  expect(errors).toHaveLength(1);
});

test("rejects a missing audit destination without changing configuration", async () => {
  const { logger, getChannel } = harness();
  await expect(
    logger.setAuditChannel("missing", { id: "a", username: "alex" }),
  ).rejects.toThrow("Channel not found");
  expect(getChannel()).toBeNull();
});

test("only the administrator permission can manage audit logging", () => {
  expect(canManageAudit(0)).toBe(false);
  expect(canManageAudit(PERMISSIONS.MANAGE_CHANNELS)).toBe(false);
  expect(canManageAudit(PERMISSIONS.ADMINISTRATOR)).toBe(true);
});

test("audit logging can target text channels but not voice channels", () => {
  expect(canUseAsAuditChannel("text")).toBe(true);
  expect(canUseAsAuditChannel("voice")).toBe(false);
});

test("disables a stale destination instead of creating orphan room messages", async () => {
  let saved: string | null = "missing";
  const posts: string[] = [];
  const logger = createAuditLogger({
    readChannel: async () => saved,
    saveChannel: async (next) => { saved = next; },
    channelExists: async () => false,
    post: async (_room, content) => { posts.push(content); },
    store: async () => {},
    reportError: () => {},
  });
  await logger.writeAuditEvent({
    type: "member.unbanned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T21:00:00.000Z",
  });
  expect(saved).toBeNull();
  expect(posts).toHaveLength(0);
});

test("stores events only while a channel is set", async () => {
  const { logger, stored } = harness();
  const actor = { id: "a", username: "alex" };
  const event: AuditEvent = {
    type: "member.warned",
    actor,
    target: { id: "u", username: "sam" },
    at: "2026-09-14T21:00:00.000Z",
    reason: "spam",
  };
  await logger.writeAuditEvent(event);
  expect(stored).toHaveLength(0);

  await logger.setAuditChannel("staff-log", actor);
  await logger.writeAuditEvent(event);
  expect(stored.map((e) => e.type)).toEqual(["audit.enabled", "member.warned"]);
});

test("a failed store still posts to the channel", async () => {
  const posts: string[] = [];
  const errors: unknown[] = [];
  const logger = createAuditLogger({
    readChannel: async () => "staff-log",
    saveChannel: async () => {},
    channelExists: async () => true,
    post: async (_room, content) => { posts.push(content); },
    store: async () => { throw new Error("insert failed"); },
    reportError: (error) => { errors.push(error); },
  });
  await logger.writeAuditEvent({
    type: "member.kicked",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-09-14T21:00:00.000Z",
  });
  expect(posts).toHaveLength(1);
  expect(errors).toHaveLength(1);
});

test("stored entries get the channel's redaction", () => {
  const entry = auditLogEntry({
    type: "member.banned",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam", label: "from 203.0.113.42" },
    at: "2026-09-14T21:00:00.000Z",
    reason: "alt of 198.51.100.7 token=abc123",
    duration: "7 days",
  });
  expect(entry.kind).toBe("audit");
  expect(entry.target).toEqual({ id: "u", username: "sam" });
  expect(entry.data.reason).toBe("alt of [redacted] token=[redacted]");
  expect(entry.data.targetLabel).toBe("from [redacted]");
  expect(entry.data.duration).toBe("7 days");

  const network = auditLogEntry({
    type: "network.ip_allowed",
    actor: { id: "a", username: "alex" },
    target: { label: "203.0.113.42" },
    at: "2026-09-14T21:00:00.000Z",
  });
  expect(network.target).toBeNull();
  expect(JSON.stringify(network)).not.toContain("203.0.113.42");
});

const RISK_EVENTS = {
  "account.risk_viewed": "viewed the risk dossier of",
  "watch.added": "put a watch on",
  "watch.cleared": "cleared the watch on",
  "watch.autoban_undone": "undid the automatic ban of",
  "risk.link_cleared": "cleared an account link on",
  "risk.mode_changed": "changed the risk check mode",
  "network.list_added": "added a risk list entry",
  "network.list_removed": "removed a risk list entry",
} as const;

test("every audit event type has a label, and the risk events are registered", () => {
  for (const type of AUDIT_EVENT_TYPES) expect(ACTION_LABELS[type]).toBeTruthy();
  expect(Object.keys(ACTION_LABELS).sort()).toEqual([...AUDIT_EVENT_TYPES].sort());
  for (const [type, label] of Object.entries(RISK_EVENTS)) {
    expect(AUDIT_EVENT_TYPES).toContain(type as (typeof AUDIT_EVENT_TYPES)[number]);
    expect(ACTION_LABELS[type as keyof typeof RISK_EVENTS]).toBe(label);
  }
});

test("risk list events hide their target and never carry a network value", () => {
  const pasted =
    "school AS15169 203.0.113.0/24 2001:db8::/32 did:0190a3f2-7c1e-7a3b-9d11-5b6f0c2e8a41 " +
    "hw:abcdef0123456789abcdef0123456789 0190a3f2-7c1e-7a3b-9d11-5b6f0c2e8a41 " +
    "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
  for (const type of ["network.list_added", "network.list_removed"] as const) {
    const event: AuditEvent = {
      type,
      actor: { id: "a", username: "alex" },
      target: { label: "AS15169", id: "203.0.113.42" },
      at: "2026-10-15T10:00:00.000Z",
      note: pasted,
      changes: pasted,
      reason: pasted,
    };
    const text = formatAuditEvent(event);
    const entry = JSON.stringify(auditLogEntry(event));
    expect(text).toContain("Target: [redacted]");
    expect(text).toContain(RISK_EVENTS[type]);
    for (const out of [text, entry]) {
      expect(out).not.toContain("15169");
      expect(out).not.toContain("203.0.113");
      expect(out).not.toContain("2001");
      expect(out).not.toContain("0190a3f2");
      expect(out).not.toContain("abcdef0123456789");
    }
    expect(auditLogEntry(event).target).toBeNull();
    expect(auditLogEntry(event).data.targetLabel).toBeUndefined();
  }
});

test("the other risk events name the account and keep their notes", () => {
  const text = formatAuditEvent({
    type: "watch.added",
    actor: { id: "a", username: "alex" },
    target: { id: "u", username: "sam" },
    at: "2026-10-15T10:00:00.000Z",
    note: "linked to a banned account",
  });
  expect(text).toBe(
    "🛡️ @alex put a watch on @sam at 2026-10-15T10:00:00.000Z\nNote: linked to a banned account",
  );
  expect(formatAuditEvent({
    type: "risk.mode_changed",
    actor: { id: "a", username: "alex" },
    at: "2026-10-15T10:00:00.000Z",
    changes: "log to enforce",
  })).toBe("🛡️ @alex changed the risk check mode at 2026-10-15T10:00:00.000Z\nChanges: log to enforce");
});
