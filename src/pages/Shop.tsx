import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Coins,
  Sparkles,
  Palette,
  Tag,
  Star,
  Crown,
  Check,
  Lock,
  Gift,
  Settings2,
  CalendarClock,
} from "lucide-react";
import { confirmDialog, promptDialog } from "../lib/dialog";
import { invalidateAllEquipped } from "../lib/equipped";
import {
  KIND_LABELS,
  KIND_ORDER,
  MAX_EQUIPPED_NAME_TAGS,
  equipItem,
  shopText,
  splitByCollection,
  type Inventory,
  type ItemKind,
  type ShopItem,
} from "../lib/shop";
import { PERMISSIONS, can } from "../lib/permissions";
import { getMe, getMyPermissions } from "../lib/me";
import { authHeaders } from "../lib/session";
import { NAME } from "../lib/brand";
import ShopPreview, { type ShopMe } from "../components/ShopPreview";
import Countdown from "../components/Countdown";
import type { ManagerTab } from "../components/ShopItemManager";

const ShopItemManager = lazy(() => import("../components/ShopItemManager"));
// Fern draws the same data as a Marketplace page. The bare global, so each
// build drops the other arrangement.
const ShopLayout = __FERN__ ? lazy(() => import("../v2/ShopLayout")) : null;

interface Wallet {
  coins: number;
}

const KIND_META: Record<
  ItemKind,
  { label: string; icon: React.ReactNode; slot: ItemKind | null }
> = {
  avatar_decoration: {
    label: KIND_LABELS.avatar_decoration,
    icon: <Sparkles size={14} />,
    slot: "avatar_decoration",
  },
  username_color: {
    label: KIND_LABELS.username_color,
    icon: <Palette size={14} />,
    slot: "username_color",
  },
  name_tag: { label: KIND_LABELS.name_tag, icon: <Tag size={14} />, slot: "name_tag" },
  profile_effect: {
    label: KIND_LABELS.profile_effect,
    icon: <Star size={14} />,
    slot: "profile_effect",
  },
  plus_pass: {
    label: KIND_LABELS.plus_pass,
    icon: <Crown size={14} />,
    slot: null,
  },
};

