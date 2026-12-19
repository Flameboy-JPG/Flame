import { Fragment, useMemo, useState } from "react";
import { Check, Coins, Gift, Lock, Search, Settings2 } from "lucide-react";
import { motion, useReducedMotion, type Variants } from "motion/react";
import Countdown from "../components/Countdown";
import ShopPreview, { type ShopMe } from "../components/ShopPreview";
import {
  KIND_LABELS,
  KIND_ORDER,
  splitByCollection,
  type Inventory,
  type ItemKind,
  type ShopItem,
} from "../lib/shop";
import {
  ACCENT_TAG,
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  ERROR_BANNER,
  FERN_CHIP,
  FERN_CHIP_ON,
  FERN_PAGE_TITLE,
  FERN_PAGE_WIDE,
  FERN_SEARCH,
  btnDense,
} from "../lib/ui";
import { Glide, RollingNumber, StatusRing, useSpotlight } from "./Fx";
import Hold from "./Hold";

// The Marketplace arrangement of the shop page: a search pill and category
// chips over one grid. src/pages/Shop.tsx keeps the data, the dialogs and
// every request; this file only draws what it is handed.

// Fern's name for the page. Cherri wears this layout and still calls it Shop.
const TITLE = __FERN_BRAND__ ? "Marketplace" : "Shop";
const PLACE = TITLE.toLowerCase();

const PAGE: Variants = {
  hidden: { opacity: 0, y: -10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.45,
      ease: [0.2, 0, 0, 1],
      staggerChildren: 0.065,
      delayChildren: 0.03,
    },
  },
};

const BLOCK: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

// The selected chip is filled by the Glide inside it. Painting the accent on
// the chip as well would fill the new one at once and leave nothing to slide.
const CHIP_ON = `${FERN_CHIP_ON.replace("bg-(--accent) ", "")} relative`;

// Fern lights a card under the pointer. Cherri outlines its cards instead, as
// it does everywhere: the glow was not wanted there, and a card of --bg-2 with
// neither is hard to tell from the page.
const CARD_EDGE = __FERN_BRAND__ ? "spot" : "border border-(--border-4)";

const PILL_BUY = btnDense(BTN_PRIMARY);
const PILL_WEAR = btnDense(BTN_SECONDARY);
// The result of a purchase is drawn in emerald or rose, which the accent fill
// would swallow.
const PILL_RESULT = "h-8 rounded-pill bg-(--bg-3) px-4 text-[13px] font-medium";

type Ring = "idle" | "running" | "done" | "error";

interface Props {
  items: ShopItem[];
  /** Null until the wallet has loaded, and when signed out. */
  coins: number | null;
  owned: Set<string>;
  equipped: Inventory["equipped"];
  loading: boolean;
  error: string;
  flash: string;
  busyId: string | null;
  buying: { id: string; state: Exclude<Ring, "idle"> } | null;
  me: ShopMe;
  ownedOnly: boolean;
  onOwnedOnly: () => void;
  onBuy: (item: ShopItem) => void;
  onGift: (item: ShopItem) => void;
  onEquip: (item: ShopItem, unequip: boolean) => void;
  onGiftCoins: () => void;
  /** Null for everyone who may not manage the shop. */
  onManage: (() => void) | null;
}

