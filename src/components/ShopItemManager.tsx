import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { confirmDialog } from "../lib/dialog";
import { getMe } from "../lib/me";
import { authHeaders } from "../lib/session";
import type { ShopItem } from "../lib/shop";
import {
  ACCENT_TAG,
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  ERROR_BANNER,
  FIELD_LABEL,
  INPUT,
  MODAL_BACKDROP,
  MODAL_PANEL,
  btnDense,
} from "../lib/ui";
import Countdown from "./Countdown";
import ElasticSlider from "./ElasticSlider";
import { NameTagPill } from "./NameTag";
import ShopPreview, { type ShopMe } from "./ShopPreview";

export type ManagerTab = "name_tag" | "avatar_decoration" | "profile_effect" | "collections";
type ItemKind = Exclude<ManagerTab, "collections">;

type Image = { url: string; stillUrl: string } | { asset: string };

interface Managed {
  id: string;
  kind: ItemKind;
  name: string;
  sub: string | null;
  priceCoins: number;
  active: boolean;
  createdBy: string | null;
  collectionId: string | null;
  owners: number;
  payload: { text?: string; color?: string; asset?: string; url?: string; stillUrl?: string };
}

interface Collection {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  sortOrder: number;
  state: "upcoming" | "live" | "ended";
  items: number;
}

interface ItemDraft {
  id: string | null;
  name: string;
  sub: string;
  priceCoins: string;
  collectionId: string;
  text: string;
  color: string;
  image: Image | null;
}

interface CollectionDraft {
  id: string | null;
  name: string;
  startsAt: string;
  endsAt: string;
}

const DEFAULT_COLOR = "#ff8fab";

const TABS = [
  { id: "name_tag", label: "Tags" },
  { id: "avatar_decoration", label: "Decorations" },
  { id: "profile_effect", label: "Effects" },
  { id: "collections", label: "Collections" },
] as const;

const NOUN: Record<ItemKind, string> = {
  name_tag: "tag",
  avatar_decoration: "decoration",
  profile_effect: "effect",
};

const emptyItem = (): ItemDraft => ({
  id: null,
  name: "",
  sub: "",
  priceCoins: "500",
  collectionId: "",
  text: "",
  color: DEFAULT_COLOR,
  image: null,
});

// datetime-local wants local wall time with no zone; the server stores UTC.
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => ({}));
  return (data as { error?: string }).error || fallback;
}