export default function Shop() {
  const [items, setItems] = useState<ShopItem[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [flash, setFlash] = useState("");
  const [myPerms, setMyPerms] = useState(0);
  const [showManager, setShowManager] = useState(false);
  const [managerKind, setManagerKind] = useState<ManagerTab>("name_tag");
  const [me, setMe] = useState<ShopMe>(null);
  const [ownedOnly, setOwnedOnly] = useState(false);
  // Fern only: what its Buy pill draws in place of the label. `busyId` cannot
  // say this, it is also set by a gift or an equip and knows no outcome.
  const [buying, setBuying] = useState<{
    id: string;
    state: "running" | "done" | "error";
  } | null>(null);

  // `silent` refreshes the data in place without tearing the grid down for a
  // spinner. Buying/equipping re-loads, and swapping the whole list for a
  // one-line placeholder collapses the page height — the browser then clamps
  // scrollTop to 0 and you lose your place. Only the initial mount shows the
  // loading state.
  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError("");
    try {
      const [shopRes, walletRes, invRes] = await Promise.all([
        // Send auth so the server tags each item with the caller's
        // effective (post-discount) price.
        fetch("/api/shop", { headers: authHeaders(true) }),
        fetch("/api/me/wallet", { headers: authHeaders(true) }),
        fetch("/api/me/inventory", { headers: authHeaders(true) }),
      ]);
      if (!shopRes.ok) throw new Error("Failed to load shop");
      const list = (await shopRes.json()) as ShopItem[];
      // Fern only: Cherri's list goes in exactly as it arrived.
      setItems(
        __FERN__
          ? list.map((item) => ({ ...item, name: shopText(item.name), sub: item.sub && shopText(item.sub) }))
          : list,
      );
      if (walletRes.ok) setWallet(await walletRes.json());
      if (invRes.ok) setInventory(await invRes.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    getMyPermissions()
      .then((d) => setMyPerms(Number(d?.permissions ?? 0)))
      .catch(() => {});
    getMe()
      .then((u) => {
        if (u?.username) setMe({ username: u.username, display: u.display ?? "", pfp: u.pfp ?? "" });
      })
      .catch(() => {});
  }, []);

  // `confirmed`: Fern's Buy is held down, which is the asking. A click, as
  // on Cherri, is asked in a dialog.
  const buy = async (item: ShopItem, confirmed = false) => {
    if (busyId) return;
    const price = item.effectivePriceCoins ?? item.priceCoins;
    if (!wallet || wallet.coins < price) {
      setError("Not enough coins.");
      return;
    }
    const ok =
      confirmed ||
      (await confirmDialog({
        title: `Buy ${item.name}?`,
        message: `Spend ${price.toLocaleString()} coins.`,
        confirmText: "Buy",
        cancelText: "Cancel",
      }));
    if (!ok) return;
    setBusyId(item.id);
    if (__FERN__) setBuying({ id: item.id, state: "running" });
    try {
      const res = await fetch("/api/shop/buy", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ itemId: item.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Purchase failed");
      // A bought item used to sit in the catalogue unworn until you found it
      // again. Every slot swaps except name tags, which stack to a cap the
      // server refuses to go past, so a full set is left as it is.
      const slot = KIND_META[item.kind].slot;
      const tagsFull =
        slot === "name_tag" &&
        (inventory?.equipped.name_tag ?? []).length >=
          (inventory?.maxNameTags ?? MAX_EQUIPPED_NAME_TAGS);
      const worn = slot != null && !tagsFull && (await equip(item));
      // equip() reloads when it succeeds; otherwise the purchase still has to
      // show up as owned.
      if (!worn) await load({ silent: true });
      setFlash(
        item.kind === "plus_pass"
          ? `${NAME}+ extended.`
          : worn
            ? `Bought ${item.name} and put it on.`
            : tagsFull
              ? `Bought ${item.name}. Unequip a name tag to wear it.`
              : `Bought ${item.name}.`,
      );
      if (__FERN__) setBuying({ id: item.id, state: "done" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Purchase failed");
      if (__FERN__) setBuying({ id: item.id, state: "error" });
    } finally {
      setBusyId(null);
      setTimeout(() => setFlash(""), 2500);
      // Long enough to read the result. A purchase that began in the
      // meantime keeps its own ring.
      if (__FERN__) setTimeout(() => setBuying((b) => (b?.state === "running" ? b : null)), 1200);
    }
  };

  const gift = async (item: ShopItem) => {
    if (busyId) return;
    const surcharge = item.kind === "plus_pass" ? 20 : 10;
    const price = item.giftPriceCoins ?? Math.round(item.priceCoins * (item.kind === "plus_pass" ? 1.2 : 1.1));
    if (!wallet || wallet.coins < price) {
      setError("Not enough coins to gift.");
      return;
    }
    const toUsername = await promptDialog({
      title: `Gift ${item.name}`,
      message: `Costs ${price.toLocaleString()} coins (+${surcharge}% gifting fee). Recipient's username:`,
      placeholder: "username",
      confirmText: "Gift",
    });
    if (!toUsername) return;
    const trimmed = toUsername.trim().replace(/^@/, "");
    if (!trimmed) return;
    setBusyId(item.id);
    try {
      const res = await fetch("/api/shop/gift", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ itemId: item.id, toUsername: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gift failed");
      setFlash(`Gifted ${item.name} to @${trimmed}.`);
      await load({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gift failed");
    } finally {
      setBusyId(null);
      setTimeout(() => setFlash(""), 2500);
    }
  };

  const giftCoins = async () => {
    if (!wallet) return;
    const toUsername = await promptDialog({
      title: "Gift coins",
      message: "Recipient's username:",
      placeholder: "username",
      confirmText: "Next",
    });
    if (!toUsername) return;
    const trimmed = toUsername.trim().replace(/^@/, "");
    if (!trimmed) return;
    const amountStr = await promptDialog({
      title: `Gift coins to @${trimmed}`,
      message: `You have ${wallet.coins.toLocaleString()} coins. Amount to gift:`,
      placeholder: "100",
      confirmText: "Gift",
    });
    if (!amountStr) return;
    const amount = Math.floor(Number(amountStr));
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Enter a positive whole number.");
      return;
    }
    if (amount > wallet.coins) {
      setError("Not enough coins.");
      return;
    }
    try {
      const res = await fetch("/api/wallet/gift", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ toUsername: trimmed, amount }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gift failed");
      setFlash(`Sent ${amount.toLocaleString()} coins to @${trimmed}.`);
      await load({ silent: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gift failed");
    } finally {
      setTimeout(() => setFlash(""), 2500);
    }
  };

  const equip = async (item: ShopItem, unequip = false): Promise<boolean> => {
    if (!KIND_META[item.kind].slot) return false;
    setBusyId(item.id);
    const failed = await equipItem(item, unequip);
    if (failed) setError(failed);
    else {
      invalidateAllEquipped();
      await load({ silent: true });
    }
    setBusyId(null);
    return !failed;
  };

  const owned = new Set(inventory?.owned ?? []);
  const equipped = inventory?.equipped ?? {};

  // Items in a live collection are shown in its own section, not again under
  // their kind.
  const { collections, grouped } = useMemo(() => {
    const split = splitByCollection(items);
    const g: Partial<Record<ItemKind, ShopItem[]>> = {};
    for (const it of split.rest) {
      (g[it.kind] ||= []).push(it);
    }
    return { collections: split.collections, grouped: g };
  }, [items]);
  const canManage = can(myPerms, PERMISSIONS.MANAGE_SHOP);
  const openManager = (kind: ManagerTab) => {
    setManagerKind(kind);
    setShowManager(true);
  };

  // Shared by both arrangements, so it is built once out here.
  const manager = showManager && (
    <Suspense fallback={null}>
      <ShopItemManager
        initialKind={managerKind}
        onClose={() => {
          setShowManager(false);
          invalidateAllEquipped();
          void load({ silent: true });
        }}
      />
    </Suspense>
  );

  // One conditional on the bare global, as at the seam in App.tsx: each build
  // folds it and is left with its own arrangement only.
  return __FERN__ ? (
    // Its own boundary: without one the page would suspend as a whole and only
    // start loading the shop once the layout's chunk was in. The tag manager
    // is beside the layout, not in it: the layout animates in with a
    // transform, which would re-anchor a fixed modal to itself.
    <Suspense fallback={null}>
      {ShopLayout && (
        <ShopLayout
          items={items}
          coins={wallet ? wallet.coins : null}
          owned={owned}
          equipped={equipped}
          loading={loading}
          error={error}
          flash={flash}
          busyId={busyId}
          buying={buying}
          me={me}
          ownedOnly={ownedOnly}
          onOwnedOnly={() => setOwnedOnly((v) => !v)}
          onBuy={(item) => void buy(item, true)}
          onGift={gift}
          onEquip={equip}
          onGiftCoins={giftCoins}
          onManage={canManage ? () => openManager("name_tag") : null}
        />
      )}
      {manager}
    </Suspense>
  ) : (
    <div className="h-full overflow-y-auto bg-(--bg) text-(--text)">
      <div className="mx-auto max-w-5xl px-6 pt-8 pb-16">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-(--bright-text)">Shop</h1>
            <p className="mt-1 text-sm text-(--text-muted)">
              Earn coins by chatting, hitting achievements, and hanging around.
              Spend them on the fun stuff.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-pressed={ownedOnly}
              onClick={() => setOwnedOnly((v) => !v)}
              className={`h-8 px-3 rounded-md border text-xs font-medium transition-colors ${
                ownedOnly
                  ? "border-transparent bg-(--accent) text-black"
                  : "border-(--border-4) bg-(--bg-2) text-(--bright-text) hover:bg-(--bg-3)"
              }`}
            >
              Owned
            </button>
            <div className="flex items-center gap-2 rounded-xl border border-(--border-4) bg-(--bg-1) px-4 py-2">
              <Coins size={16} className="text-(--accent)" />
              <span className="text-sm font-semibold text-(--bright-text)">
                {(wallet?.coins ?? 0).toLocaleString()}
              </span>
              <span className="text-xs text-(--text-muted)">coins</span>
            </div>
            <button
              type="button"
              onClick={giftCoins}
              disabled={!wallet || wallet.coins <= 0}
              className="flex h-10 items-center gap-1.5 rounded-xl border border-(--border-4) bg-(--bg-1) px-3 text-xs font-semibold text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50"
            >
              <Gift size={14} className="text-(--accent)" /> Gift coins
            </button>
          </div>
        </header>

        {flash && (
          <div className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {flash}
          </div>
        )}
        {error && (
          <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
        {loading && (
          <p className="py-16 text-center text-sm text-(--text-muted)">
            Loading shop…
          </p>
        )}

        {!loading &&
          [
            ...collections.map(({ collection, items: list }) => ({ key: collection.id, kind: null, collection, list })),
            ...KIND_ORDER.map((kind) => ({ key: kind, kind, collection: null, list: grouped[kind] ?? [] })),
          ].map(({ key, kind: sectionKind, collection, list: all }) => {
            // Off-sale items come back only for their owners, to be worn.
            const list = all.filter((it) => (ownedOnly ? owned.has(it.id) : it.onSale !== false));
            if (list.length === 0) return null;
            return (
              <section key={key} className="mb-8">
                {collection ? (
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-(--bright-text)">
                    <span className="text-(--text-muted)"><CalendarClock size={14} /></span>
                    {collection.name}
                    <Countdown
                      endsAt={collection.endsAt}
                      className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)"
                    />
                  </h2>
                ) : sectionKind && (
                <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-(--bright-text)">
                  <span className="text-(--text-muted)">{KIND_META[sectionKind].icon}</span>
                  {KIND_META[sectionKind].label}
                  {sectionKind === "name_tag" && (
                    <span className="text-[11px] font-normal text-(--text-muted)">
                      wear up to two
                    </span>
                  )}
                  {sectionKind !== "plus_pass" && sectionKind !== "username_color" && canManage && (
                    <button
                      type="button"
                      onClick={() => openManager(sectionKind)}
                      className="ml-auto h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors flex items-center gap-1.5"
                    >
                      <Settings2 size={14} /> Manage
                    </button>
                  )}
                </h2>
                )}
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                  {list.map((item) => {
                    const kind = item.kind;
                    const meta = KIND_META[kind];
                    const isOwned = owned.has(item.id);
                    const isEquipped =
                      meta.slot != null &&
                      (equipped[meta.slot] ?? []).includes(item.id);
                    const price =
                      item.effectivePriceCoins ?? item.priceCoins;
                    const discounted = price < item.priceCoins;
                    const canAfford =
                      wallet != null && wallet.coins >= price;
                    return (
                      <div
                        key={item.id}
                        className="flex flex-col rounded-xl border border-(--border-4) bg-(--bg-1) p-3"
                      >
                        <div className="mb-3 flex h-24 items-center justify-center rounded-lg bg-(--bg-2)">
                          <ShopPreview item={item} me={me} />
                        </div>
                        <div className="mb-1 flex items-start justify-between gap-2">
                          <p className="text-sm font-medium text-(--bright-text)">
                            {item.name}
                          </p>
                          {isEquipped && (
                            <span className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">
                              EQUIPPED
                            </span>
                          )}
                        </div>
                        {item.sub && (
                          <p className="mb-3 text-xs text-(--text-muted)">
                            {item.sub}
                          </p>
                        )}
                        <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1 text-xs font-semibold text-(--text)">
                            <Coins size={12} className="text-(--accent)" />
                            {price.toLocaleString()}
                            {discounted && (
                              <span className="ml-1 text-[10px] font-normal text-(--text-muted) line-through">
                                {item.priceCoins.toLocaleString()}
                              </span>
                            )}
                          </span>
                          <div className="ml-auto flex items-center gap-1">
                          {item.onSale !== false && (
                          <button
                            type="button"
                            aria-label={`Gift ${item.name} (${(item.giftPriceCoins ?? 0).toLocaleString()} coins)`}
                            title={`Gift (${(item.giftPriceCoins ?? 0).toLocaleString()} coins)`}
                            disabled={busyId === item.id}
                            onClick={() => gift(item)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-(--border-4) text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50"
                          >
                            <Gift size={13} />
                          </button>
                          )}
                          {kind === "plus_pass" ? (
                            <button
                              type="button"
                              disabled={busyId === item.id || !canAfford}
                              onClick={() => buy(item)}
                              className="h-8 rounded-lg bg-(--accent) px-3 text-xs font-semibold text-black hover:brightness-110 disabled:opacity-50"
                            >
                              {canAfford ? "Buy" : "Not enough"}
                            </button>
                          ) : isOwned ? (
                            isEquipped ? (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => equip(item, true)}
                                className="h-8 rounded-lg border border-(--border-4) px-3 text-xs font-medium text-(--text-muted) hover:text-(--bright-text) hover:bg-(--bg-2) disabled:opacity-50"
                              >
                                Unequip
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => equip(item, false)}
                                className="flex h-8 items-center gap-1 rounded-lg bg-(--bg-3) px-3 text-xs font-semibold text-(--bright-text) hover:brightness-125 disabled:opacity-50"
                              >
                                <Check size={12} /> Equip
                              </button>
                            )
                          ) : canAfford ? (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => buy(item)}
                              className="h-8 rounded-lg bg-(--accent) px-3 text-xs font-semibold text-black hover:brightness-110 disabled:opacity-50"
                            >
                              Buy
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled
                              className="flex h-8 items-center gap-1 rounded-lg border border-(--border-4) px-3 text-xs font-medium text-(--text-muted) opacity-60"
                            >
                              <Lock size={11} /> Locked
                            </button>
                          )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        {!loading &&
          ownedOnly &&
          !items.some((it) => owned.has(it.id)) && (
            <p className="py-16 text-center text-sm text-(--text-muted)">
              You don't own anything yet.
            </p>
          )}
        {!loading && !grouped.name_tag && canManage && (
          <button
            type="button"
            onClick={() => openManager("name_tag")}
            className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors flex items-center gap-1.5"
          >
            <Settings2 size={14} /> Manage shop
          </button>
        )}
      </div>
      {manager}
    </div>
  );
}
