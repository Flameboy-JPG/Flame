import { useSyncExternalStore } from "react";
import { subscribeNotify } from "./notifyBus";
import { authHeaders } from "./session";

// Direct messages: fetch wrappers, types and one small store shared by the
// chat page's sidebar badge and the DM views. Fed by dm_* frames on the notify
// socket, so nothing here polls.

export interface DmMember {
  id: string;
  username: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  [field: string]: unknown;
}

export type DmSafetyKind = "grooming" | "off_platform" | "age_gap" | "personal_info" | "sextortion";

export const DM_SAFETY_KINDS: readonly DmSafetyKind[] = ["grooming", "off_platform", "age_gap", "personal_info", "sextortion"];

/** The server's latest unexpired safety notice for me in a conversation. */
export interface DmSafetyNotice {
  kind: DmSafetyKind;
  at: string;
}

export interface DmConversation {
  id: string;
  kind: "dm" | "group";
  name: string | null;
  ownerId: string | null;
  members: DmMember[];
  lastMessageAt: string | null;
  lastMessage: { text: string; fromUserId: string; createdAt: string } | null;
  unread: number;
  request: "incoming" | "outgoing" | null;
  /** Absent on rows from before the field existed. */
  safetyNotice?: DmSafetyNotice | null;
}

export interface DmReaction {
  emoji: string;
  userIds: string[];
}

/** The same row the channel list renders (server/routes/chat.ts). */
export interface DmMessage {
  id: number;
  fromUserId: string;
  username: string;
  avatarUrl: string;
  content: string;
  badges?: string;
  sentAt: string;
  editedAt?: string | null;
  replyToId: number | null;
  imageUrl?: string | null;
  reactions?: DmReaction[];
}

export interface TrustStep {
  have: number;
  need: number;
  met: boolean;
}
export interface DmStatus {
  /** Whether this account may use DMs right now (the owner's switch included). */
  enabled: boolean;
  /** Staff turned DMs off for this account alone. */
  disabled?: boolean;
  /** The owner's setting; absent from an older server. */
  access?: "off" | "staff" | "everyone";
  tier: "trusted" | "limited" | "locked";
  trusted: boolean;
  progress: {
    messages: TrustStep;
    ageDays: TrustStep;
    clean: { ok: boolean; days: number };
  };
  hint?: string;
}

export interface DmTyper {
  id: string;
  username: string;
  at: number;
}

export interface DmThread {
  messages: DmMessage[];
  hasMore: boolean;
}

export interface DmState {
  loaded: boolean;
  status: DmStatus | null;
  conversations: DmConversation[];
  requests: DmConversation[];
  threads: Record<string, DmThread>;
  typing: Record<string, DmTyper[]>;
  /** The conversation on screen, so a message for it is not counted unread. */
  activeId: string | null;
  /** Sends the server has not answered yet, drawn greyed under the thread. */
  pending: Record<string, PendingDm[]>;
}

/** A send in flight. It has no id: ids order the thread and name the read
 * position, so a made-up one could leak into either. */
export interface PendingDm {
  key: string;
  content: string;
  replyToId: number | null;
}

