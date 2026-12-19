import { useEffect, useRef } from "react";

// Bridges our <audio> playback into the OS media controls (the lockscreen
// widget on Android, the media flyout on Windows, Now Playing on macOS, and
// the browser's own media popover).
//
// Modelled on how Monochrome does it (js/player.js in monochrome-music/monochrome 2.5.1):
//   1. Push metadata (title / artist / album / artwork) whenever the track
//      changes, clearing it first so Chrome re-fetches the artwork.
//   2. Keep `playbackState` in sync with play/pause so the OS shows the
//      right button.
//   3. Push `positionState` on load/seek so the scrubber and timestamps
//      work instead of sitting at 0:00.
//   4. Register action handlers for play/pause/prev/next/seek/stop.
//
// Monochrome goes through @capgo/capacitor-media-session because it ships a
// native Android build; on the web that plugin is a thin wrapper over the
// same navigator.mediaSession API, so we talk to it directly.

export interface MediaSessionTrack {
  title: string;
  artist?: string;
  album?: string;
  /** Absolute URL. Sizes are advertised generously since our art comes from
   * several providers at different resolutions. */
  artwork?: string;
  duration?: number;
}

export interface MediaSessionHandlers {
  play: () => void;
  pause: () => void;
  next?: () => void;
  prev?: () => void;
  seekTo?: (seconds: number) => void;
  stop?: () => void;
}

function supported(): boolean {
  return typeof navigator !== "undefined" && "mediaSession" in navigator;
}

const ARTWORK_SIZES = ["96x96", "256x256", "512x512", "640x640"];

function artworkFor(url: string | undefined): MediaImage[] {
  if (!url) return [];
  const type = /\.png(\?|$)/i.test(url) ? "image/png" : "image/jpeg";
  return ARTWORK_SIZES.map((sizes) => ({ src: url, sizes, type }));
}

/** Position state throws a TypeError on NaN/Infinity/out-of-range values,
 * which happens routinely mid-load, so every call is guarded. */
export function setPositionState(el: HTMLAudioElement | null | undefined): void {
  if (!supported() || !el) return;
  const duration = el.duration;
  if (!duration || !Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: el.playbackRate || 1,
      position: Math.max(0, Math.min(el.currentTime || 0, duration)),
    });
  } catch {
    // Ignored: a stale duration between track loads is expected.
  }
}

export function clearMediaSession(): void {
  if (!supported()) return;
  navigator.mediaSession.metadata = null;
  navigator.mediaSession.playbackState = "none";
  try {
    navigator.mediaSession.setPositionState();
  } catch {
    // Ignored.
  }
}

export function useMediaSession(opts: {
  /** Read lazily — the element is created in an effect, so it may be null on
   * the first render. */
  audio: () => HTMLAudioElement | null | undefined;
  track: MediaSessionTrack | null;
  playing: boolean;
  handlers: MediaSessionHandlers;
  /** Set false in the iframe copy of the player so only the tab that owns
   * the audio element talks to the OS. */
  enabled?: boolean;
}): void {
  const { audio, track, playing, handlers, enabled = true } = opts;

  // Handlers are re-created on most renders; keep them behind a ref so the
  // action handlers are registered once instead of on every keystroke.
  const handlersRef = useRef(handlers);
  const audioRef = useRef(audio);
  const trackRef = useRef(track);

  // Synced in an effect rather than during render. This effect is declared
  // first so it lands before the ones below read these refs.
  useEffect(() => {
    handlersRef.current = handlers;
    audioRef.current = audio;
    trackRef.current = track;
  });

  useEffect(() => {
    if (!enabled || !supported()) return;
    const ms = navigator.mediaSession;

    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => handlersRef.current.play()],
      ["pause", () => handlersRef.current.pause()],
      ["previoustrack", () => handlersRef.current.prev?.()],
      ["nexttrack", () => handlersRef.current.next?.()],
      [
        "stop",
        () => {
          const h = handlersRef.current;
          if (h.stop) h.stop();
          else h.pause();
        },
      ],
      [
        "seekbackward",
        (details) => {
          const el = audioRef.current();
          if (!el) return;
          const by = details.seekOffset || 10;
          handlersRef.current.seekTo?.(Math.max(0, el.currentTime - by));
        },
      ],
      [
        "seekforward",
        (details) => {
          const el = audioRef.current();
          if (!el) return;
          const by = details.seekOffset || 10;
          const max = Number.isFinite(el.duration) ? el.duration : Infinity;
          handlersRef.current.seekTo?.(Math.min(max, el.currentTime + by));
        },
      ],
      [
        "seekto",
        (details) => {
          if (details.seekTime == null) return;
          handlersRef.current.seekTo?.(Math.max(0, details.seekTime));
          setPositionState(audioRef.current());
        },
      ],
    ];

    const registered: MediaSessionAction[] = [];
    for (const [action, handler] of actions) {
      try {
        ms.setActionHandler(action, handler);
        registered.push(action);
      } catch {
        // Older browsers reject actions they don't implement; skip them.
      }
    }

    return () => {
      for (const action of registered) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          // Ignored.
        }
      }
    };
  }, [enabled]);

  // Only the displayed fields should trigger a metadata push — the track
  // object itself is rebuilt on every render of the player.
  const metaKey = track
    ? [track.title, track.artist, track.album, track.artwork].join("\u0000")
    : "";
  const hasTrack = !!track;

  // Metadata. Cleared first so Chrome drops the previous artwork instead of
  // holding the stale image when only the URL changes.
  useEffect(() => {
    if (!enabled || !supported()) return;
    const t = trackRef.current;
    if (!t) {
      clearMediaSession();
      return;
    }
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: t.title || "Unknown Title",
      artist: t.artist || "Unknown Artist",
      album: t.album || "",
      artwork: artworkFor(t.artwork),
    });
    setPositionState(audioRef.current());
  }, [enabled, metaKey]);

  useEffect(() => {
    if (!enabled || !supported()) return;
    navigator.mediaSession.playbackState = !hasTrack
      ? "none"
      : playing
        ? "playing"
        : "paused";
    setPositionState(audioRef.current());
  }, [enabled, playing, hasTrack]);
}
