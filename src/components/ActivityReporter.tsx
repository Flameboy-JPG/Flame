import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { subscribeNotify, type NotifyLink } from "../lib/notifyBus";
import { deepActiveElement } from "../lib/app-root";
import {
  type Activity,
  ingestActivity,
  reportActivity,
} from "../lib/activity";
import { emitWalletEvent, type WalletEvent } from "../lib/wallet";
import {
  type MentionEvent,
  onMentionNotificationClick,
  showMentionNotification,
  syncPushSubscription,
} from "../lib/notifications";
import { refreshMeFor } from "../lib/me";
import { getSessionToken } from "../lib/session";
import { NAME } from "../lib/brand";

// Anonymous visitors get a server-signed token on their first heartbeat and
// send it back on every later one, so one browser counts once no matter how
// many tabs it has open. Kept in localStorage rather than a cookie because
// the API may be on another origin (the CDN builds).
const VISITOR_TOKEN_KEY = "cherri_visitor_token";

const IDLE_AFTER_MS = 10 * 60_000;

// Login, Profile and Chat fire cherri:session after storing or removing the
// token.
const onSessionChange = (changed: () => void) => {
  window.addEventListener("cherri:session", changed);
  return () => window.removeEventListener("cherri:session", changed);
};

function deriveActivity(pathname: string, params: URLSearchParams): Activity | null {
  const now = Date.now();
  if (pathname.startsWith("/emu")) {
    const name = params.get("name")?.trim();
    const system = params.get("system")?.trim();
    return {
      kind: "game",
      title: name || "In the emulator",
      subtitle: system || undefined,
      url: pathname,
      since: now,
    };
  }
  if (pathname === "/g") return { kind: "game", title: "Browsing games", url: pathname, since: now };
  if (pathname === "/music") return { kind: "music", title: "Browsing music", url: pathname, since: now };
  if (pathname === "/chat") return { kind: "page", title: "In chat", url: pathname, since: now };
  if (pathname === "/members") return { kind: "page", title: "Browsing members", url: pathname, since: now };
  if (pathname === "/profile" || pathname.startsWith("/profile/view/")) {
    return { kind: "page", title: "On a profile", url: pathname, since: now };
  }
  if (pathname === "/" || pathname === "/h" || pathname === "/l") {
    return { kind: "page", title: `On ${NAME}`, url: pathname, since: now };
  }
  return { kind: "page", title: `On ${NAME}`, url: pathname, since: now };
}