// Manager panel for the shop's tags, decorations, effects and seasonal
// collections: each kind's catalog with edit, retire and remove, plus a form
// that doubles as create and edit. Mounted from the Shop page, so it reuses
// the page's auth headers rather than reading the token itself.
export default function ShopItemManager({
  initialKind,
  onClose,
}: {
  initialKind: ManagerTab;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<ManagerTab>(initialKind);
  const [items, setItems] = useState<Managed[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [colDraft, setColDraft] = useState<CollectionDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [me, setMe] = useState<ShopMe>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadCollections = useCallback(async () => {
    const res = await fetch("/api/shop/manage/collections", { headers: authHeaders(true) });
    if (!res.ok) throw new Error(await errorOf(res, "Failed to load collections"));
    setCollections(await res.json());
  }, []);

  const loadItems = useCallback(async (kind: ManagerTab) => {
    if (kind === "collections") return;
    const res = await fetch(`/api/shop/manage/items?kind=${kind}`, { headers: authHeaders(true) });
    if (!res.ok) throw new Error(await errorOf(res, "Failed to load items"));
    setItems(await res.json());
  }, []);

  const load = useCallback(async () => {
    try {
      await Promise.all([loadItems(tab), loadCollections()]);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [tab, loadItems, loadCollections]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    getMe()
      .then((u) => {
        if (u?.username) setMe({ username: u.username, display: u.display ?? "", pfp: u.pfp ?? "" });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (draft) setDraft(null);
      else if (colDraft) setColDraft(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, colDraft, onClose]);

  const switchTab = (next: ManagerTab) => {
    setTab(next);
    setDraft(null);
    setColDraft(null);
    setItems([]);
    setLoading(true);
  };

  const kind = tab === "collections" ? null : tab;
  const collectionName = (id: string | null) => collections.find((c) => c.id === id)?.name;

  const upload = async (file: File) => {
    if (!kind || kind === "name_tag" || !draft) return;
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      // No JSON content type: the browser sets the multipart boundary.
      const res = await fetch(`/api/shop/manage/upload?kind=${kind}`, {
        method: "POST",
        headers: authHeaders(),
        body: form,
      });
      if (!res.ok) throw new Error(await errorOf(res, "Upload failed"));
      const image = (await res.json()) as { url: string; stillUrl: string };
      setDraft((d) => (d ? { ...d, image } : d));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const saveItem = async () => {
    if (!draft || !kind || saving) return;
    setSaving(true);
    setError("");
    try {
      const body = {
        name: draft.name,
        sub: draft.sub,
        priceCoins: Number(draft.priceCoins),
        collectionId: draft.collectionId || null,
        ...(kind === "name_tag" ? { text: draft.text, color: draft.color } : { payload: draft.image }),
      };
      const res = await fetch(draft.id ? `/api/shop/manage/items/${draft.id}` : "/api/shop/manage/items", {
        method: draft.id ? "PATCH" : "POST",
        headers: authHeaders(true),
        body: JSON.stringify(draft.id ? body : { kind, ...body }),
      });
      if (!res.ok) throw new Error(await errorOf(res, "Failed to save"));
      setDraft(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (item: Managed, active: boolean) => {
    setError("");
    const res = await fetch(`/api/shop/manage/items/${item.id}`, {
      method: "PATCH",
      headers: authHeaders(true),
      body: JSON.stringify({ active }),
    });
    if (!res.ok) {
      setError(await errorOf(res, "Failed to update"));
      return;
    }
    await load();
  };

  const removeItem = async (item: Managed) => {
    const noun = NOUN[item.kind];
    const ok = await confirmDialog({
      title: `Remove ${item.name}?`,
      message:
        item.owners > 0
          ? `${item.owners} ${item.owners === 1 ? "person owns" : "people own"} this ${noun}, so it will be retired from the shop and they keep it.`
          : `Nobody owns this ${noun}, so it will be deleted outright.`,
      confirmText: item.owners > 0 ? "Retire" : "Delete",
      danger: true,
    });
    if (!ok) return;
    setError("");
    const res = await fetch(`/api/shop/manage/items/${item.id}`, {
      method: "DELETE",
      headers: authHeaders(true),
    });
    if (!res.ok) {
      setError(await errorOf(res, "Failed to remove"));
      return;
    }
    await load();
  };

  // Moves an item one place and saves the whole order. Done optimistically so
  // the list answers at once; a refusal reloads the server's order.
  const move = async (index: number, by: -1 | 1) => {
    const to = index + by;
    if (!kind || to < 0 || to >= items.length) return;
    const next = [...items];
    [next[index], next[to]] = [next[to], next[index]];
    setItems(next);
    try {
      const res = await fetch("/api/shop/manage/items/reorder", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ kind, ids: next.map((t) => t.id) }),
      });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't reorder"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reorder");
      void load();
    }
  };

  const editItem = (item: Managed) => {
    const p = item.payload;
    setDraft({
      id: item.id,
      name: item.name,
      sub: item.sub ?? "",
      priceCoins: String(item.priceCoins),
      collectionId: item.collectionId ?? "",
      text: p.text ?? "",
      color: p.color ?? DEFAULT_COLOR,
      image: p.url && p.stillUrl ? { url: p.url, stillUrl: p.stillUrl } : p.asset ? { asset: p.asset } : null,
    });
  };

  const saveCollection = async () => {
    if (!colDraft || saving) return;
    setSaving(true);
    setError("");
    try {
      const start = new Date(colDraft.startsAt);
      const end = new Date(colDraft.endsAt);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()))
        throw new Error("Pick a start and an end");
      const res = await fetch(
        colDraft.id ? `/api/shop/manage/collections/${colDraft.id}` : "/api/shop/manage/collections",
        {
          method: colDraft.id ? "PATCH" : "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ name: colDraft.name, startsAt: start.toISOString(), endsAt: end.toISOString() }),
        },
      );
      if (!res.ok) throw new Error(await errorOf(res, "Failed to save"));
      setColDraft(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const removeCollection = async (c: Collection) => {
    const ok = await confirmDialog({
      title: `Delete ${c.name}?`,
      message:
        c.items > 0
          ? `Its ${c.items} ${c.items === 1 ? "item stays" : "items stay"} in the shop, just no longer seasonal.`
          : "It has no items.",
      confirmText: "Delete",
      danger: true,
    });
    if (!ok) return;
    setError("");
    const res = await fetch(`/api/shop/manage/collections/${c.id}`, {
      method: "DELETE",
      headers: authHeaders(true),
    });
    if (!res.ok) {
      setError(await errorOf(res, "Failed to delete"));
      return;
    }
    await load();
  };

  // The previews draw with the very components the shop uses, so what a
  // manager sees here is what a buyer will see.
  const preview = (k: ItemKind, payload: Managed["payload"], name: string) =>
    k === "name_tag" ? (
      <NameTagPill text={payload.text?.trim() || "TAG"} color={payload.color} />
    ) : (
      <ShopPreview item={{ id: name, kind: k, name, sub: null, priceCoins: 0, payload } as ShopItem} me={me} />
    );

  const iconBtn = BTN_ICON;
  const moveBtn =
    "flex h-4 w-6 items-center justify-center rounded text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors disabled:opacity-50 disabled:pointer-events-none";
  const rowClass = "flex items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2";

  const itemForm = draft && kind && (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveItem();
      }}
      className="m-4 mb-0 rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
    >
      <div className="mb-3 flex items-center gap-3">
        {kind === "name_tag" || draft.image ? (
          preview(kind, kind === "name_tag" ? { text: draft.text, color: draft.color } : (draft.image ?? {}), draft.name)
        ) : (
          <span className="text-xs text-(--text-muted)">No image yet</span>
        )}
        <span className="text-xs text-(--text-muted)">
          {draft.id ? "Editing" : `New ${NOUN[kind]}`} preview
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={FIELD_LABEL}>Name</label>
          <input
            className={INPUT}
            value={draft.name}
            maxLength={32}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </div>
        <div>
          <label className={FIELD_LABEL}>Price (coins)</label>
          <input
            className={INPUT}
            type="number"
            min={0}
            step={1}
            value={draft.priceCoins}
            onChange={(e) => setDraft({ ...draft, priceCoins: e.target.value })}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={FIELD_LABEL}>Description</label>
          <input
            className={INPUT}
            value={draft.sub}
            maxLength={80}
            onChange={(e) => setDraft({ ...draft, sub: e.target.value })}
          />
        </div>
        {kind === "name_tag" ? (
          <>
            <div>
              <label className={FIELD_LABEL}>Tag text</label>
              <input
                className={`${INPUT} uppercase`}
                value={draft.text}
                maxLength={12}
                placeholder="COOL"
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              />
            </div>
            <div>
              <label className={FIELD_LABEL}>Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={draft.color}
                  aria-label="Tag color"
                  onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                  className="h-9 w-9 shrink-0 cursor-pointer rounded-lg border border-(--border-4) bg-(--bg-2) p-0.5"
                />
                <input
                  className={INPUT}
                  value={draft.color}
                  maxLength={7}
                  placeholder="#ff8fab"
                  onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                />
              </div>
            </div>
          </>
        ) : (
          <div className="sm:col-span-2">
            <label className={FIELD_LABEL}>Image</label>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/gif,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
                className={`${BTN_SECONDARY} flex items-center gap-1.5`}
              >
                <Upload size={14} /> {uploading ? "Uploading…" : draft.image ? "Replace image" : "Upload image"}
              </button>
              <span className="text-[11px] text-(--text-muted)">
                PNG, GIF or WebP up to 4 MB, 128 to 1024 px
                {kind === "avatar_decoration" ? ", square" : ""}. Animation is kept.
              </span>
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className={FIELD_LABEL}>Collection</label>
          <select
            className={INPUT}
            value={draft.collectionId}
            onChange={(e) => setDraft({ ...draft, collectionId: e.target.value })}
          >
            <option value="">None: on sale all year</option>
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.state})
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={() => setDraft(null)} className={BTN_SECONDARY}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || uploading || (kind !== "name_tag" && !draft.image)}
          className={BTN_PRIMARY}
        >
          {draft.id ? "Save changes" : "Add to shop"}
        </button>
      </div>
    </form>
  );

  const collectionForm = colDraft && (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveCollection();
      }}
      className="m-4 mb-0 rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={FIELD_LABEL}>Name</label>
          <input
            className={INPUT}
            value={colDraft.name}
            maxLength={40}
            placeholder="Halloween 2026"
            onChange={(e) => setColDraft({ ...colDraft, name: e.target.value })}
          />
        </div>
        <div>
          <label className={FIELD_LABEL}>Starts</label>
          <input
            className={INPUT}
            type="datetime-local"
            value={colDraft.startsAt}
            onChange={(e) => setColDraft({ ...colDraft, startsAt: e.target.value })}
          />
        </div>
        <div>
          <label className={FIELD_LABEL}>Ends</label>
          <input
            className={INPUT}
            type="datetime-local"
            value={colDraft.endsAt}
            onChange={(e) => setColDraft({ ...colDraft, endsAt: e.target.value })}
          />
        </div>
      </div>
      <p className="mt-2 text-[11px] text-(--text-muted)">
        Items in it are on sale only between these times, in your local time. Next year, change the dates.
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={() => setColDraft(null)} className={BTN_SECONDARY}>
          Cancel
        </button>
        <button type="submit" disabled={saving} className={BTN_PRIMARY}>
          {colDraft.id ? "Save changes" : "Add collection"}
        </button>
      </div>
    </form>
  );

  return (
    <AnimatePresence>
      <motion.div
        className={MODAL_BACKDROP}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
      >
        <motion.div
          onClick={(e) => e.stopPropagation()}
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.96 }}
          className={`${MODAL_PANEL.replace("max-w-md", "max-w-2xl")} flex max-h-[85vh] flex-col overflow-hidden`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-(--border-4) px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-(--bright-text)">Manage shop</h2>
              <p className="text-[11px] text-(--text-muted)">
                Retired items stay with whoever bought them.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (kind) {
                    setColDraft(null);
                    setDraft(emptyItem());
                  } else {
                    setDraft(null);
                    setColDraft({ id: null, name: "", startsAt: "", endsAt: "" });
                  }
                }}
                className={`${btnDense(BTN_PRIMARY)} flex items-center gap-1`}
              >
                <Plus size={14} /> {kind ? `New ${NOUN[kind]}` : "New collection"}
              </button>
              <button type="button" onClick={onClose} aria-label="Close" title="Close" className={iconBtn}>
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="px-4 pt-3">
            <ElasticSlider options={TABS} value={tab} onChange={switchTab} label="What to manage" />
          </div>

          {error && <div className={`mx-4 mt-3 ${ERROR_BANNER}`}>{error}</div>}

          {itemForm}
          {collectionForm}

          <div className="flex-1 overflow-y-auto p-4">
            {loading ? (
              <p className="text-sm text-(--text-muted)">Loading…</p>
            ) : kind ? (
              items.length === 0 ? (
                <p className="text-sm text-(--text-muted)">Nothing here yet.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {items.map((item, index) => (
                    <li key={item.id} className={`${rowClass} ${item.active ? "" : "opacity-50"}`}>
                      <div className="flex shrink-0 flex-col">
                        <button
                          type="button"
                          onClick={() => void move(index, -1)}
                          disabled={index === 0}
                          aria-label="Move up"
                          title="Move up"
                          className={moveBtn}
                        >
                          <ChevronUp size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void move(index, 1)}
                          disabled={index === items.length - 1}
                          aria-label="Move down"
                          title="Move down"
                          className={moveBtn}
                        >
                          <ChevronDown size={14} />
                        </button>
                      </div>
                      <div className="shrink-0">{preview(item.kind, item.payload, item.name)}</div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-(--bright-text)">
                          {item.name}
                          {!item.active && (
                            <span className="ml-2 text-[10px] font-normal uppercase text-(--text-muted)">
                              retired
                            </span>
                          )}
                        </p>
                        <p className="truncate text-[11px] text-(--text-muted)">
                          {item.priceCoins.toLocaleString()} coins · {item.owners}{" "}
                          {item.owners === 1 ? "owner" : "owners"}
                          {item.collectionId ? ` · ${collectionName(item.collectionId) ?? "unknown collection"}` : ""}
                          {item.createdBy ? "" : " · built in"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void setActive(item, !item.active)}
                        className={btnDense(BTN_SECONDARY)}
                      >
                        {item.active ? "Retire" : "Restore"}
                      </button>
                      <button
                        type="button"
                        onClick={() => editItem(item)}
                        aria-label={`Edit ${item.name}`}
                        title="Edit"
                        className={iconBtn}
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeItem(item)}
                        aria-label={`Remove ${item.name}`}
                        title="Remove"
                        className={`${iconBtn} hover:bg-rose-500/15 hover:text-rose-400`}
                      >
                        <Trash2 size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : collections.length === 0 ? (
              <p className="text-sm text-(--text-muted)">
                No collections yet. Make one, then pick it on an item to sell that item only between its dates.
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {collections.map((c) => (
                  <li key={c.id} className={rowClass}>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 truncate text-sm font-medium text-(--bright-text)">
                        {c.name}
                        {c.state === "live" ? (
                          <Countdown endsAt={c.endsAt} className={ACCENT_TAG} />
                        ) : (
                          <span className="text-[10px] font-normal uppercase text-(--text-muted)">{c.state}</span>
                        )}
                      </p>
                      <p className="truncate text-[11px] text-(--text-muted)">
                        {new Date(c.startsAt).toLocaleString()} to {new Date(c.endsAt).toLocaleString()} · {c.items}{" "}
                        {c.items === 1 ? "item" : "items"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(null);
                        setColDraft({
                          id: c.id,
                          name: c.name,
                          startsAt: toLocalInput(c.startsAt),
                          endsAt: toLocalInput(c.endsAt),
                        });
                      }}
                      aria-label={`Edit ${c.name}`}
                      title="Edit"
                      className={iconBtn}
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeCollection(c)}
                      aria-label={`Delete ${c.name}`}
                      title="Delete"
                      className={`${iconBtn} hover:bg-rose-500/15 hover:text-rose-400`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
