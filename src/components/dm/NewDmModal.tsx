import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, Search } from "lucide-react";
import { appRoot } from "../../lib/app-root";
import { BTN_PRIMARY, BTN_SECONDARY, ERROR_BANNER, INPUT, MODAL_BACKDROP, MODAL_PANEL } from "../../lib/ui";
import { dmApi, dmErrorText, memberName, rememberConversation, type DmConversation, type DmMember } from "../../lib/dms";
import { MemberPfp } from "./DmAvatar";

/** The most people a group can hold; the server enforces it and says so. */
export const GROUP_PICK_MAX = 15;

/** Pick friends: one starts a 1:1, several a group. With `addTo` it adds one
 * person to that group instead. */
export default function NewDmModal({
  open,
  friends,
  canStart,
  addTo,
  onClose,
  onDone,
}: {
  open: boolean;
  friends: DmMember[];
  /** False for a limited account: it can reply but not start. */
  canStart: boolean;
  addTo?: DmConversation | null;
  onClose: () => void;
  onDone: (conv: DmConversation) => void;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const inGroup = useMemo(() => new Set(addTo?.members.map((m) => m.id) ?? []), [addTo]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return friends.filter(
      (f) => !inGroup.has(f.id) && (!t || f.username.toLowerCase().includes(t) || memberName(f).toLowerCase().includes(t)),
    );
  }, [friends, q, inGroup]);

  const close = () => {
    setQ("");
    setPicked([]);
    setName("");
    setError("");
    onClose();
  };
  const toggle = (id: string) =>
    setPicked((p) => (addTo ? [id] : p.includes(id) ? p.filter((x) => x !== id) : p.length < GROUP_PICK_MAX ? [...p, id] : p));

  const start = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    setError("");
    try {
      let conv: DmConversation;
      if (addTo) {
        await dmApi.addMember(addTo.id, picked[0]);
        const added = friends.find((f) => f.id === picked[0]);
        conv = added ? { ...addTo, members: [...addTo.members, added] } : addTo;
      } else if (picked.length === 1) {
        conv = (await dmApi.open(picked[0])).conversation;
      } else {
        conv = (await dmApi.group(picked, name.trim() || undefined)).conversation;
      }
      rememberConversation(conv);
      setQ("");
      setPicked([]);
      setName("");
      onDone(conv);
    } catch (err) {
      setError(dmErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className={MODAL_BACKDROP}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={close}
          onKeyDown={(e) => e.key === "Escape" && close()}
        >
          <motion.div
            role="dialog"
            aria-label={addTo ? "Add people" : "New message"}
            className={`${MODAL_PANEL} p-4`}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-base font-semibold text-(--bright-text)">{addTo ? "Add people" : "New message"}</h2>
            <p className="mt-0.5 text-xs text-(--text-muted)">
              {addTo
                ? "Pick a friend to add to this group."
                : `Pick a friend, or up to ${GROUP_PICK_MAX} to start a group.`}
            </p>
            {!canStart && !addTo && (
              <p className="mt-2 text-xs text-amber-400">
                You can reply to messages for now, but can't start new conversations yet.
              </p>
            )}
            <div className="relative mt-3">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-muted)" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search your friends"
                autoFocus={!window.matchMedia("(hover: none)").matches}
                className={`${INPUT} pl-8`}
              />
            </div>
            <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-(--border-4) bg-(--bg-2) p-1">
              {list.length === 0 ? (
                <p className="px-2 py-3 text-xs text-(--text-muted)">
                  {friends.length === 0 ? "Add some friends first." : "No friends match."}
                </p>
              ) : (
                list.map((f) => {
                  const on = picked.includes(f.id);
                  return (
                    <button
                      key={f.id}
                      onClick={() => toggle(f.id)}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
                    >
                      <MemberPfp m={f} size={28} />
                      <span className="min-w-0 flex-1 truncate">{memberName(f)}</span>
                      {on && <Check size={14} className="shrink-0 text-(--accent)" />}
                    </button>
                  );
                })
              )}
            </div>
            {!addTo && picked.length > 1 && (
              <input
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, 50))}
                placeholder="Group name (optional)"
                className={`${INPUT} mt-2`}
              />
            )}
            {error && <div className={`${ERROR_BANNER} mt-2`}>{error}</div>}
            <div className="mt-3 flex justify-end gap-2">
              <button onClick={close} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button onClick={start} disabled={!picked.length || busy || (!canStart && !addTo)} className={BTN_PRIMARY}>
                {addTo ? "Add" : picked.length > 1 ? "Create group" : "Start"}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    appRoot(),
  );
}