export default function ShopLayout({
  items,
  coins,
  owned,
  equipped,
  loading,
  error,
  flash,
  busyId,
  buying,
  me,
  ownedOnly,
  onOwnedOnly,
  onBuy,
  onGift,
  onEquip,
  onGiftCoins,
  onManage,
}: Props) {
  const [query, setQuery] = useState("");
  // A live collection's chip is `col:<id>`.
  const [kind, setKind] = useState<ItemKind | "all" | `col:${string}`>("all");
  const grid = useSpotlight<HTMLDivElement>();
  const still = useReducedMotion();

  const q = query.trim().toLowerCase();
  // Items in a live collection get their own chip, not their kind's.
  const { collections, rest } = useMemo(() => splitByCollection(items), [items]);
  // Off-sale items come back only for their owners, to be worn.
  const keep = (it: ShopItem) =>
    (ownedOnly ? owned.has(it.id) : it.onSale !== false) &&
    (!q || `${it.name} ${it.sub ?? ""}`.toLowerCase().includes(q));
  // One list per chip, already narrowed by the search and the Owned toggle, so
  // a chip's count is the number of cards it would show.
  const colLists = collections.map((c) => c.items.filter(keep));
  const lists = KIND_ORDER.map((k) => rest.filter((it) => it.kind === k && keep(it)));
  const all = [...colLists.flat(), ...lists.flat()];
  const colIndex = collections.findIndex((c) => `col:${c.collection.id}` === kind);
  const shown =
    kind === "all"
      ? all
      : colIndex >= 0
        ? colLists[colIndex]
        : (lists[KIND_ORDER.indexOf(kind as ItemKind)] ?? []);
  const live = colIndex >= 0 ? collections[colIndex].collection : null;
  const chips: [ItemKind | "all" | `col:${string}`, string, number][] = [
    ["all", "All", all.length],
    ...collections.map((c, i): [`col:${string}`, string, number] => [
      `col:${c.collection.id}`,
      c.collection.name,
      colLists[i].length,
    ]),
    ...KIND_ORDER.map((k, i): [ItemKind, string, number] => [k, KIND_LABELS[k], lists[i].length]),
  ];

  const clear = q ? () => setQuery("") : ownedOnly ? onOwnedOnly : null;

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-(--bg) text-(--text)">
      <motion.div
        variants={PAGE}
        initial={still ? false : "hidden"}
        animate="shown"
        className={FERN_PAGE_WIDE}
      >
        {/* The title takes the room that is left and gives it up down to
            basis-64, so on a phone the pills drop under it instead of
            squeezing it. */}
        <motion.header variants={BLOCK} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className={FERN_PAGE_TITLE}>{TITLE}</h1>
            <p className="mt-1 text-[13px] text-(--text-muted)">
              Earn coins by chatting, hitting achievements, and hanging around.
              Spend them on the fun stuff.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-9 items-center gap-2 rounded-pill border border-(--border-4) bg-(--bg-2) px-4">
              <Coins size={14} className="text-(--accent)" />
              <span className="text-[13px] font-semibold text-(--bright-text)">
                <RollingNumber value={coins ?? 0} />
              </span>
              <span className="text-xs text-(--text-muted)">coins</span>
            </div>
            <button
              type="button"
              onClick={onGiftCoins}
              disabled={coins == null || coins <= 0}
              className={`${BTN_SECONDARY} flex items-center gap-1.5`}
            >
              <Gift size={14} className="text-(--accent)" /> Gift coins
            </button>
            <button
              type="button"
              aria-pressed={ownedOnly}
              onClick={onOwnedOnly}
              // The border keeps the pill the width it has when it is off.
              className={ownedOnly ? `${BTN_PRIMARY} border border-transparent` : BTN_SECONDARY}
            >
              Owned
            </button>
          </div>
        </motion.header>

        <motion.label variants={BLOCK} className={FERN_SEARCH}>
          <Search size={16} className="shrink-0" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search the ${PLACE}`}
            aria-label={`Search the ${PLACE}`}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
          />
        </motion.label>

        {/* Runs out to the edge of the page, so on a phone the chips scroll
            off the screen and not into the page's padding. */}
        <motion.div
          variants={BLOCK}
          className="-mx-6 flex items-center gap-2 overflow-x-auto px-6 scrollbar-none"
        >
          {chips.map(([k, label, count]) => {
            const on = kind === k;
            return (
              <Fragment key={k}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => setKind(k)}
                  className={on ? CHIP_ON : FERN_CHIP}
                >
                  {on && <Glide id="shop-kind" />}
                  <span className="relative z-10">{label}</span>
                  <span
                    className={`relative z-10 text-[11px] ${on ? "text-black/60" : "text-(--text-muted)"}`}
                  >
                    {count}
                  </span>
                </button>
                {k === "name_tag" && (
                  <span className="shrink-0 text-[11px] text-(--text-muted)">wear up to two</span>
                )}
              </Fragment>
            );
          })}
          {onManage && (
            <button
              type="button"
              onClick={onManage}
              className={`${PILL_WEAR} ml-auto flex shrink-0 items-center gap-1.5`}
            >
              <Settings2 size={14} /> Manage
            </button>
          )}
        </motion.div>
        {live && (
          <p className="px-1 text-xs text-(--text-muted)">
            {live.name} · <Countdown endsAt={live.endsAt} />
          </p>
        )}

        {flash && (
          <div
            role="status"
            className="rounded-3xl bg-emerald-500/10 px-4 py-2.5 text-[13px] text-emerald-300"
          >
            {flash}
          </div>
        )}
        {error && (
          <div role="alert" className={ERROR_BANNER}>
            {error}
          </div>
        )}

        {/* Always mounted, with the loading and empty lines inside it: the
            spotlight finds its element once, on the first render. */}
        <motion.div
          variants={BLOCK}
          ref={grid}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          {loading ? (
            <p className="col-span-full py-16 text-center text-[13px]">
              <span className="shimmer">{`Loading the ${PLACE}…`}</span>
            </p>
          ) : shown.length === 0 ? (
            <div className="col-span-full flex flex-wrap items-center justify-center gap-3 py-16 text-[13px] text-(--text-muted)">
              {q
                ? `Nothing matches “${query.trim()}”.`
                : ownedOnly
                  ? `You don't own anything${kind === "all" ? "" : " here"} yet.`
                  : "Nothing here yet."}
              {clear && (
                <button type="button" onClick={clear} className={PILL_WEAR}>
                  Clear
                </button>
              )}
            </div>
          ) : (
            shown.map((item) => (
              <Card
                key={item.id}
                item={item}
                me={me}
                coins={coins}
                isOwned={owned.has(item.id)}
                isEquipped={(equipped[item.kind] ?? []).includes(item.id)}
                busy={busyId === item.id}
                ring={buying?.id === item.id ? buying.state : "idle"}
                onBuy={onBuy}
                onGift={onGift}
                onEquip={onEquip}
              />
            ))
          )}
        </motion.div>
      </motion.div>
    </div>
  );
}