export default function ActivityReporter() {
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  // This root outlives a sign-in or sign-out made inside a shell tab. Read
  // once, the token here stayed the old one (or none): the reporter held a
  // second notify socket beside the chat tab's, or none at all, which is the
  // socket wallet toasts ride on.
  const sessionToken = useSyncExternalStore(onSessionChange, getSessionToken);

  // The open notify socket is presence enough; the heartbeat below only has
  // to run while it is down. The server stamps a heartbeat when a socket
  // closes, so the gap until the next tick never shows as offline.
  const notifySock = useRef<NotifyLink | null>(null);
  const idleRef = useRef(false);
  useEffect(() => {
    if (!sessionToken) return;
    // Shared with any chat tab in this window: one socket, each frame parsed
    // once, and whoever leaves last closes it.
    const sock = subscribeNotify(
      sessionToken,
      {
        // The server keeps idle per socket, so a reconnect starts blank and
        // has to state it again.
        onOpen: () => sock.send(`{"idle":${idleRef.current}}`),
        onFrame: (raw) => {
          const ev = raw as { type?: string; userId?: string; activity?: Activity | null };
          if (ev?.type === "activity" && typeof ev.userId === "string") {
            ingestActivity(ev.userId, ev.activity ?? null);
            return;
          }
          // Pings raise a browser notification from here rather than the
          // chat page, so they show on every page of the site. The chat page
          // still owns the sound and the unread badge.
          if (ev?.type === "mention") {
            const m = raw as MentionEvent;
            if (typeof m.room === "string") showMentionNotification(m);
            return;
          }
          // The mod panel's Deletions tab listens for this rather than
          // opening a second notify socket.
          if (ev?.type === "account_deletions_changed") {
            window.dispatchEvent(new Event("cherri:account-deletions"));
            return;
          }
          // Staff reset this user's name or picture, or their media access.
          // The chat page handles these too, but with no chat tab open nobody
          // did, and the identity the shell and profile share stayed as it
          // was before the reset.
          if (
            ev?.type === "username_reset" ||
            ev?.type === "display_reset" ||
            ev?.type === "pfp_reset" ||
            ev?.type === "banner_reset" ||
            ev?.type === "bio_reset" ||
            ev?.type === "media_revoked"
          ) {
            refreshMeFor(raw);
            return;
          }
          if (ev?.type === "play_invite") {
            window.dispatchEvent(new CustomEvent("cherri:play_invite", { detail: raw }));
            return;
          }
          // Wallet traffic rides the same socket — hand it to WalletToasts
          // rather than opening a second connection for it.
          if (
            ev?.type === "wallet_delta" ||
            ev?.type === "earn_capped" ||
            ev?.type === "achievement_unlocked" ||
            ev?.type === "gift_received"
          ) {
            emitWalletEvent(raw as WalletEvent);
          }
        },
      },
    );
    notifySock.current = sock;
    return () => {
      notifySock.current = null;
      sock.close();
    };
  }, [sessionToken]);

  // Idle after IDLE_AFTER_MS without input. Only the edges are sent, so the
  // socket carries two frames per away spell rather than one per mousemove.
  useEffect(() => {
    if (!sessionToken) return;
    let lastInput = Date.now();
    const setIdle = (idle: boolean) => {
      idleRef.current = idle;
      notifySock.current?.send(`{"idle":${idle}}`);
    };
    const onInput = () => {
      lastInput = Date.now();
      if (idleRef.current) setIdle(false);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") onInput();
    };
    const tick = () => {
      // Input inside an iframe (a proxied site, an emulator game) never
      // reaches this window, so a focused frame on a visible tab counts.
      if (
        document.visibilityState === "visible" &&
        deepActiveElement() instanceof HTMLIFrameElement
      ) {
        lastInput = Date.now();
      }
      if (!idleRef.current && Date.now() - lastInput >= IDLE_AFTER_MS) setIdle(true);
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, onInput, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(tick, 30_000);
    return () => {
      for (const e of events) window.removeEventListener(e, onInput);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
      idleRef.current = false;
    };
  }, [sessionToken]);

  // Where a notification click lands, and the push registration for closed
  // tabs. Both need a signed-in user; the registration also needs the
  // permission the chat page asks for on first send.
  useEffect(() => {
    onMentionNotificationClick((room) => navigate(`/chat?room=${encodeURIComponent(room)}`));
    return () => onMentionNotificationClick(null);
  }, [navigate]);
  useEffect(() => {
    if (!sessionToken) return;
    void syncPushSubscription();
  }, [sessionToken]);

  // Presence heartbeat. The notify socket above is the fast path, but it dies
  // in ways the app doesn't (backgrounded tab, sleep, proxy timeout), and
  // without this you go offline to everyone while still using the site.
  // Signed-out visitors heartbeat too, so the site counter is everyone on
  // the site and not only accounts.
  useEffect(() => {
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      if (sessionToken && notifySock.current?.isOpen()) return;
      let visitorToken: string | null = null;
      try {
        visitorToken = sessionToken ? null : localStorage.getItem(VISITOR_TOKEN_KEY);
      } catch {
        /* storage blocked */
      }
      void fetch("/api/presence/heartbeat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify(visitorToken ? { visitorToken } : {}),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { visitorToken?: string } | null) => {
          if (!sessionToken && typeof d?.visitorToken === "string") {
            try {
              localStorage.setItem(VISITOR_TOKEN_KEY, d.visitorToken);
            } catch {
              /* storage blocked */
            }
          }
        })
        .catch(() => {});
    };
    // Signed in, the notify socket opened by the effect above is still
    // connecting at this point, so an immediate ping would always be sent and
    // then duplicated by the socket. Give it 3 s; ping skips if it is open.
    let first: ReturnType<typeof setTimeout> | undefined;
    if (sessionToken) first = setTimeout(ping, 3000);
    else ping();
    const timer = setInterval(ping, 25_000);
    // Coming back from a background tab shouldn't wait out the interval.
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [sessionToken]);

  // App.tsx (the browser-shell) mounts only on "/" and runs its own
  // music-aware reporter — skip here so we don't stomp its richer state.
  const activity = useMemo(
    () => (pathname === "/" ? null : deriveActivity(pathname, searchParams)),
    [pathname, searchParams],
  );

  const lastKeyRef = useRef<string>("");
  useEffect(() => {
    if (!sessionToken) return;
    const key = activity
      ? `${activity.kind}|${activity.title}|${activity.subtitle ?? ""}|${activity.url ?? ""}`
      : "";
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    const t = setTimeout(() => {
      void reportActivity(sessionToken, activity);
    }, 500);
    return () => clearTimeout(t);
  }, [activity, sessionToken]);

  return null;
}
