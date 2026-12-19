import { useEffect, useRef, useState } from "react";
import { MicOff, Mic, PhoneOff, MoreVertical } from "lucide-react";
import { confirmDialog } from "../lib/dialog";
import { appRoot } from "../lib/app-root";
import { askVcMute } from "../lib/modPrompts";
import { authHeaders } from "../lib/session";

// Small popover shown next to a voice participant row/chip when the current
// user has voice-moderation perms. Wraps /api/voice/mod/{mute,disconnect}.
// Perms are re-checked server-side; the `canMute`/`canDisconnect` props here
// only control whether the button is offered in the UI.
export default function VoiceModMenu({
  userId,
  username,
  canMute,
  canDisconnect,
  serverMuted = false,
  compact = false,
}: {
  userId: string;
  username: string;
  canMute: boolean;
  canDisconnect: boolean;
  /** Whether a moderator already muted them, so the menu offers the other action. */
  serverMuted?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    // Listen on the app root, not window: the closed shadow root retargets
    // e.target to the host for outside listeners, so `contains` failed for
    // every mousedown, including ones on the menu's own buttons, and the
    // menu unmounted before the click could fire.
    const onDown = (e: Event) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node))
        setOpen(false);
    };
    const root = appRoot();
    root.addEventListener("mousedown", onDown);
    return () => root.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!canMute && !canDisconnect) return null;

  const act = async (path: string, body: unknown, confirmMsg?: string) => {
    if (busy) return;
    if (confirmMsg) {
      const ok = await confirmDialog({
        title: "Confirm",
        message: confirmMsg,
        confirmText: "Do it",
        cancelText: "Cancel",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed");
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        title="Voice moderation"
        aria-label="Voice moderation"
        className={`rounded p-0.5 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) touch:relative touch:after:absolute touch:after:-inset-2.5 touch:after:content-[''] ${
          compact ? "" : "opacity-0 group-hover:opacity-100 touch:opacity-100"
        }`}
      >
        <MoreVertical size={compact ? 12 : 13} />
      </button>
      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 z-30 mt-1 w-44 overflow-hidden rounded-lg border border-(--border-4) bg-(--bg-1) shadow-xl"
        >
          <div className="border-b border-(--border-4) px-3 py-1.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
            {username}
          </div>
          {canMute && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (serverMuted) return act("/api/voice/mod/mute", { userId, muted: false });
                const choice = await askVcMute(username);
                if (choice)
                  await act("/api/voice/mod/mute", {
                    userId,
                    muted: true,
                    minutes: choice.minutes,
                    reason: choice.reason,
                  });
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text) disabled:opacity-50"
            >
              {serverMuted ? (
                <>
                  <Mic size={13} /> Unmute
                </>
              ) : (
                <>
                  <MicOff size={13} /> VC mute
                </>
              )}
            </button>
          )}
          {canDisconnect && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(
                  "/api/voice/mod/disconnect",
                  { userId },
                  `Disconnect ${username} from voice?`,
                )
              }
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
            >
              <PhoneOff size={13} /> Disconnect
            </button>
          )}
          {err && (
            <div className="px-3 py-1.5 text-[10px] text-rose-400">{err}</div>
          )}
        </div>
      )}
    </div>
  );
}
