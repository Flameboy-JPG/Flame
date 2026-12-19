import { useEffect, useRef, useState } from "react";
import { Hash, Trash2, Volume2, X } from "lucide-react";
import { motion } from "motion/react";
import { confirmDialog } from "../lib/dialog";
import { type CreatedChannel, type SendJson, createChannel } from "../lib/chatChannelForm";
import { FIELD_LABEL, INPUT } from "../lib/ui";
import { FERN_BRAND } from "../lib/brand";

interface Role {
  id: number;
  name: string;
  color: string | null;
}
interface Category {
  id: number;
  name: string;
}
export interface ChannelLike {
  name: string;
  kind?: "text" | "voice" | "casino";
  postRoleIds?: number[];
  viewRoleIds?: number[];
  categoryId?: number | null;
  allowMedia?: boolean;
  allowAnyLink?: boolean;
  wordFilter?: boolean;
  trustedOnly?: boolean;
  slowmode?: number;
}

interface Props {
  /** null makes a new channel: Name and Type on top, nothing to delete. */
  channel: ChannelLike | null;
  categories: Category[];
  roles: Role[];
  authHeaders: Record<string, string>;
  onClose: () => void;
  onCreated?: (channel: CreatedChannel) => void;
  onSaved: (patch: Partial<ChannelLike>, name: string) => void;
  onDeleted: (name: string) => void;
}

const SLOWMODE_OPTIONS = [
  { v: 0, label: "Off" },
  { v: 5, label: "5s" },
  { v: 15, label: "15s" },
  { v: 30, label: "30s" },
  { v: 60, label: "1m" },
  { v: 300, label: "5m" },
  { v: 900, label: "15m" },
  { v: 3600, label: "1h" },
];

