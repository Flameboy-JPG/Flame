import { useEffect, useState } from "react";

// Wallet events pushed over the /api/notify/stream socket. ActivityReporter
// listens on it (lib/notifyBus.ts) and forwards anything wallet-shaped here,
// so nothing else needs its own connection.
export type WalletEvent =
  | {
      type: "wallet_delta";
      delta: number;
      reason: string;
      earnedToday?: number;
      cap?: number;
      capped?: boolean;
    }
  | { type: "earn_capped"; reason: string; cap: number }
  | {
      type: "achievement_unlocked";
      code: string;
      title: string;
      reward: number;
      nominalReward?: number;
    }
  | {
      type: "gift_received";
      from: string;
      kind: "coins" | "avatar_decoration" | "username_color" | "name_tag" | "profile_effect" | "plus_pass";
      amount?: number;
      itemName?: string;
    };

const listeners = new Set<(ev: WalletEvent) => void>();

export function emitWalletEvent(ev: WalletEvent) {
  for (const fn of listeners) fn(ev);
}

export function onWalletEvent(fn: (ev: WalletEvent) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export interface WalletToast {
  id: number;
  title: string;
  detail?: string;
  tone: "earn" | "spend" | "capped";
}

let nextId = 1;

// earn() broadcasts earn_capped on *every* earn attempt once the cap is hit,
// and chat pays a coin per message — so past the cap, every single message you
// sent popped another "Daily limit reached" toast. The event still has to fire
// (the server has no idea what the client has already shown), so the once-only
// rule lives here, at the single funnel every wallet toast passes through.
//
// Keyed on the UTC calendar date — the same boundary the server's earnedToday()
// now uses, so the notice arms itself again at exactly the moment the allowance
// actually comes back.
//
// This previously re-armed only when an earn landed strictly below the cap,
// which failed silently at the boundary: the first earn after a reset can land
// exactly *on* the cap (174 + 1 = 175), so the flag stayed set and every
// capped message afterwards explained nothing at all.
const CAPPED_SEEN_KEY = "cherri:earn-capped-seen";

const utcToday = () => new Date().toISOString().slice(0, 10);

const cappedSeen = () => {
  try {
    return localStorage.getItem(CAPPED_SEEN_KEY) === utcToday();
  } catch {
    // Private mode / blocked storage: fall back to showing it, which is the
    // old behaviour rather than silently swallowing the only explanation the
    // user gets for earning nothing.
    return false;
  }
};

const markCappedSeen = () => {
  try {
    localStorage.setItem(CAPPED_SEEN_KEY, utcToday());
  } catch {
    /* ignore */
  }
};

// Turns a raw event into something worth showing, or null to stay quiet.
// Purchases already give feedback in the shop UI, so plain spends are skipped
// unless they're a refund landing back in the wallet.
export function toToast(ev: WalletEvent): WalletToast | null {
  if (ev.type === "earn_capped") {
    if (cappedSeen()) return null;
    markCappedSeen();
    return {
      id: nextId++,
      title: "Daily limit reached",
      detail: `You've earned your ${ev.cap} credits for today. Come back tomorrow.`,
      tone: "capped",
    };
  }

  if (ev.type === "gift_received") {
    const detail =
      ev.kind === "coins"
        ? `+${(ev.amount ?? 0).toLocaleString()} credits`
        : ev.itemName ?? "New item";
    return {
      id: nextId++,
      title: `Gift from @${ev.from}`,
      detail,
      tone: "earn",
    };
  }

  if (ev.type === "achievement_unlocked") {
    return {
      id: nextId++,
      title: `Achievement: ${ev.title}`,
      detail:
        ev.reward > 0
          ? `+${ev.reward} credits`
          : ev.nominalReward === 0
            ? undefined
            : "No credits — you've hit today's earn limit.",
      tone: ev.reward > 0 || ev.nominalReward === 0 ? "earn" : "capped",
    };
  }

  // Achievement credits arrive as their own event above; don't double-toast.
  if (ev.reason.startsWith("achievement:")) return null;
  // Gifts arrive as their own gift_received event above; don't double-toast.
  if (ev.reason.startsWith("gift_coins_from:")) return null;
  // A casino bet or payout is already shown on the game card it came from;
  // a "+N credits" pop on every win would just repeat it.
  if (ev.reason.startsWith("casino:")) return null;

  // Staff adjustments are the one case worth announcing in both directions —
  // nothing else in the UI explains a balance that moved on its own. The note
  // an owner typed rides along after the colon.
  if (ev.reason.startsWith("admin_")) {
    const note = ev.reason.split(":").slice(1).join(":").trim();
    const gained = ev.delta > 0;
    return {
      id: nextId++,
      title: `${gained ? "+" : "−"}${Math.abs(ev.delta)} credit${
        Math.abs(ev.delta) === 1 ? "" : "s"
      }`,
      detail: note || (gained ? "Granted by staff" : "Removed by staff"),
      tone: gained ? "earn" : "spend",
    };
  }

  if (ev.delta <= 0) return null;

  const detail =
    ev.capped && ev.cap
      ? `Daily limit reached (${ev.cap}/${ev.cap})`
      : ev.earnedToday != null && ev.cap != null
        ? `${ev.earnedToday}/${ev.cap} earned today`
        : undefined;

  return {
    id: nextId++,
    title: `+${ev.delta} credit${ev.delta === 1 ? "" : "s"}`,
    detail,
    tone: "earn",
  };
}

// Coalesces the 1-coin-per-message drip into a single running toast instead of
// firing one per message. Anything else gets its own.
const MERGE_WINDOW_MS = 4000;

export function useWalletToasts(): WalletToast[] {
  const [toasts, setToasts] = useState<WalletToast[]>([]);

  useEffect(() => {
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    let mergeAnchor: { id: number; total: number; at: number } | null = null;

    const drop = (id: number) => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
      timers.delete(id);
      // Once the anchor is off-screen there's nothing left to merge into.
      if (mergeAnchor?.id === id) mergeAnchor = null;
    };

    const arm = (id: number, ms: number) => {
      const existing = timers.get(id);
      if (existing) clearTimeout(existing);
      timers.set(
        id,
        setTimeout(() => drop(id), ms),
      );
    };

    const off = onWalletEvent((ev) => {
      const toast = toToast(ev);
      if (!toast) return;

      const now = Date.now();
      const isDrip =
        ev.type === "wallet_delta" && ev.reason === "message" && !ev.capped;

      if (isDrip && mergeAnchor && now - mergeAnchor.at < MERGE_WINDOW_MS) {
        const total = mergeAnchor.total + ev.delta;
        const anchorId = mergeAnchor.id;
        mergeAnchor = { id: anchorId, total, at: now };
        setToasts((prev) =>
          prev.map((t) =>
            t.id === anchorId
              ? { ...t, title: `+${total} credits`, detail: toast.detail }
              : t,
          ),
        );
        arm(anchorId, MERGE_WINDOW_MS);
        return;
      }

      if (isDrip) mergeAnchor = { id: toast.id, total: ev.delta, at: now };
      else mergeAnchor = null;

      setToasts((prev) => [...prev.slice(-3), toast]);
      arm(toast.id, MERGE_WINDOW_MS);
    });

    return () => {
      off();
      for (const t of timers.values()) clearTimeout(t);
    };
  }, []);

  return toasts;
}
