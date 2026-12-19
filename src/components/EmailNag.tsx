import { useEffect, useState } from "react";
import { Mail, X } from "lucide-react";
import { ME_REFRESHED, getMe } from "../lib/me";

const DISMISS_KEY = "cherri_email_nag_dismissed";

export default function EmailNag({
  sessionToken,
  onAddEmail,
}: {
  sessionToken: string | null;
  onAddEmail: () => void;
}) {
  const [needsEmail, setNeedsEmail] = useState(false);

  // sessionToken is only the trigger: getMe reads the stored token itself and
  // answers null without one, which takes the banner down on sign-out.
  useEffect(() => {
    try {
      if (localStorage.getItem(DISMISS_KEY) === "1") return;
    } catch {
      /* ignore */
    }
    let cancelled = false;
    const check = () => {
      getMe()
        .then((me) => {
          if (!cancelled) setNeedsEmail(!!me && !me.email);
        })
        .catch(() => {});
    };
    check();
    // Fired once an address is saved, so the banner goes without a reload.
    window.addEventListener(ME_REFRESHED, check);
    return () => {
      cancelled = true;
      window.removeEventListener(ME_REFRESHED, check);
    };
  }, [sessionToken]);

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
    setNeedsEmail(false);
  };

  if (!needsEmail) return null;

  return (
    <div className="flex items-center gap-3 border-b border-(--border-4) bg-(--accent)/10 px-4 py-2 text-sm">
      <Mail size={14} className="shrink-0 text-(--accent)" />
      <span className="flex-1 text-(--text)">
        Add a recovery email so you don&apos;t get locked out.
      </span>
      <button
        type="button"
        // Not dismiss(): that is permanent, and whoever backs out of the
        // profile page without saving an address would never be asked again.
        onClick={onAddEmail}
        className="rounded-lg bg-(--accent) px-2.5 py-1 text-xs font-semibold text-black hover:brightness-110"
      >
        Add email
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        title="Dismiss"
        className="rounded-md p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
      >
        <X size={14} />
      </button>
    </div>
  );
}
