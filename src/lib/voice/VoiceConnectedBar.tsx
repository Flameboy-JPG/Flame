import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Mic, MicOff, Volume2, VolumeX, Monitor, PhoneOff, ZoomIn, X, ChevronDown, ChevronRight } from "lucide-react";
import type { VoiceController } from "./use-voice";
import { appRoot } from "../app-root";

const QUALITY: Record<string, { level: number; color: string; label: string }> = {
  excellent: { level: 3, color: "bg-emerald-400", label: "Excellent connection" },
  good: { level: 2, color: "bg-emerald-400", label: "Good connection" },
  poor: { level: 1, color: "bg-amber-400", label: "Poor connection" },
  lost: { level: 1, color: "bg-rose-500", label: "Connection lost" },
  unknown: { level: 0, color: "bg-(--text-muted)", label: "Measuring connection…" },
};

function SignalBars({ quality }: { quality: string }) {
  const q = QUALITY[quality] ?? QUALITY.unknown;
  return (
    <span className="flex items-end gap-0.5" title={q.label} aria-label={q.label}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`w-1 rounded-sm ${i < q.level ? q.color : "bg-(--bg-3)"}`}
          style={{ height: `${(i + 1) * 4}px` }}
        />
      ))}
    </span>
  );
}

const barBtnClass =
  "flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors disabled:opacity-50 disabled:pointer-events-none";

/**
 * A <video> bound to one screen share for exactly as long as it is mounted.
 * An inline ref callback re-ran on every render (new function identity), so
 * the element was detached and re-attached each time anyone started talking,
 * and the whole-track detach it used also blanked the zoomed copy.
 */
function ScreenVideo({
  id,
  voice,
  className,
  onClick,
}: {
  id: string;
  voice: VoiceController;
  className: string;
  onClick?: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const { attachScreen, detachScreen } = voice;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    attachScreen(id, el);
    return () => detachScreen(id, el);
  }, [id, attachScreen, detachScreen]);
  return <video ref={ref} autoPlay playsInline muted className={className} onClick={onClick} />;
}

function ShareVolume({ id, name, volume, voice }: { id: string; name: string; volume: number; voice: VoiceController }) {
  return (
    <label className="flex w-full items-center gap-1.5 text-[11px] text-(--text-muted)" title={`${name}'s screen share volume`}>
      {volume === 0 ? <VolumeX size={12} className="shrink-0" /> : <Volume2 size={12} className="shrink-0" />}
      <input
        type="range"
        min={0}
        max={100}
        value={volume}
        onChange={(e) => voice.setScreenVolume(id, Number(e.target.value))}
        aria-label={`${name}'s screen share volume`}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-(--accent)"
      />
      <span className="w-8 shrink-0 text-right tabular-nums">{volume}%</span>
    </label>
  );
}

function ScreenShareTile({
  id,
  name,
  volume,
  voice,
  onExpand,
}: {
  id: string;
  name: string;
  volume: number;
  voice: VoiceController;
  onExpand: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={onExpand}
        title={`Zoom in on ${name}`}
        className="group relative block w-full cursor-zoom-in overflow-hidden rounded-lg"
      >
        <ScreenVideo id={id} voice={voice} className="aspect-video w-full rounded-lg bg-black object-contain" />
        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/50 px-1.5 py-0.5 text-left text-[10px] text-white">
          {name}
        </span>
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition-opacity group-hover:bg-black/40 group-hover:opacity-100">
          <ZoomIn size={20} className="text-white" />
        </span>
      </button>
      <ShareVolume id={id} name={name} volume={volume} voice={voice} />
    </div>
  );
}