function Card({
  item,
  me,
  coins,
  isOwned,
  isEquipped,
  busy,
  ring,
  onBuy,
  onGift,
  onEquip,
}: {
  item: ShopItem;
  me: ShopMe;
  coins: number | null;
  isOwned: boolean;
  isEquipped: boolean;
  busy: boolean;
  ring: Ring;
  onBuy: (item: ShopItem) => void;
  onGift: (item: ShopItem) => void;
  onEquip: (item: ShopItem, unequip: boolean) => void;
}) {
  const price = item.effectivePriceCoins ?? item.priceCoins;
  const canAfford = coins != null && coins >= price;
  // A pass has no slot to wear it in and is bought again each time.
  const pass = item.kind === "plus_pass";
  const giftPrice = (item.giftPriceCoins ?? 0).toLocaleString();

  return (
    // content-visibility: a card off screen is not painted, so a frame of the
    // sidebar moving repaints the cards in view and not the whole shop.
    <div className={`${CARD_EDGE} flex flex-col rounded-3xl bg-(--bg-2) p-4 [contain-intrinsic-size:auto_192px] [content-visibility:auto]`}>
      <div className="mb-3 flex h-24 items-center justify-center rounded-2xl bg-(--bg-3)">
        <ShopPreview item={item} me={me} />
      </div>
      <div className="mb-1 flex items-start justify-between gap-2">
        <p className="min-w-0 text-[13px] font-semibold text-(--bright-text)">{item.name}</p>
        {isEquipped && <span className={`${ACCENT_TAG} shrink-0`}>Equipped</span>}
      </div>
      {item.sub && <p className="mb-3 text-xs text-(--text-muted)">{item.sub}</p>}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-xs font-semibold text-(--text)">
          <Coins size={14} className="text-(--accent)" />
          {price.toLocaleString()}
          {price < item.priceCoins && (
            <span className="ml-1 text-[11px] font-normal text-(--text-muted) line-through">
              {item.priceCoins.toLocaleString()}
            </span>
          )}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          {item.onSale !== false && (
            <button
              type="button"
              aria-label={`Gift ${item.name} (${giftPrice} coins)`}
              title={`Gift (${giftPrice} coins)`}
              disabled={busy}
              onClick={() => onGift(item)}
              className={`${BTN_ICON} disabled:opacity-50 disabled:pointer-events-none`}
            >
              <Gift size={16} />
            </button>
          )}
          {/* Every state is a button in this one place, so the element (and
              the focus on it) lasts from Buy through the ring to Unequip. */}
          {ring !== "idle" ? (
            // Not `disabled`: that would dim the ring. It takes no click, and
            // the label still sets the width so the pill does not jump.
            <button
              type="button"
              aria-busy={ring === "running"}
              className={`${ring === "running" ? PILL_BUY : PILL_RESULT} pointer-events-none relative`}
            >
              <span className="invisible">Buy</span>
              <span className="absolute inset-0 flex items-center justify-center">
                <StatusRing state={ring} size={14} />
              </span>
            </button>
          ) : pass || !isOwned ? (
            canAfford ? (
              // Held, not clicked: the card already says what it costs, so a
              // dialog saying it again was one more thing to dismiss.
              <Hold
                onHold={() => onBuy(item)}
                disabled={busy}
                holdMs={900}
                className="h-8 rounded-pill px-4 text-[13px] font-medium"
              >
                Hold to buy
              </Hold>
            ) : pass ? (
              <button type="button" disabled className={PILL_BUY}>
                Not enough
              </button>
            ) : (
              <button
                type="button"
                disabled
                className="flex h-8 items-center gap-1.5 rounded-pill bg-(--bg-3) px-4 text-[13px] font-medium text-(--text-muted)"
              >
                <Lock size={14} /> Locked
              </button>
            )
          ) : isEquipped ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onEquip(item, true)}
              className={PILL_WEAR}
            >
              Unequip
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => onEquip(item, false)}
              className={`${PILL_WEAR} flex items-center gap-1.5`}
            >
              <Check size={14} /> Equip
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
