import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { ASSIGNABLE_BADGES, PERMISSION_LIST, PERMISSIONS } from "../lib/permissions";
import { confirmDialog } from "../lib/dialog";
import { BADGE_ICON_OPTIONS, readableTextColor } from "./Badges";

interface Role {
  id: number;
  name: string;
  color: string | null;
  position: number;
  permissions: number;
  badges: string[];
}

interface CustomBadgeDef {
  id: number;
  title: string;
  icon: string | null;
  color: string | null;
}

const DEFAULT_BADGE_COLOR = "#9b8cff";

interface BadgeEditorState {
  id: number | null;
  title: string;
  icon: string | null;
  color: string;
}


function normRole(r: Role & { badges: string[] | string }): Role {
  return {
    ...r,
    badges: Array.isArray(r.badges)
      ? r.badges
      : JSON.parse(r.badges || "[]"),
  };
}

// The server refuses edits the actor can't make: a role at or above their
// rank, or one carrying a permission they can't grant. Swallowing that left
// the editor looking as though it had saved.
async function showRefusal(res: Response, title: string) {
  const body = await res.json().catch(() => null);
  void confirmDialog({
    title,
    message: body?.error || "Something went wrong. Try again.",
    confirmText: "OK",
    cancelText: null,
  });
}

interface Props {
  authHeaders: Record<string, string>;
  /** Only the modal closes; inline, whatever holds the tab does. */
  onClose?: () => void;
  /** "inline" fills a tab of the mod panel instead of floating over chat. */
  variant?: "modal" | "inline";
}