/** A refused call. `retryAfter` is seconds, from a 429. */
export class DmError extends Error {
  status: number;
  retryAfter: number | null;
  constructor(message: string, status: number, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** The line shown under the composer for a refused call. */
export function dmErrorText(err: unknown): string {
  if (err instanceof DmError) {
    if (err.status === 429 && err.retryAfter)
      return `${err.message} Try again in ${err.retryAfter}s.`;
    return err.message;
  }
  return "Something went wrong. Try again.";
}

export const NEW_DM_BANNER =
  "Messages here are checked automatically for safety, and staff may review flagged or reported messages.";

// ---- pure helpers (tested) -------------------------------------------------

const time = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

function sameConversation(a: DmConversation, b: DmConversation): boolean {
  return (
    a.name === b.name &&
    a.ownerId === b.ownerId &&
    a.unread === b.unread &&
    a.request === b.request &&
    a.safetyNotice?.kind === b.safetyNotice?.kind &&
    a.safetyNotice?.at === b.safetyNotice?.at &&
    a.lastMessageAt === b.lastMessageAt &&
    a.lastMessage?.text === b.lastMessage?.text &&
    a.lastMessage?.createdAt === b.lastMessage?.createdAt &&
    a.members.length === b.members.length &&
    a.members.every(
      (m, i) =>
        m.id === b.members[i].id &&
        m.username === b.members[i].username &&
        m.displayName === b.members[i].displayName &&
        m.avatarUrl === b.members[i].avatarUrl,
    )
  );
}

export function sortConversations(list: DmConversation[]): DmConversation[] {
  return [...list].sort((a, b) => time(b.lastMessageAt) - time(a.lastMessageAt));
}

/** Insert or replace one conversation, newest activity first. Returns `prev`
 * when nothing changed so a repeated frame re-renders nobody. */
export function upsertConversation(
  prev: DmConversation[],
  conv: DmConversation,
): DmConversation[] {
  const i = prev.findIndex((c) => c.id === conv.id);
  if (i >= 0 && sameConversation(prev[i], conv)) return prev;
  const next = i >= 0 ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
  return sortConversations(next);
}

const isKind = (k: unknown): k is DmSafetyKind => DM_SAFETY_KINDS.includes(k as DmSafetyKind);

/** Set (or clear) one conversation's safety notice. `prev` back when nothing
 * changes, and for a kind this build does not know. */
export function applySafetyNotice(
  prev: DmConversation[],
  id: string,
  notice: DmSafetyNotice | null,
): DmConversation[] {
  if (notice && !isKind(notice.kind)) return prev;
  const c = prev.find((x) => x.id === id);
  if (!c || (c.safetyNotice?.kind === notice?.kind && c.safetyNotice?.at === notice?.at)) return prev;
  return prev.map((x) => (x.id === id ? { ...x, safetyNotice: notice } : x));
}

/** Dismissals live 7 days; `key` is `conversationId:kind`. */
export const SAFETY_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

export function safetyDismissKey(id: string, kind: DmSafetyKind): string {
  return `${id}:${kind}`;
}

export function isSafetyDismissed(map: Record<string, number>, key: string, now: number): boolean {
  const at = map[key];
  return typeof at === "number" && now - at < SAFETY_DISMISS_MS;
}

/** Drops expired keys; returns `map` itself when none expired. */
export function pruneSafetyDismissed(map: Record<string, number>, now: number): Record<string, number> {
  const keys = Object.keys(map);
  const live = keys.filter((k) => isSafetyDismissed(map, k, now));
  return live.length === keys.length ? map : Object.fromEntries(live.map((k) => [k, map[k]]));
}

export function removeConversation(prev: DmConversation[], id: string): DmConversation[] {
  return prev.some((c) => c.id === id) ? prev.filter((c) => c.id !== id) : prev;
}

/** Add or replace a message in id order. `prev` back when it is already there
 * unchanged. */
export function sameReactions(a: DmReaction[] | undefined, b: DmReaction[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  return x.every((g, i) => g.emoji === y[i].emoji && g.userIds.length === y[i].userIds.length && g.userIds.every((u, j) => u === y[i].userIds[j]));
}

/** `userId` adds or removes their reaction in a copy of `groups`, as the server will. */
export function toggleReactionLocal(groups: DmReaction[] | undefined, emoji: string, userId: string): DmReaction[] {
  const cur = groups ?? [];
  const has = cur.find((g) => g.emoji === emoji);
  if (!has) return [...cur, { emoji, userIds: [userId] }];
  const userIds = has.userIds.includes(userId) ? has.userIds.filter((u) => u !== userId) : [...has.userIds, userId];
  return cur.flatMap((g) => (g.emoji !== emoji ? [g] : userIds.length ? [{ emoji, userIds }] : []));
}

export function upsertMessage(prev: DmMessage[], msg: DmMessage): DmMessage[] {
  const i = prev.findIndex((m) => m.id === msg.id);
  if (i >= 0) {
    const old = prev[i];
    if (old.content === msg.content && old.editedAt === msg.editedAt && sameReactions(old.reactions, msg.reactions)) return prev;
    return prev.map((m, j) => (j === i ? msg : m));
  }
  const next = [...prev, msg];
  next.sort((a, b) => a.id - b.id);
  return next;
}

export function removeMessage(prev: DmMessage[], id: number): DmMessage[] {
  return prev.some((m) => m.id === id) ? prev.filter((m) => m.id !== id) : prev;
}

/** Older rows fetched with `before=`, merged under what is already loaded. */
export function mergeOlder(prev: DmMessage[], older: DmMessage[]): DmMessage[] {
  const have = new Set(prev.map((m) => m.id));
  const fresh = older.filter((m) => !have.has(m.id));
  if (!fresh.length) return prev;
  return [...fresh, ...prev].sort((a, b) => a.id - b.id);
}

export function unreadTotal(list: DmConversation[]): number {
  let n = 0;
  for (const c of list) n += c.unread;
  return n;
}

/** Group name, or the other members' names comma-joined (a 1:1 is just them). */
export function conversationTitle(conv: DmConversation, meId: string | undefined): string {
  if (conv.kind === "group" && conv.name?.trim()) return conv.name.trim();
  const others = conv.members.filter((m) => m.id !== meId);
  const list = others.length ? others : conv.members;
  return list.map((m) => m.displayName?.trim() || m.username).join(", ") || "Direct message";
}

export function memberName(m: DmMember): string {
  return m.displayName?.trim() || m.username;
}

/** Live typers, dropping anyone whose last frame is older than `ttl` ms. */
export function activeTypers(list: DmTyper[] | undefined, now: number, ttl = 4000): DmTyper[] {
  return (list ?? []).filter((t) => now - t.at < ttl);
}

// ---- fetch wrappers --------------------------------------------------------

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const hasBody = json !== undefined;
  const res = await fetch(path, {
    ...rest,
    headers: { ...authHeaders(hasBody), ...(rest.headers as Record<string, string>) },
    body: hasBody ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const ra = Number(res.headers.get("Retry-After"));
    throw new DmError(
      typeof data?.error === "string" ? data.error : "Request failed.",
      res.status,
      Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : null,
    );
  }
  return data as T;
}

const post = <T = { ok: true }>(path: string, json: unknown = {}) =>
  call<T>(path, { method: "POST", json });

export const dmApi = {
  status: () => call<DmStatus>("/api/dms/status"),
  list: () => call<{ conversations: DmConversation[] }>("/api/dms"),
  requests: () => call<{ conversations: DmConversation[] }>("/api/dms/requests"),
  open: (userId: string) =>
    post<{ conversation: DmConversation }>("/api/dms/open", { userId }),
  group: (userIds: string[], name?: string) =>
    post<{ conversation: DmConversation }>("/api/dms/group", { userIds, name }),
  rename: (id: string, name: string) =>
    call<{ conversation: DmConversation }>(`/api/dms/${id}`, { method: "PATCH", json: { name } }),
  addMember: (id: string, userId: string) => post(`/api/dms/${id}/members`, { userId }),
  removeMember: (id: string, userId: string) =>
    post(`/api/dms/${id}/members/remove`, { userId }),
  leave: (id: string) => post(`/api/dms/${id}/leave`),
  close: (id: string) => post(`/api/dms/${id}/close`),
  accept: (id: string) => post(`/api/dms/${id}/accept`),
  decline: (id: string) => post(`/api/dms/${id}/decline`),
  messages: (id: string, before?: number) =>
    call<{ messages: DmMessage[]; hasMore: boolean; safetyNotice?: DmSafetyNotice | null }>(
      `/api/dms/${id}/messages?limit=50${before != null ? `&before=${before}` : ""}`,
    ),
  send: (id: string, text: string, replyToId?: number) =>
    post<{ message: DmMessage }>(`/api/dms/${id}/messages`, { text, replyToId }),
  sendGif: (id: string, gifId: string, text?: string, replyToId?: number) =>
    post<{ message: DmMessage }>(`/api/dms/${id}/messages`, { text, gifId, replyToId }),
  react: (messageId: number, emoji: string) =>
    post<{ reactions: DmReaction[] }>(`/api/chat/messages/${messageId}/react`, { emoji }),
  edit: (id: string, messageId: number, text: string) =>
    call<{ message: DmMessage }>(`/api/dms/${id}/messages/${messageId}`, {
      method: "PATCH",
      json: { text },
    }),
  remove: (id: string, messageId: number) =>
    call<{ ok: true }>(`/api/dms/${id}/messages/${messageId}`, { method: "DELETE" }),
  upload: (id: string, file: File, text?: string) => {
    const fd = new FormData();
    fd.append("file", file);
    if (text) fd.append("text", text);
    return call<{ message: DmMessage }>(`/api/dms/${id}/upload`, { method: "POST", body: fd });
  },
  read: (id: string) => post(`/api/dms/${id}/read`),
  typing: (id: string) => post(`/api/dms/${id}/typing`),
  report: (id: string, messageId: number, reason: string) =>
    post(`/api/dms/${id}/report`, { messageId, reason }),
};

// ---- store -----------------------------------------------------------------

const EMPTY: DmState = {
  loaded: false,
  status: null,
  conversations: [],
  requests: [],
  threads: {},
  typing: {},
  activeId: null,
  pending: {},
};

let state: DmState = EMPTY;
const listeners = new Set<() => void>();
let incomingHandler: ((conv: DmConversation) => void) | null = null;

function set(patch: (s: DmState) => DmState) {
  const next = patch(state);
  if (next === state) return;
  state = next;
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useDms(): DmState {
  return useSyncExternalStore(subscribe, () => state);
}

/** A number, so the page that only draws a badge re-renders on that alone. */
export function useDmUnread(): number {
  return useSyncExternalStore(subscribe, () => unreadTotal(state.conversations));
}

export function useDmRequestCount(): number {
  return useSyncExternalStore(subscribe, () => state.requests.length);
}

export function getDmState(): DmState {
  return state;
}

export function setActiveDm(id: string | null) {
  set((s) => (s.activeId === id ? s : { ...s, activeId: id }));
}

function putConversation(conv: DmConversation) {
  set((s) => {
    // A frame or a create/rename reply may not carry the notice; keep ours.
    if (conv.safetyNotice === undefined) {
      const old = s.conversations.find((c) => c.id === conv.id) ?? s.requests.find((c) => c.id === conv.id);
      if (old?.safetyNotice) conv = { ...conv, safetyNotice: old.safetyNotice };
    }
    if (conv.request === "incoming") {
      const requests = upsertConversation(s.requests, conv);
      const conversations = removeConversation(s.conversations, conv.id);
      return requests === s.requests && conversations === s.conversations
        ? s
        : { ...s, requests, conversations };
    }
    const conversations = upsertConversation(s.conversations, conv);
    const requests = removeConversation(s.requests, conv.id);
    return requests === s.requests && conversations === s.conversations
      ? s
      : { ...s, requests, conversations };
  });
}

/** Called after a call that returns the conversation (open, group, rename). */
export const rememberConversation = putConversation;

export function dropConversation(id: string) {
  set((s) => {
    const conversations = removeConversation(s.conversations, id);
    const requests = removeConversation(s.requests, id);
    if (conversations === s.conversations && requests === s.requests && !(id in s.threads))
      return s;
    const threads = { ...s.threads };
    delete threads[id];
    return { ...s, conversations, requests, threads };
  });
}

export function markDmRead(id: string) {
  set((s) => {
    const c = s.conversations.find((x) => x.id === id);
    if (!c || c.unread === 0) return s;
    return {
      ...s,
      conversations: s.conversations.map((x) => (x.id === id ? { ...x, unread: 0 } : x)),
    };
  });
  dmApi.read(id).catch(() => {});
}

function putMessage(id: string, msg: DmMessage) {
  set((s) => {
    const t = s.threads[id];
    if (!t) return s;
    const messages = upsertMessage(t.messages, msg);
    return messages === t.messages ? s : { ...s, threads: { ...s.threads, [id]: { ...t, messages } } };
  });
}

/** Latest page of a conversation. Cached threads are kept and topped up. */
export async function loadThread(id: string): Promise<void> {
  const { messages, hasMore, safetyNotice } = await dmApi.messages(id);
  set((s) => {
    const prev = s.threads[id];
    const notice = safetyNotice === undefined ? null : { safetyNotice };
    const conversations = notice ? applySafetyNotice(s.conversations, id, notice.safetyNotice) : s.conversations;
    const requests = notice ? applySafetyNotice(s.requests, id, notice.safetyNotice) : s.requests;
    let merged = prev ? prev.messages : [];
    for (const m of messages) merged = upsertMessage(merged, m);
    if (!prev) merged = [...messages].sort((a, b) => a.id - b.id);
    return {
      ...s,
      conversations,
      requests,
      threads: { ...s.threads, [id]: { messages: merged, hasMore: prev ? prev.hasMore : hasMore } },
    };
  });
}

export async function loadOlder(id: string): Promise<void> {
  const t = state.threads[id];
  if (!t || !t.messages.length || !t.hasMore) return;
  const { messages, hasMore } = await dmApi.messages(id, t.messages[0].id);
  set((s) => {
    const cur = s.threads[id];
    if (!cur) return s;
    return {
      ...s,
      threads: { ...s.threads, [id]: { messages: mergeOlder(cur.messages, messages), hasMore } },
    };
  });
}

function setReactions(id: string, messageId: number, reactions: DmReaction[]) {
  set((s) => {
    const t = s.threads[id];
    const m = t?.messages.find((x) => x.id === messageId);
    if (!t || !m || sameReactions(m.reactions, reactions)) return s;
    const messages = t.messages.map((x) => (x.id === messageId ? { ...x, reactions } : x));
    return { ...s, threads: { ...s.threads, [id]: { ...t, messages } } };
  });
}

/** Shows the toggle at once, then takes the server's list; a refusal puts it back. */
export async function toggleReaction(id: string, messageId: number, emoji: string, meId: string): Promise<void> {
  const before = state.threads[id]?.messages.find((m) => m.id === messageId)?.reactions;
  setReactions(id, messageId, toggleReactionLocal(before, emoji, meId));
  try {
    const { reactions } = await dmApi.react(messageId, emoji);
    setReactions(id, messageId, reactions);
  } catch (err) {
    setReactions(id, messageId, before ?? []);
    throw err;
  }
}

let pendingSeq = 0;

/** Shows a send at once; the screening call behind it takes a second or two. */
export function addPending(id: string, content: string, replyToId: number | null): string {
  const key = `p${++pendingSeq}`;
  set((s) => ({ ...s, pending: { ...s.pending, [id]: [...(s.pending[id] ?? []), { key, content, replyToId }] } }));
  return key;
}

export function dropPending(id: string, key: string) {
  set((s) => {
    const list = s.pending[id];
    if (!list?.some((p) => p.key === key)) return s;
    return { ...s, pending: { ...s.pending, [id]: list.filter((p) => p.key !== key) } };
  });
}

export function applySent(id: string, msg: DmMessage) {
  putMessage(id, msg);
  set((s) => {
    const c = s.conversations.find((x) => x.id === id) ?? s.requests.find((x) => x.id === id);
    if (!c) return s;
    const next: DmConversation = {
      ...c,
      lastMessageAt: msg.sentAt,
      lastMessage: { text: msg.content, fromUserId: msg.fromUserId, createdAt: msg.sentAt },
    };
    return {
      ...s,
      conversations: s.conversations.some((x) => x.id === id)
        ? upsertConversation(s.conversations, next)
        : s.conversations,
    };
  });
}

export async function refreshDms(): Promise<void> {
  const [status, list, reqs] = await Promise.allSettled([
    dmApi.status(),
    dmApi.list(),
    dmApi.requests(),
  ]);
  set((s) => ({
    ...s,
    loaded: true,
    status: status.status === "fulfilled" ? status.value : s.status,
    conversations:
      list.status === "fulfilled" ? sortConversations(list.value.conversations) : s.conversations,
    requests: reqs.status === "fulfilled" ? reqs.value.conversations : s.requests,
  }));
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
// One pending refetch with a random delay: a frame for a conversation this tab
// has never seen would otherwise be a refetch per frame.
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(
    () => {
      refreshTimer = null;
      void refreshDms();
    },
    200 + Math.random() * 800,
  );
}

type Frame = {
  type?: string;
  conversationId?: string;
  conversation?: DmConversation;
  message?: DmMessage;
  messageId?: number;
  reactions?: DmReaction[];
  userId?: string;
  username?: string;
  kind?: string;
};

function onFrame(raw: unknown, meId: () => string | undefined) {
  const f = raw as Frame | null;
  if (!f || typeof f.type !== "string" || !f.type.startsWith("dm_")) return;
  const id = f.conversationId;
  switch (f.type) {
    case "dm_message": {
      if (!id || !f.message) return;
      putMessage(id, f.message);
      const mine = f.message.fromUserId === meId();
      const known =
        state.conversations.find((c) => c.id === id) ?? state.requests.find((c) => c.id === id);
      if (!known) {
        scheduleRefresh();
        return;
      }
      const watching = state.activeId === id && typeof document !== "undefined" && document.hasFocus();
      const next: DmConversation = {
        ...known,
        lastMessageAt: f.message.sentAt,
        lastMessage: {
          text: f.message.content,
          fromUserId: f.message.fromUserId,
          createdAt: f.message.sentAt,
        },
        unread: mine || watching ? known.unread : known.unread + 1,
      };
      putConversation(next);
      if (!mine && !watching) incomingHandler?.(next);
      return;
    }
    case "dm_message_edit":
      if (id && f.message) putMessage(id, f.message);
      return;
    case "dm_reaction":
      if (id && f.messageId != null && Array.isArray(f.reactions)) setReactions(id, f.messageId, f.reactions);
      return;
    case "dm_message_delete":
      if (!id || f.messageId == null) return;
      set((s) => {
        const t = s.threads[id];
        if (!t) return s;
        const messages = removeMessage(t.messages, f.messageId as number);
        return messages === t.messages ? s : { ...s, threads: { ...s.threads, [id]: { ...t, messages } } };
      });
      return;
    case "dm_conversation":
      if (f.conversation) {
        // Watching it already: the server's count is from before we looked.
        const c =
          state.activeId === f.conversation.id && f.conversation.unread
            ? { ...f.conversation, unread: 0 }
            : f.conversation;
        putConversation(c);
      }
      return;
    case "dm_removed":
      if (id) dropConversation(id);
      return;
    case "dm_safety_notice": {
      if (!id || !isKind(f.kind)) return;
      const notice: DmSafetyNotice = { kind: f.kind, at: new Date().toISOString() };
      set((s) => {
        const conversations = applySafetyNotice(s.conversations, id, notice);
        const requests = applySafetyNotice(s.requests, id, notice);
        return conversations === s.conversations && requests === s.requests ? s : { ...s, conversations, requests };
      });
      return;
    }
    case "dm_typing": {
      if (!id || !f.userId || f.userId === meId()) return;
      const userId = f.userId;
      set((s) => {
        const others = (s.typing[id] ?? []).filter((t) => t.id !== userId);
        return {
          ...s,
          typing: {
            ...s.typing,
            [id]: [...others, { id: userId, username: f.username ?? "Someone", at: Date.now() }],
          },
        };
      });
      return;
    }
  }
}

/** Start listening. One call per chat page; the returned function stops it.
 * `onIncoming` runs for a message nobody is looking at (the ping). */
export function startDms(
  token: string,
  opts: { meId: () => string | undefined; onIncoming?: (c: DmConversation) => void },
): () => void {
  incomingHandler = opts.onIncoming ?? null;
  const link = subscribeNotify(token, {
    onOpen: () => void refreshDms(),
    onFrame: (raw) => onFrame(raw, opts.meId),
  });
  return () => {
    link.close();
    incomingHandler = null;
    state = EMPTY;
    for (const l of [...listeners]) l();
  };
}

/** An edit the caller just made; the frame for it dedupes against this. */
export const applyEdited = putMessage;

export function applyDeleted(id: string, messageId: number) {
  set((s) => {
    const t = s.threads[id];
    if (!t) return s;
    const messages = removeMessage(t.messages, messageId);
    return messages === t.messages ? s : { ...s, threads: { ...s.threads, [id]: { ...t, messages } } };
  });
}

/** Whether a Message button makes sense: DMs are on and the account is not locked. */
export function useDmCanMessage(): boolean {
  return useSyncExternalStore(subscribe, () => !!state.status?.enabled && state.status.tier !== "locked");
}

/** Hide a 1:1 for me only; a new message brings it back. */
export async function closeDm(id: string): Promise<void> {
  await dmApi.close(id);
  dropConversation(id);
  setActiveDm(state.activeId === id ? null : state.activeId);
}
