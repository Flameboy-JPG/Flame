import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { SCHEME } from "../../lib/internalPages";
import { BTN_ICON, BTN_PRIMARY, btnDense } from "../../lib/ui";

type Invite = { matchId: string; code: string; title: string; from: string };

const SHOW_MS = 30_000;

/** A friend asking you into their room. Mounted once at the app root, like the wallet
 * toasts, so it reaches you on any page. ActivityReporter hands the frame over, so this
 * opens no socket of its own. It's in the entry for every visitor, so it mustn't import
 * the games' tables: a small helper there costs everyone a request. */
export default function PlayInvites() {
  const navigate = useNavigate();
  const [invite, setInvite] = useState<Invite | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onInvite = (e: Event) => {
      const next = (e as CustomEvent<Invite>).detail;
      setInvite(next);
      clearTimeout(timer);
      timer = setTimeout(() => setInvite(null), SHOW_MS);
    };
    window.addEventListener("cherri:play_invite", onInvite);
    return () => {
      window.removeEventListener("cherri:play_invite", onInvite);
      clearTimeout(timer);
    };
  }, []);

  const join = (code: string) => {
    setInvite(null);
    if (window.__cherriNavigate) window.__cherriNavigate(`${SCHEME}play?c=${code}`);
    else navigate(`/p?c=${code}`);
  };

  return (
    <div className="pointer-events-none fixed bottom-4 left-4 z-[100] max-w-[calc(100vw-2rem)] max-sm:bottom-16">
      <AnimatePresence>
        {invite && (
          <motion.div
            initial={{ opacity: 0, x: -24, scale: 0.95 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -16, scale: 0.95 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-(--border-3) bg-(--bg-1) px-3.5 py-2.5 shadow-xl shadow-black/30"
          >
            <p className="min-w-0 text-xs text-(--text)">
              <span className="font-semibold text-(--bright-text)">{invite.from}</span> invited you to{" "}
              {invite.title}
            </p>
            <button type="button" onClick={() => join(invite.code)} className={`${btnDense(BTN_PRIMARY)} shrink-0`}>
              Join
            </button>
            <button type="button" onClick={() => setInvite(null)} aria-label="Dismiss invite" title="Dismiss invite" className={BTN_ICON}>
              <X size={16} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