export default function RolesManager({ authHeaders, onClose, variant = "modal" }: Props) {
  const inline = variant === "inline";
  const [roles, setRoles] = useState<Role[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Role | null>(null);
  const [saving, setSaving] = useState(false);
  const [allCustomBadges, setAllCustomBadges] = useState<CustomBadgeDef[]>([]);
  const [roleCustomBadgeIds, setRoleCustomBadgeIds] = useState<Set<number>>(new Set());
  const [badgeEditor, setBadgeEditor] = useState<BadgeEditorState | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/roles", { headers: authHeaders });
    if (res.ok) {
      const list = ((await res.json()) as (Role & { badges: string })[]).map(
        normRole,
      );
      setRoles(list);
      setSelectedId((cur) => cur ?? list[0]?.id ?? null);
    }
  }, [authHeaders]);

  useEffect(() => {
    load();
    fetch("/api/badges/custom", { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : []))
      .then(setAllCustomBadges)
      .catch(() => {});
  }, [load, authHeaders]);

  useEffect(() => {
    const r = roles.find((x) => x.id === selectedId) ?? null;
    setDraft(r ? { ...r } : null);
    setBadgeEditor(null);
    if (r) {
      fetch(`/api/roles/${r.id}/custom-badges`, { headers: authHeaders })
        .then((res) => (res.ok ? res.json() : []))
        .then((list: CustomBadgeDef[]) =>
          setRoleCustomBadgeIds(new Set(list.map((b) => b.id))),
        )
        .catch(() => {});
    } else {
      setRoleCustomBadgeIds(new Set());
    }
  }, [selectedId, roles, authHeaders]);

  // The badge editor goes first, then the modal. Bubble phase: a dialog open
  // on top (a delete confirm, a refusal) takes Escape first. Inline, the key
  // belongs to the mod panel around this.
  useEffect(() => {
    if (inline) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (badgeEditor) setBadgeEditor(null);
      else onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inline, badgeEditor, onClose]);

  const createRole = useCallback(async () => {
    const res = await fetch("/api/roles", {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "new role",
        color: "#9b8cff",
        permissions: 0,
        badges: [],
      }),
    });
    if (res.ok) {
      const role = normRole(await res.json());
      setRoles((prev) => [role, ...prev]);
      setSelectedId(role.id);
    } else await showRefusal(res, "Couldn't create role");
  }, [authHeaders]);

  const saveRole = useCallback(async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/roles/${draft.id}`, {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: draft.name,
          color: draft.color,
          permissions: draft.permissions,
          position: draft.position,
          badges: draft.badges,
        }),
      });
      if (res.ok) {
        const updated = normRole(await res.json());
        setRoles((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      } else await showRefusal(res, "Couldn't save role");
    } finally {
      setSaving(false);
    }
  }, [draft, authHeaders]);

  const deleteRole = useCallback(
    async (id: number) => {
      const ok = await confirmDialog({
        title: "Delete role",
        message: "Delete this role? It will be removed from all members.",
        confirmText: "Delete",
        danger: true,
      });
      if (!ok) return;
      const res = await fetch(`/api/roles/${id}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      if (res.ok) {
        setRoles((prev) => prev.filter((r) => r.id !== id));
        setSelectedId((cur) => (cur === id ? null : cur));
      } else await showRefusal(res, "Couldn't delete role");
    },
    [authHeaders],
  );

  
  
  const moveRole = useCallback(
    async (index: number, dir: -1 | 1) => {
      const next = index + dir;
      if (next < 0 || next >= roles.length) return;
      const reordered = [...roles];
      [reordered[index], reordered[next]] = [
        reordered[next],
        reordered[index],
      ];
      const withPos = reordered.map((r, i) => ({
        ...r,
        position: reordered.length - 1 - i,
      }));
      setRoles(withPos);
      await fetch("/api/roles/reorder", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          items: withPos.map((r) => ({ id: r.id, position: r.position })),
        }),
      }).catch(() => {});
    },
    [roles, authHeaders],
  );

  const togglePerm = (bit: number) => {
    if (!draft) return;
    setDraft({ ...draft, permissions: draft.permissions ^ bit });
  };

  const toggleBadge = (badge: string) => {
    if (!draft) return;
    const has = draft.badges.includes(badge);
    setDraft({
      ...draft,
      badges: has
        ? draft.badges.filter((b) => b !== badge)
        : [...draft.badges, badge],
    });
  };

  const toggleCustomBadge = useCallback(
    async (badge: CustomBadgeDef, on: boolean) => {
      if (!draft) return;
      setRoleCustomBadgeIds((prev) => {
        const next = new Set(prev);
        on ? next.add(badge.id) : next.delete(badge.id);
        return next;
      });
      try {
        if (on) {
          await fetch(`/api/roles/${draft.id}/custom-badges`, {
            method: "POST",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({ badgeId: badge.id }),
          });
        } else {
          await fetch(`/api/roles/${draft.id}/custom-badges/${badge.id}`, {
            method: "DELETE",
            headers: authHeaders,
          });
        }
      } catch {

      }
    },
    [draft, authHeaders],
  );

  const openCreateBadge = useCallback(() => {
    setBadgeEditor({ id: null, title: "", icon: null, color: DEFAULT_BADGE_COLOR });
  }, []);

  const openEditBadge = useCallback((badge: CustomBadgeDef) => {
    setBadgeEditor({
      id: badge.id,
      title: badge.title,
      icon: badge.icon,
      color: badge.color ?? DEFAULT_BADGE_COLOR,
    });
  }, []);

  const saveBadgeEditor = useCallback(async () => {
    if (!badgeEditor) return;
    const title = badgeEditor.title.trim();
    if (!title) return;
    const { id, icon, color } = badgeEditor;
    setBadgeEditor(null);
    try {
      const res = await fetch(id === null ? "/api/badges/custom" : `/api/badges/custom/${id}`, {
        method: id === null ? "POST" : "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ title, icon: icon ?? undefined, color }),
      });
      if (res.ok) {
        const badge: CustomBadgeDef = await res.json();
        setAllCustomBadges((prev) =>
          id === null
            ? [badge, ...prev]
            : prev.map((b) => (b.id === badge.id ? badge : b)),
        );
        if (id === null && draft) toggleCustomBadge(badge, true);
      }
    } catch {

    }
  }, [authHeaders, badgeEditor, draft, toggleCustomBadge]);

  const deleteCustomBadge = useCallback(
    async (badge: CustomBadgeDef) => {
      const ok = await confirmDialog({
        title: "Delete badge",
        message: `Delete "${badge.title}"? It will be removed from every role that grants it.`,
        confirmText: "Delete",
        danger: true,
      });
      if (!ok) return;
      setAllCustomBadges((prev) => prev.filter((b) => b.id !== badge.id));
      setRoleCustomBadgeIds((prev) => {
        const next = new Set(prev);
        next.delete(badge.id);
        return next;
      });
      setBadgeEditor((cur) => (cur?.id === badge.id ? null : cur));
      try {
        await fetch(`/api/badges/custom/${badge.id}`, {
          method: "DELETE",
          headers: authHeaders,
        });
      } catch {

      }
    },
    [authHeaders],
  );

  return (
    <motion.div
      className={
        inline
          ? "flex min-h-0 flex-1"
          : "absolute inset-0 z-40 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      }
      // A tab should not pop in like a modal each time it is switched to.
      initial={inline ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={inline ? undefined : onClose}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        className={
          inline
            ? "flex min-h-0 flex-1 overflow-hidden max-sm:flex-col"
            : "flex h-[80vh] w-[44rem] max-w-[92vw] overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl max-sm:flex-col"
        }
        initial={inline ? false : { opacity: 0, scale: 0.94, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 10 }}
        transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
      >
        {}
        <div className="flex w-52 shrink-0 flex-col border-r border-(--border-4) max-sm:max-h-44 max-sm:w-full max-sm:border-b max-sm:border-r-0">
          <div className="flex items-center justify-between border-b border-(--border-4) px-3 py-3">
            <span className="text-sm font-semibold text-(--bright-text)">
              Roles
            </span>
            <button
              onClick={createRole}
              aria-label="New role"
              title="New role"
              className="rounded-md p-1 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
            >
              <Plus size={16} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            {roles.map((r, i) => (
              <div
                key={r.id}
                className={`group/role mb-0.5 flex items-center gap-1 rounded-md pr-1 transition-colors ${
                  r.id === selectedId
                    ? "bg-(--bg-3) text-(--bright-text)"
                    : "text-(--text-muted) hover:bg-(--bg-2)"
                }`}
              >
                <button
                  onClick={() => setSelectedId(r.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
                >
                  <span
                    className="h-3 w-3 shrink-0 rounded-full border border-(--border-4)"
                    style={{ background: r.color ?? "var(--text-muted)" }}
                  />
                  <span className="truncate">{r.name}</span>
                </button>
                <div className="flex shrink-0 flex-col opacity-0 transition-opacity group-hover/role:opacity-100 touch:opacity-100">
                  <button
                    onClick={() => moveRole(i, -1)}
                    disabled={i === 0}
                    aria-label="Move up"
                    title="Move up"
                    className="text-(--text-muted) hover:text-(--bright-text) disabled:opacity-20"
                  >
                    <ChevronUp size={13} />
                  </button>
                  <button
                    onClick={() => moveRole(i, 1)}
                    disabled={i === roles.length - 1}
                    aria-label="Move down"
                    title="Move down"
                    className="text-(--text-muted) hover:text-(--bright-text) disabled:opacity-20"
                  >
                    <ChevronDown size={13} />
                  </button>
                </div>
              </div>
            ))}
            {roles.length === 0 && (
              <p className="px-2 py-3 text-xs text-(--text-muted)">
                No roles yet.
              </p>
            )}
          </div>
        </div>

        {}
        <div className="flex min-w-0 flex-1 flex-col max-sm:min-h-0">
          <div className="flex items-center justify-between border-b border-(--border-4) px-4 py-3">
            <span className="text-sm font-semibold text-(--bright-text)">
              {draft ? `Edit — ${draft.name}` : "Roles"}
            </span>
            {!inline && (
              <button
                onClick={onClose}
                aria-label="Close"
                title="Close"
                className="text-(--text-muted) hover:text-(--bright-text)"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {draft ? (
            <div className="flex-1 overflow-y-auto p-4">
              <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                Role name
              </label>
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="mb-4 h-10 w-full rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
              />

              <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                Color
              </label>
              <div className="mb-4 flex items-center gap-2">
                <input
                  type="color"
                  value={draft.color ?? "#9b8cff"}
                  onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                  className="h-9 w-12 cursor-pointer rounded-lg border border-(--border-4) bg-(--bg-2)"
                />
                <input
                  value={draft.color ?? ""}
                  onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                  placeholder="#9b8cff"
                  className="h-9 flex-1 rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
                />
              </div>

              <label className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                Permissions
              </label>
              <div className="mb-4 space-y-1">
                {PERMISSION_LIST.map((p) => {
                  const bit = PERMISSIONS[p.key];
                  const on = (draft.permissions & bit) !== 0;
                  return (
                    <button
                      key={p.key}
                      onClick={() => togglePerm(bit)}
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
                        <span className="block text-sm text-(--bright-text)">
                          {p.label}
                        </span>
                        <span className="block text-xs text-(--text-muted)">
                          {p.desc}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mb-1 flex items-center justify-between">
                <label className="block text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Badges granted
                </label>
                <button
                  onClick={openCreateBadge}
                  className="text-[10px] font-medium text-(--accent) hover:underline"
                >
                  + New badge
                </button>
              </div>
              <p className="mb-2 text-xs text-(--text-muted)">
                Members with this role display these badges. Purely cosmetic —
                permissions are controlled above, not by badges.
              </p>
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                {ASSIGNABLE_BADGES.map((badge) => {
                  const on = draft.badges.includes(badge);
                  return (
                    <button
                      key={badge}
                      onClick={() => toggleBadge(badge)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide transition-colors ${
                        on
                          ? "border-(--accent) bg-(--accent)/15 text-(--accent)"
                          : "border-(--border-4) bg-(--bg-2) text-(--text-muted) hover:bg-(--bg-3)"
                      }`}
                    >
                      {badge}
                    </button>
                  );
                })}
                {allCustomBadges.map((badge) => {
                  const on = roleCustomBadgeIds.has(badge.id);
                  const Icon = badge.icon ? BADGE_ICON_OPTIONS[badge.icon] : undefined;
                  return (
                    <div
                      key={`custom-${badge.id}`}
                      className={`group/badge flex items-center gap-0.5 rounded-lg border p-0.5 pl-2.5 text-[11px] font-medium transition-all ${
                        on ? "border-(--accent)" : "border-transparent"
                      } ${on ? "" : "opacity-40 hover:opacity-70"}`}
                      style={
                        badge.color
                          ? { background: badge.color, color: readableTextColor(badge.color) }
                          : undefined
                      }
                    >
                      <button
                        onClick={() => toggleCustomBadge(badge, !on)}
                        className="flex items-center gap-1 py-0.5"
                      >
                        {Icon && <Icon size={11} className="shrink-0" />}
                        {badge.title}
                      </button>
                      <button
                        onClick={() => openEditBadge(badge)}
                        aria-label="Edit badge"
                        title="Edit badge"
                        className="rounded p-1 opacity-0 transition-opacity hover:bg-black/10 group-hover/badge:opacity-100 touch:opacity-100"
                      >
                        <Pencil size={10} />
                      </button>
                      <button
                        onClick={() => deleteCustomBadge(badge)}
                        aria-label="Delete badge"
                        title="Delete badge"
                        className="rounded p-1 opacity-0 transition-opacity hover:bg-black/10 group-hover/badge:opacity-100 touch:opacity-100"
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="mb-4">
              <AnimatePresence>
                {badgeEditor && (
                  <motion.div
                    className="rounded-xl border border-(--border-4) bg-(--bg-2) p-2"
                    initial={{ opacity: 0, scale: 0.95, y: 4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: 4 }}
                    transition={{ duration: 0.12 }}
                  >
                    <p className="mb-1.5 px-0.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
                      {badgeEditor.id === null ? "New badge" : "Edit badge"}
                    </p>
                    <input
                      autoFocus
                      value={badgeEditor.title}
                      onChange={(e) =>
                        setBadgeEditor({ ...badgeEditor, title: e.target.value })
                      }
                      placeholder="Badge title"
                      className="mb-2 h-9 w-full rounded-lg border border-(--border-4) bg-(--bg-3) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
                    />

                    <p className="mb-1.5 px-0.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
                      Icon (optional)
                    </p>
                    <div className="grid grid-cols-9 gap-1 max-sm:grid-cols-6">
                      {Object.entries(BADGE_ICON_OPTIONS).map(([name, Icon]) => (
                        <button
                          key={name}
                          aria-label={name}
                          title={name}
                          onClick={() =>
                            setBadgeEditor({
                              ...badgeEditor,
                              icon: badgeEditor.icon === name ? null : name,
                            })
                          }
                          className={`flex h-8 items-center justify-center rounded-md transition-colors ${
                            badgeEditor.icon === name
                              ? "bg-(--accent) text-black"
                              : "text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
                          }`}
                        >
                          <Icon size={15} />
                        </button>
                      ))}
                    </div>

                    <p className="mb-1.5 mt-2 px-0.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
                      Color
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={badgeEditor.color}
                        onChange={(e) =>
                          setBadgeEditor({ ...badgeEditor, color: e.target.value })
                        }
                        className="h-9 w-12 cursor-pointer rounded-lg border border-(--border-4) bg-(--bg-3)"
                      />
                      <input
                        value={badgeEditor.color}
                        onChange={(e) =>
                          setBadgeEditor({ ...badgeEditor, color: e.target.value })
                        }
                        placeholder={DEFAULT_BADGE_COLOR}
                        className="h-9 flex-1 rounded-lg border border-(--border-4) bg-(--bg-3) px-3 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
                      />
                      <span
                        className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: badgeEditor.color,
                          color: readableTextColor(badgeEditor.color),
                        }}
                      >
                        {badgeEditor.icon &&
                          (() => {
                            const PreviewIcon = BADGE_ICON_OPTIONS[badgeEditor.icon];
                            return <PreviewIcon size={11} className="shrink-0" />;
                          })()}
                        {badgeEditor.title || "Preview"}
                      </span>
                    </div>

                    <div className="mt-2 flex gap-1">
                      <button
                        onClick={saveBadgeEditor}
                        disabled={!badgeEditor.title.trim()}
                        className="flex-1 rounded-md bg-(--accent) py-1.5 text-[11px] font-medium text-black disabled:opacity-50"
                      >
                        {badgeEditor.id === null ? "Create" : "Save"}
                      </button>
                      {badgeEditor.id !== null && (
                        <button
                          onClick={() => {
                            const badge = allCustomBadges.find((b) => b.id === badgeEditor.id);
                            if (badge) deleteCustomBadge(badge);
                          }}
                          aria-label="Delete badge"
                          title="Delete badge"
                          className="rounded-md bg-rose-500/15 px-3 py-1.5 text-rose-400 hover:bg-rose-500/25"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                      <button
                        onClick={() => setBadgeEditor(null)}
                        className="rounded-md bg-(--bg-3) px-3 py-1.5 text-[11px] text-(--text-muted) hover:text-(--bright-text)"
                      >
                        Cancel
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={saveRole}
                  disabled={saving}
                  className="flex-1 rounded-lg bg-(--accent) py-2 text-sm font-medium text-black disabled:opacity-50 disabled:pointer-events-none"
                >
                  {saving ? "Saving…" : "Save changes"}
                </button>
                <button
                  onClick={() => deleteRole(draft.id)}
                  aria-label="Delete role"
                  title="Delete role"
                  className="flex items-center justify-center rounded-lg bg-rose-500/15 px-3 text-rose-400 hover:bg-rose-500/25"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-(--text-muted)">
              Select or create a role.
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
