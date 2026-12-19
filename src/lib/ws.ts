import { apiOrigin } from "./api-origin";
import { reconnectDelay } from "./reconnectDelay";

export interface LiveSocket {
  close: () => void;
  send: (data: string) => void;
  /** True while the underlying socket is open; presence can lean on it. */
  isOpen: () => boolean;
}

interface Handlers {
  
  onOpen?: () => void;
  
  onMessage: (data: unknown) => void;
}

// How long a socket has to stay open before the backoff starts over.
const STABLE_OPEN_MS = 10_000;

export function openLiveSocket(path: string, handlers: Handlers): LiveSocket {
  let ws: WebSocket | null = null;
  let closed = false;
  let attempts = 0;
  // Whether the server has ever proved it serves this socket (a frame, or a
  // stable open). Until then the backoff is allowed to grow to a minute.
  let worked = false;
  // A reconnect came due while the tab was hidden and is owed on return.
  let parked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;

  const wsUrl = () => {
    // Same-origin deploys talk to the page's own host; CDN builds must reach
    // the baked backend (refined by the pool probe) or the socket dies against
    // the CDN, which has no such route.
    const base = apiOrigin();
    if (base) {
      const u = new URL(base);
      const proto = u.protocol === "https:" ? "wss:" : "ws:";
      const prefix = u.pathname.replace(/\/+$/, "");
      return `${proto}//${u.host}${prefix}${path}`;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}${path}`;
  };

  const connect = () => {
    if (closed) return;
    const socket = new WebSocket(wsUrl());
    ws = socket;
    socket.onopen = () => {
      // Not reset here: a server that accepts the upgrade and then closes at
      // once (rate limit, duplicate identity) would be retried every second
      // forever, and each open re-runs onOpen's fetches.
      stableTimer = setTimeout(() => {
        attempts = 0;
        worked = true;
      }, STABLE_OPEN_MS);
      handlers.onOpen?.();
    };
    socket.onmessage = (e) => {
      // A first frame proves the server is serving us, not just accepting.
      attempts = 0;
      worked = true;
      try {
        handlers.onMessage(JSON.parse(e.data));
      } catch {
        // A frame that is not JSON (or a handler that throws) must not kill
        // the socket; the next frame is independent of it.
      }
    };
    socket.onclose = (e) => {
      clearTimeout(stableTimer);
      if (closed || ws !== socket) return;
      const delay = reconnectDelay(e.code, attempts, Math.random(), worked);
      attempts++;
      timer = setTimeout(retry, delay);
    };
    socket.onerror = () => socket.close();
  };

  // On a network that blocks WebSockets a hidden tab would otherwise fail a
  // handshake every backoff period for as long as it stays open, so a socket
  // that has never worked waits for the tab to be shown. One that was working
  // and dropped keeps retrying while hidden: a background tab is how people
  // get chat pings, and staying disconnected would also show them as offline.
  const retry = () => {
    if (document.hidden && !worked) parked = true;
    else connect();
  };
  const onVisible = () => {
    if (document.hidden || !parked) return;
    parked = false;
    connect();
  };
  document.addEventListener("visibilitychange", onVisible);

  connect();

  return {
    close: () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) clearTimeout(timer);
      clearTimeout(stableTimer);
      ws?.close();
    },
    send: (data: string) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    },
    isOpen: () => ws?.readyState === WebSocket.OPEN,
  };
}
