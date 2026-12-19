// Browser notifications for chat pings. The page shows them itself while it
// is open; a closed tab relies on the push subscription registered below and
// the handlers in public/sw.js.

import { authHeaders, getSessionToken } from "./session";
import { viewAs } from "./viewAs";

export type MentionEvent = {
  room: string;
  from?: string;
  preview?: string;
  everyone?: boolean;
  staff?: boolean;
};

// The channel the chat page is currently showing, if any, so a ping for the
// room already on screen and focused does not also raise a notification.
let activeChatRoom: string | null = null;
export function setActiveChatRoom(room: string | null) {
  activeChatRoom = room;
}

export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function notificationPermission(): NotificationPermission | "unsupported" {
  return notificationsSupported() ? Notification.permission : "unsupported";
}

/** Asks once, from a user gesture. Resolves to the final permission. */
export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!notificationsSupported()) return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    const result = await Notification.requestPermission();
    if (result === "granted") void syncPushSubscription();
    return result;
  } catch {
    return Notification.permission;
  }
}

export function mentionTitle(ev: MentionEvent): string {
  const who = ev.from ? `@${ev.from}` : "Someone";
  if (ev.staff) return `${who} pinged staff in #${ev.room}`;
  if (ev.everyone) return `${who} pinged everyone in #${ev.room}`;
  return `${who} mentioned you in #${ev.room}`;
}

export function shouldNotifyInPage(ev: MentionEvent): boolean {
  if (!notificationsSupported() || Notification.permission !== "granted") return false;
  // On screen and focused: the highlight in chat is enough.
  if (document.hasFocus() && activeChatRoom === ev.room) return false;
  return true;
}

let onClick: ((room: string) => void) | null = null;
/** Where a click should take the viewer; registered by whoever has a router. */
export function onMentionNotificationClick(fn: ((room: string) => void) | null) {
  onClick = fn;
}

export function showMentionNotification(ev: MentionEvent): void {
  if (!shouldNotifyInPage(ev)) return;
  try {
    const n = new Notification(mentionTitle(ev), {
      body: ev.preview ?? "",
      tag: `mention:${ev.room}`,
      silent: false,
    });
    n.onclick = () => {
      window.focus();
      onClick?.(ev.room);
      n.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; the
    // push path covers those.
  }
}

// --- push -------------------------------------------------------------------

function base64UrlToBytes(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let syncing: Promise<void> | null = null;

/** Registers this browser for push once the user has granted notifications
 * and is signed in. Quietly does nothing when the server has no VAPID keys,
 * there is no service worker on this origin (the CDN build), or the browser
 * lacks push. Safe to call often. */
export function syncPushSubscription(): Promise<void> {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const token = getSessionToken();
      // The browser is the owner's: their notifications must not come to it.
      if (!token || viewAs) return;
      if (!notificationsSupported() || Notification.permission !== "granted") return;
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) return;
      const cfg = await fetch("/api/push/config")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const publicKey: string | null = cfg?.publicKey ?? null;
      if (!publicKey) return;
      let sub = await registration.pushManager.getSubscription();
      if (!sub) {
        sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(publicKey) as BufferSource,
        });
      }
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(sub.toJSON()),
      });
    } catch {
      // Push is a nicety; nothing here should surface to the user.
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** Stops this browser receiving the signed-in account's pushes. Call it while
 * the session token is still valid: the server only deletes a subscription
 * for its owner. */
export async function unsubscribePush(): Promise<void> {
  try {
    // Signing out of a view-as window would take the owner's own browser off push.
    if (viewAs) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager.getSubscription();
    if (!sub) return;
    const { endpoint } = sub;
    // The browser's own subscription goes first. That alone ends delivery, so
    // a request that fails below (offline, token already revoked) cannot leave
    // the next person on a shared machine with this account's mentions.
    await sub.unsubscribe();
    if (!getSessionToken()) return;
    await fetch("/api/push/subscribe", {
      method: "DELETE",
      headers: authHeaders(true),
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    // Signing out must not wait on, or fail because of, push.
  }
}
