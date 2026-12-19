import { openLiveSocket, type LiveSocket } from "./ws";

// The one /api/notify/stream socket of this JS realm. The shell's reporter and
// the chat page each used to open their own; both attach to the same per-user
// channel on the server, so every frame for the user was sent and parsed twice.
// Whoever subscribes first opens it and whoever leaves last closes it, so a
// page works the same with or without the reporter mounted.

export interface NotifySubscriber {
  /** Every time the socket opens, the first time and after each reconnect.
   * A subscriber that joins a socket already open gets it once, right away. */
  onOpen?: () => void;
  onFrame?: (frame: unknown) => void;
  /** Presence deltas only go to a socket that asked for them. */
  presence?: boolean;
}

export interface NotifyLink {
  send: (data: string) => void;
  isOpen: () => boolean;
  /** Leave. Safe to call twice. */
  close: () => void;
}

type Channel = { sock: LiveSocket; subs: Set<NotifySubscriber> };

const PRESENCE_ON = '{"sub":"presence"}';
const PRESENCE_OFF = '{"unsub":"presence"}';

export function createNotifyBus(open: typeof openLiveSocket) {
  // Per token: during an account switch the old account's subscribers are
  // still leaving while the new one's arrive, and neither may see the other's
  // frames.
  const channels = new Map<string, Channel>();

  const wantsPresence = (ch: Channel) => {
    for (const s of ch.subs) if (s.presence) return true;
    return false;
  };

  // A copy, because a handler may subscribe or leave while it runs, and each
  // in its own try so one that throws does not cost the others the frame.
  const each = (ch: Channel, run: (s: NotifySubscriber) => void) => {
    for (const s of [...ch.subs]) {
      try {
        run(s);
      } catch {
        /* that subscriber's problem */
      }
    }
  };

  return function subscribe(token: string, sub: NotifySubscriber): NotifyLink {
    let found = channels.get(token);
    if (!found) {
      const made: Channel = {
        subs: new Set(),
        sock: open(`/api/notify/stream?token=${encodeURIComponent(token)}`, {
          onOpen: () => {
            // The server keeps the subscription on the socket object, so a
            // reconnect starts without one. Before the handlers, so the
            // snapshot they fetch cannot be older than the first delta.
            if (wantsPresence(made)) made.sock.send(PRESENCE_ON);
            each(made, (s) => s.onOpen?.());
          },
          onMessage: (frame) => each(made, (s) => s.onFrame?.(frame)),
        }),
      };
      channels.set(token, made);
      found = made;
    }
    const ch = found;

    const hadPresence = wantsPresence(ch);
    ch.subs.add(sub);
    if (ch.sock.isOpen()) {
      if (sub.presence && !hadPresence) ch.sock.send(PRESENCE_ON);
      // It missed the open event. Deferred so the caller is holding the link
      // its onOpen is likely to use.
      queueMicrotask(() => {
        if (ch.subs.has(sub) && ch.sock.isOpen()) sub.onOpen?.();
      });
    }

    return {
      send: (data) => ch.sock.send(data),
      isOpen: () => ch.sock.isOpen(),
      close: () => {
        if (!ch.subs.delete(sub)) return;
        if (ch.subs.size === 0) {
          channels.delete(token);
          ch.sock.close();
        } else if (sub.presence && !wantsPresence(ch)) {
          // The reporter still holds the socket; without this the server
          // would keep sending it every join and leave on the site.
          ch.sock.send(PRESENCE_OFF);
        }
      },
    };
  };
}

export const subscribeNotify = createNotifyBus(openLiveSocket);