function ScreenShareOverlay({
  id,
  name,
  volume,
  voice,
  onClose,
}: {
  id: string;
  name: string;
  volume: number;
  voice: VoiceController;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Portaled to the app root: rendered inside the sidebar, `fixed` was
  // re-anchored by the pane's backdrop blur and the zoomed view showed up
  // clipped inside the channel list.
  return createPortal(
    <motion.div
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-full max-w-full flex-col items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <ScreenVideo
          id={id}
          voice={voice}
          className="max-h-[85vh] max-w-[92vw] rounded-2xl bg-black object-contain shadow-2xl"
        />
        <div className="flex items-center gap-2 text-xs text-(--text-muted)">
          <span>{name}</span>
          <div className="w-40">
            <ShareVolume id={id} name={name} volume={volume} voice={voice} />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
          >
            <X size={16} />
          </button>
        </div>
      </div>
    </motion.div>,
    appRoot(),
  );
}

/**
 * Discord-style bottom bar shown while connected to a voice channel or DM
 * call. Who is in the call is listed under the channel in the sidebar, so the
 * bar carries only the controls and any screen shares.
 */
export function VoiceConnectedBar({
  voice,
  roomLabel,
  onLeave,
}: {
  voice: VoiceController;
  roomLabel?: string;
  onLeave?: () => void;
}) {
  const [expandedShareId, setExpandedShareId] = useState<string | null>(null);
  const [sharesCollapsed, setSharesCollapsed] = useState(false);
  const expandedShare = voice.screenShares.find((s) => s.id === expandedShareId) ?? null;

  // A join that failed, or a moderator's disconnect, used to vanish without a
  // word because nothing rendered voice.error once the room was gone.
  if (!voice.room) {
    if (!voice.error) return null;
    return (
      <div className="shrink-0 border-t border-(--border-4) px-2 py-2">
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          <span className="min-w-0 flex-1">{voice.error}</span>
          <button
            type="button"
            onClick={voice.clearError}
            aria-label="Dismiss"
            title="Dismiss"
            className="shrink-0 text-rose-300 hover:text-rose-200"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    );
  }

  const status = voice.connecting
    ? "Connecting…"
    : voice.reconnecting
      ? "Reconnecting…"
      : voice.serverMuted
        ? "Muted by a moderator"
        : "Voice Connected";

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-(--border-4) bg-(--bg-2) px-2 py-2">
      <AnimatePresence>
        {expandedShare && (
          <ScreenShareOverlay
            key={expandedShare.id}
            id={expandedShare.id}
            name={expandedShare.name}
            volume={expandedShare.volume}
            voice={voice}
            onClose={() => setExpandedShareId(null)}
          />
        )}
      </AnimatePresence>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SignalBars quality={voice.reconnecting ? "lost" : voice.quality} />
          <div className="min-w-0">
            <div
              className={`truncate text-xs font-semibold ${
                voice.serverMuted ? "text-rose-400" : "text-(--bright-text)"
              }`}
            >
              {status}
            </div>
            <div className="truncate text-[11px] text-(--text-muted)">{roomLabel ?? voice.room}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => voice.toggleMute()}
            disabled={voice.serverMuted}
            title={voice.serverMuted ? "Muted by a moderator" : voice.muted ? "Unmute" : "Mute"}
            aria-label={voice.serverMuted ? "Muted by a moderator" : voice.muted ? "Unmute" : "Mute"}
            className={`${barBtnClass} ${voice.muted ? "text-rose-400" : ""}`}
          >
            {voice.muted ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <button
            type="button"
            onClick={() => voice.toggleDeafen()}
            title={voice.deafened ? "Undeafen" : "Deafen"}
            aria-label={voice.deafened ? "Undeafen" : "Deafen"}
            className={`${barBtnClass} ${voice.deafened ? "text-rose-400" : ""}`}
          >
            {voice.deafened ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          {voice.canScreenShare && typeof navigator.mediaDevices?.getDisplayMedia === "function" && (
            <button
              type="button"
              onClick={() => voice.toggleScreenShare()}
              disabled={voice.serverMuted}
              title={voice.sharing ? "Stop sharing" : "Share screen"}
              aria-label={voice.sharing ? "Stop sharing" : "Share screen"}
              className={`${barBtnClass} ${voice.sharing ? "text-(--accent)" : ""}`}
            >
              <Monitor size={16} />
            </button>
          )}
          <button
            type="button"
            onClick={() => (onLeave ? onLeave() : voice.leave())}
            title="Disconnect"
            aria-label="Disconnect"
            className={`${barBtnClass} hover:bg-rose-500/20 hover:text-rose-400`}
          >
            <PhoneOff size={16} />
          </button>
        </div>
      </div>
      {voice.error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          <span className="min-w-0 flex-1">{voice.error}</span>
          <button
            type="button"
            onClick={voice.clearError}
            aria-label="Dismiss"
            title="Dismiss"
            className="shrink-0 text-rose-300 hover:text-rose-200"
          >
            <X size={14} />
          </button>
        </div>
      )}
      {voice.screenShares.length > 0 && (
        <div className="grid grid-cols-1 gap-1.5 px-1">
          <button
            type="button"
            onClick={() => setSharesCollapsed((c) => !c)}
            aria-expanded={!sharesCollapsed}
            className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-(--text-muted) hover:text-(--bright-text) transition-colors"
          >
            {sharesCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            Screen shares ({voice.screenShares.length})
          </button>
          {/* Collapsed tiles unmount, which detaches their video so adaptive
              stream stops pulling frames nobody is looking at. */}
          {!sharesCollapsed &&
            voice.screenShares
              .filter((s) => s.id !== expandedShareId)
              .map((s) => (
                <ScreenShareTile
                  key={s.id}
                  id={s.id}
                  name={s.name}
                  volume={s.volume}
                  voice={voice}
                  onExpand={() => setExpandedShareId(s.id)}
                />
              ))}
        </div>
      )}
    </div>
  );
}
