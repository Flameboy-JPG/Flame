import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { NAME } from "../lib/brand";
import { ME_REFRESHED, getMe, refreshMe } from "../lib/me";
import { authHeaders, clearSessionToken } from "../lib/session";
import { BTN_PRIMARY, BTN_SECONDARY, ERROR_BANNER, MODAL_BACKDROP, MODAL_PANEL } from "../lib/ui";

const INTRO = `Our Terms of Service now include binding arbitration and a class action waiver, and they limit other consumer rights. You can opt out of arbitration within 30 days of agreeing. Please read them below. To keep using ${NAME}, click I agree. If you don't agree, sign out.`;

// A split pane is this app in a frame of the shell, which is already asking.
// "In a frame" alone won't do: the about:blank cloak runs the whole shell in one,
// and that shell has to ask.
function inShellPane(): boolean {
  try {
    return window.parent !== window && !!window.parent.__cherriNavigate;
  } catch {
    return false;
  }
}

/**
 * Asks an account that hasn't agreed to the current Terms of Service to agree or
 * sign out. The server decides who is asked (termsRequired on /api/auth/me).
 *
 * Unlike every other modal, the backdrop and Escape don't close it: the answer
 * is the whole point, and closing it would carry on as if one had been given.
 */
export default function TermsPrompt() {
  const [required, setRequired] = useState(false);
  const [Legal, setLegal] = useState<typeof import("./Legal").default | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (inShellPane()) return;
    let cancelled = false;
    const check = () => {
      getMe()
        .then((me) => {
          if (!cancelled) setRequired(me?.termsRequired === true);
        })
        .catch(() => {});
    };
    check();
    window.addEventListener(ME_REFRESHED, check);
    // Outside the shell nothing turns a sign-in into a refreshMe().
    window.addEventListener("cherri:session", check);
    return () => {
      cancelled = true;
      window.removeEventListener(ME_REFRESHED, check);
      window.removeEventListener("cherri:session", check);
    };
  }, []);

  // A plain import(): the prompt only opens once the text is in, so nobody is
  // asked to agree to something they can't read, and a chunk that won't load
  // leaves the site usable until the next visit asks again.
  useEffect(() => {
    if (!required || Legal) return;
    import("./Legal").then((m) => setLegal(() => m.default)).catch(() => {});
  }, [required, Legal]);

  const Body = required ? Legal : null;
  const open = !!Body;

  useEffect(() => {
    if (!open) return;
    // The panel takes focus and not "I agree", or the Enter that ends whatever
    // someone was typing would accept the terms unread. The flag stops Chat
    // pulling their typing back into the composer behind this.
    panel.current?.focus();
    const raised = document.body.dataset.cherriModalOpen !== "true";
    if (raised) document.body.dataset.cherriModalOpen = "true";
    return () => {
      if (raised) delete document.body.dataset.cherriModalOpen;
    };
  }, [open]);

  const agree = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/auth/accept-terms", { method: "POST", headers: authHeaders() });
      if (!res.ok) throw new Error(String(res.status));
      setRequired(false);
      refreshMe();
    } catch {
      setError("That didn't save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    // While the token is still here, as on the profile page: left subscribed,
    // this browser keeps getting the account's mention pushes.
    await import("../lib/notifications").then((m) => m.unsubscribePush()).catch(() => {});
    // Best-effort: removing the token below is what signs this browser out.
    await fetch("/api/auth/logout", { method: "POST", headers: authHeaders() }).catch(() => {});
    clearSessionToken();
    refreshMe();
    window.dispatchEvent(new Event("cherri:session"));
    setBusy(false);
  };

  return (
    <AnimatePresence>
      {Body && (
        <motion.div
          className={MODAL_BACKDROP.replace("z-50", "z-[100]")}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <motion.div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label="Terms of Service"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            className={`${MODAL_PANEL.replace("max-w-md", "max-w-lg")} flex max-h-[85vh] flex-col overflow-hidden outline-none`}
          >
            <div className="border-b border-(--border-4) px-4 py-3">
              <h2 className="text-base font-semibold text-(--bright-text)">We've updated our terms</h2>
              <p className="mt-1 text-xs leading-relaxed text-(--text)">{INTRO}</p>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <Body initial="terms" />
            </div>
            <div className="flex flex-col gap-2 border-t border-(--border-4) px-4 py-3">
              {error && <div className={ERROR_BANNER}>{error}</div>}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={busy} onClick={signOut} className={BTN_SECONDARY}>
                  Sign out
                </button>
                <button type="button" disabled={busy} onClick={agree} className={BTN_PRIMARY}>
                  I agree
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