export default function ChannelSettings({
  channel: opened,
  categories,
  roles,
  authHeaders,
  onClose,
  onCreated,
  onSaved,
  onDeleted,
}: Props) {
  // State, not the prop: a channel that was created but whose settings did not
  // save turns this form into that channel's settings, so Save retries them.
  const [channel, setChannel] = useState(opened);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"text" | "voice">("text");
  const [postRoleIds, setPostRoleIds] = useState<Set<number>>(
    new Set(channel?.postRoleIds ?? []),
  );
  const [viewRoleIds, setViewRoleIds] = useState<Set<number>>(
    new Set(channel?.viewRoleIds ?? []),
  );
  const [categoryId, setCategoryId] = useState<number | "">(
    channel?.categoryId ?? "",
  );
  const [allowMedia, setAllowMedia] = useState(channel?.allowMedia !== false);
  const [allowAnyLink, setAllowAnyLink] = useState(channel?.allowAnyLink === true);
  const [wordFilter, setWordFilter] = useState(channel?.wordFilter !== false);
  const [trustedOnly, setTrustedOnly] = useState(channel?.trustedOnly === true);
  const [slowmode, setSlowmode] = useState(channel?.slowmode ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isVoice = channel ? channel.kind === "voice" : kind === "voice";

  const rootRef = useRef<HTMLDivElement>(null);
  // Bubble phase: a dialog open on top (the delete confirm) takes Escape first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Settings raises this flag over the page but lets the key through.
      if (document.body.dataset.cherriModalOpen === "true") return;
      // Hidden shell tabs share this window: Escape pressed in another tab
      // must not close a form nobody is looking at.
      if (!rootRef.current?.offsetParent) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // A dropped request has no response to read, so it gets the fallback too.
  const refused = async (res: Response | null, fallback: string) =>
    setError((await res?.json().catch(() => null))?.error || fallback);

  const options = {
    categoryId: categoryId === "" ? null : Number(categoryId),
    allowMedia,
    allowAnyLink,
    wordFilter,
    trustedOnly,
    slowmode,
  };

  const create = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    const send: SendJson = (method, path, body) =>
      fetch(path, {
        method,
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
    try {
      const out = await createChannel(
        send,
        { name: name.trim(), kind, postRoleIds: [...postRoleIds], viewRoleIds: [...viewRoleIds] },
        options,
      );
      if (out.created) onCreated?.(out.created);
      if (out.error) {
        setError(out.error);
        if (out.created) setChannel(out.created);
      } else onClose();
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!channel) return create();
    setSaving(true);
    setError("");
    const patch = {
      postRoleIds: [...postRoleIds],
      viewRoleIds: [...viewRoleIds],
      ...options,
    };
    try {
      const res = await fetch(
        `/api/chat/channels/${encodeURIComponent(channel.name)}`,
        {
          method: "PATCH",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      ).catch(() => null);
      if (res?.ok) {
        onSaved(patch, channel.name);
        onClose();
      } else await refused(res, "Couldn't save the channel.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!channel) return;
    const ok = await confirmDialog({
      title: "Delete channel",
      message: `Delete #${channel.name}? This removes all its messages.`,
      confirmText: "Delete",
      danger: true,
    });
    if (!ok) return;
    setError("");
    const res = await fetch(
      `/api/chat/channels/${encodeURIComponent(channel.name)}`,
      { method: "DELETE", headers: authHeaders },
    ).catch(() => null);
    if (res?.ok) {
      onDeleted(channel.name);
      onClose();
    } else await refused(res, "Couldn't delete the channel.");
  };

  const Toggle = ({
    on,
    set,
    label,
    desc,
  }: {
    on: boolean;
    set: (v: boolean) => void;
    label: string;
    desc: string;
  }) => (
    <button
      onClick={() => set(!on)}
      className="flex w-full items-start gap-3 rounded-lg bg-(--bg-2) p-2.5 text-left hover:bg-(--bg-3)"
    >
      <span
        className={`mt-0.5 flex h-4 w-8 shrink-0 items-center rounded-full px-0.5 transition-colors ${
          on ? "bg-(--accent)" : "bg-(--bg-3)"
        }`}
      >
        <span
          className={`h-3 w-3 rounded-full bg-white transition-transform ${
            on ? "translate-x-4" : ""
          }`}
        />
      </span>
      <span className="min-w-0">
        <span className="block text-sm text-(--bright-text)">{label}</span>
        <span className="block text-xs text-(--text-muted)">{desc}</span>
      </span>
    </button>
  );

  const Select = ({
    value,
    onChange,
    children,
  }: {
    value: number | "";
    onChange: (v: number | "") => void;
    children: React.ReactNode;
  }) => (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")}
      className="h-9 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
    >
      {children}
    </select>
  );

  const RolePicker = ({
    selected,
    onToggle,
  }: {
    selected: Set<number>;
    onToggle: (id: number) => void;
  }) => (
    <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-(--border-4) bg-(--bg-2) p-2">
      {roles.length === 0 && (
        <span className="text-xs text-(--text-muted)">No roles yet</span>
      )}
      {roles.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => onToggle(r.id)}
          className={`rounded-md px-2 py-1 text-xs transition-colors ${
            selected.has(r.id)
              ? "bg-(--accent) text-black"
              : "bg-(--bg-3) text-(--text-muted) hover:text-(--bright-text)"
          }`}
        >
          {r.name}
        </button>
      ))}
    </div>
  );

  const toggleInSet =
    (set: Set<number>, setSet: (v: Set<number>) => void) => (id: number) => {
      const next = new Set(set);
      next.has(id) ? next.delete(id) : next.add(id);
      setSet(next);
    };

  return (
    <motion.div
      ref={rootRef}
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/50 backdrop-blur-sm max-sm:p-3"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-96 max-w-full flex-col overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"
        initial={{ opacity: 0, scale: 0.94, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 10 }}
        transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
      >
        <div className="flex items-center justify-between border-b border-(--border-4) px-4 py-3">
          <span className="text-sm font-semibold text-(--bright-text)">
            {channel ? `#${channel.name} settings` : "New channel"}
          </span>
          <button
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="text-(--text-muted) hover:text-(--bright-text)"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {!channel && (
            <>
              <div>
                <label className={FIELD_LABEL}>
                  Name
                </label>
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && create()}
                  placeholder="new-channel"
                  className={INPUT}
                />
              </div>

              <div>
                <label className={FIELD_LABEL}>
                  Type
                </label>
                <div className="flex gap-1.5">
                  {(["text", "voice"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={kind === k}
                      onClick={() => {
                        setKind(k);
                        // Voice starts trusted-only (the owner's call), text
                        // does not; the toggle below can still change it.
                        if (k !== kind) setTrustedOnly(k === "voice");
                      }}
                      className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
                        kind === k
                          ? "bg-(--accent) text-black"
                          : "bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
                      }`}
                    >
                      {k === "text" ? <Hash size={14} /> : <Volume2 size={14} />}
                      {k === "text" ? "Text" : "Voice"}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
              Category
            </label>
            <Select value={categoryId} onChange={setCategoryId}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
              Who can post {postRoleIds.size === 0 && "(everyone)"}
            </label>
            <RolePicker
              selected={postRoleIds}
              onToggle={toggleInSet(postRoleIds, setPostRoleIds)}
            />
          </div>

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
              Who can view {viewRoleIds.size === 0 && "(everyone)"}
            </label>
            <RolePicker
              selected={viewRoleIds}
              onToggle={toggleInSet(viewRoleIds, setViewRoleIds)}
            />
          </div>

          <div className="space-y-1.5">
            <Toggle
              on={allowMedia}
              set={setAllowMedia}
              label="Allow media"
              desc="Members can upload images."
            />
            <Toggle
              on={allowAnyLink}
              set={setAllowAnyLink}
              label="Allow any link"
              desc={FERN_BRAND ? "Off allows only Fern links." : "Off allows only cherri links."}
            />
            <Toggle
              on={trustedOnly}
              set={setTrustedOnly}
              label="Trusted members only"
              desc={
                isVoice
                  ? "Only trusted members and staff can join."
                  : "Everyone who can see it can read; only trusted members and staff can post."
              }
            />
            <Toggle
              on={wordFilter}
              set={setWordFilter}
              label="Word filter"
              desc="Apply the site-wide word filter to messages here."
            />
          </div>

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
              Slowmode
            </label>
            <div className="flex flex-wrap gap-1">
              {SLOWMODE_OPTIONS.map((o) => (
                <button
                  key={o.v}
                  onClick={() => setSlowmode(o.v)}
                  className={`rounded-md px-2 py-1 text-xs transition-colors ${
                    slowmode === o.v
                      ? "bg-(--accent) text-black"
                      : "bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mx-4 mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            {error}
          </div>
        )}

        <div className="flex gap-2 border-t border-(--border-4) p-3">
          <button
            onClick={save}
            disabled={saving || (!channel && !name.trim())}
            className="flex-1 rounded-lg bg-(--accent) py-2 text-sm font-medium text-black disabled:opacity-50 disabled:pointer-events-none"
          >
            {channel ? (saving ? "Saving…" : "Save") : saving ? "Creating…" : "Create channel"}
          </button>
          {channel && (
            <button
              onClick={remove}
              aria-label="Delete channel"
              title="Delete channel"
              className="flex items-center justify-center rounded-lg bg-rose-500/15 px-3 text-rose-400 hover:bg-rose-500/25"
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
