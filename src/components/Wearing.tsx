import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, ShoppingBag } from "lucide-react";
import ShopPreview, { type ShopMe } from "./ShopPreview";
import { invalidateEquipped, subscribeEquipped } from "../lib/equipped";
import {
  KIND_LABELS,
  MAX_EQUIPPED_NAME_TAGS,
  SHOP_NAME,
  equipItem,
  shopText,
  wearable,
  type Inventory,
  type ShopItem,
} from "../lib/shop";
import { getSessionToken } from "../lib/session";
import { ACCENT_TAG, ERROR_BANNER, MENU_ROW } from "../lib/ui";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    headers: { Authorization: `Bearer ${getSessionToken()}` },
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return (await res.json()) as T;
}

// What you own and can put on, on the Profile page. Changing a decoration used
// to mean leaving for the Shop and finding the item again among everything
// that is for sale. Buying still happens there.
export default function Wearing({
  me,
  onOpenShop,
}: {
  me: NonNullable<ShopMe>;
  onOpenShop: () => void;
}) {
  // Null until loaded, so an account that owns nothing is told so only once
  // that is known.
  const [items, setItems] = useState<ShopItem[] | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadInventory = useCallback(
    () =>
      getJson<Inventory>("/api/me/inventory")
        .then(setInventory)
        .catch(() => setError("Couldn't load what you own. Reload to try again.")),
    [],
  );

  useEffect(() => {
    getJson<ShopItem[]>("/api/shop")
      // Fern only: names that carry Cherri's are read as Fern's (shopText).
      .then((list) => setItems(__FERN__ ? list.map((item) => ({ ...item, name: shopText(item.name) })) : list))
      .catch(() => setError("Couldn't load what you own. Reload to try again."));
    void loadInventory();
  }, [loadInventory]);

  // The Shop can be open in another tab of the shell. It refreshes the
  // equipped store when something is put on there, and the card beside this
  // list follows that store, so the list has to as well.
  useEffect(
    () => subscribeEquipped(me.username, () => void loadInventory()),
    [me.username, loadInventory],
  );

  const toggle = async (item: ShopItem, equipped: boolean) => {
    setBusyId(item.id);
    setError("");
    const failed = await equipItem(item, equipped);
    if (failed) setError(failed);
    else {
      invalidateEquipped(me.username);
      // ponytail: the store refresh above lands a moment later and reloads the
      // inventory a second time through the subscription. One small GET; hold
      // the button until this one is back so it never shows the old state.
      await loadInventory();
    }
    setBusyId(null);
  };

  const groups = items && inventory ? wearable(items, inventory) : null;

  return (
    <div className="@container">
      <div className="space-y-4 p-4">
        <p className="text-xs text-(--text-muted)">
          Putting something on or taking it off applies right away.
        </p>
        {error && (
          <div
            role="alert"
            className={ERROR_BANNER}
          >
            {error}
          </div>
        )}
        {!groups ? (
          !error && <p className="text-xs text-(--text-muted)">Loading…</p>
        ) : groups.length === 0 ? (
          <p className="text-xs text-(--text-muted)">
            {`Nothing to wear yet. Avatar decorations, profile effects and name tags come from the ${SHOP_NAME}.`}
          </p>
        ) : (
          groups.map(({ kind, items: owned }) => (
            <div key={kind}>
              <p className="mb-2 text-[10px] uppercase tracking-wide text-(--text-muted)">
                {KIND_LABELS[kind]}
                {kind === "name_tag" && ` · wear up to ${inventory?.maxNameTags ?? MAX_EQUIPPED_NAME_TAGS}`}
              </p>
              <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2 @2xl:grid-cols-3">
                {owned.map(({ item, equipped }) => (
                  <div
                    key={item.id}
                    className={`flex flex-col rounded-xl border bg-(--bg-2) p-3 ${
                      equipped ? "border-(--border-2)" : "border-(--border-4)"
                    }`}
                  >
                    <div className="relative mb-3 flex h-24 items-center justify-center overflow-hidden rounded-lg bg-(--bg-3)">
                      <ShopPreview item={item} me={me} />
                      {equipped && (
                        // The tag's own fill is 15% accent, which is unreadable
                        // straight on top of a preview image, hence the backing.
                        <span className="absolute right-1.5 top-1.5 flex rounded bg-(--bg-2)">
                          <span className={ACCENT_TAG}>
                            Wearing
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 truncate text-xs font-medium text-(--bright-text)">
                        {item.name}
                      </p>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void toggle(item, equipped)}
                        className={
                          equipped
                            ? "h-8 shrink-0 px-3 rounded-xl bg-(--bg-3) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                            : "h-8 shrink-0 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none"
                        }
                      >
                        {equipped ? "Unequip" : "Equip"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
      <div className="border-t border-(--border-4) p-2">
        <button
          type="button"
          onClick={onOpenShop}
          className={MENU_ROW}
        >
          <ShoppingBag size={14} />
          <span className="flex-1 text-left">{`Get more in the ${SHOP_NAME}`}</span>
          <ArrowUpRight size={14} />
        </button>
      </div>
    </div>
  );
}
