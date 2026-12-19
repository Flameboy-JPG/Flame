// The top bar's "now playing" pill. One pill, two sources: the shell's own
// music player, and audio or video playing inside a proxied tab.
import {
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import {
  MicVocal,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { appRoot, deepActiveElement } from "../lib/app-root";
import { SCHEME } from "../lib/internalPages";
import {
  artworkUrl,
  createProgressStore,
  type MusicTrack,
  type ProgressStore,
} from "../lib/music";
import type { Shell } from "./Shell";

// am-lyrics is ~265 KB, and none of it is asked for until the lyrics button is
// pressed. A failed chunk resolves to a line of text: nothing above the top
// bar catches a throw, so one here would take the shell with it.
type LyricsPanelProps = ComponentProps<
  typeof import("../components/music/LyricsPanel").default
>;
const LyricsPanel = lazy<ComponentType<LyricsPanelProps>>(() =>
  import("../components/music/LyricsPanel").catch(() => ({
    default: LyricsUnavailable,
  })),
);

const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;
const SCAN_MS = 1000;
const TITLE_MS = 2000;
const MEDIA_EVENTS = ["play", "playing", "pause", "ended", "emptied", "timeupdate"];
const SCROLL_PX_PER_S = 28;
const SCROLL_HOLD_MS = 1500;

type TabMedia = { tabId: number; title: string; playing: boolean };
type Control = "prev" | "toggle" | "next";
type Seen = { lead: "music" | "tab"; musicOn: boolean; tabOn: boolean };

// A video with no audio track may autoplay unmuted (a looping "gif", a page
// decoration), so `muted` alone does not rule those out. There is no standard
// way to ask, only one per engine. Chrome's is a counter that stays 0 until
// the first audio is decoded, so there a video is taken up on its first
// timeupdate and not on `play`.
function hasSound(el: HTMLMediaElement): boolean {
  if (el.tagName === "AUDIO") return true;
  const v = el as HTMLMediaElement & {
    audioTracks?: { length: number };
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
  };
  if (v.audioTracks) return v.audioTracks.length > 0;
  if (typeof v.mozHasAudio === "boolean") return v.mozHasAudio;
  if (typeof v.webkitAudioDecodedByteCount === "number")
    return v.webkitAudioDecodedByteCount > 0;
  return true;
}

/** Something the user can hear right now. A duration that is not known yet is
 * NaN and fails the comparison; a live stream is Infinity and passes. */
function audible(el: HTMLMediaElement): boolean {
  return (
    !el.paused &&
    !el.ended &&
    !el.muted &&
    el.volume > 0 &&
    el.duration >= 2 &&
    hasSound(el)
  );
}

function fraction(el: HTMLMediaElement): number {
  return Number.isFinite(el.duration) && el.duration > 0
    ? el.currentTime / el.duration
    : 0;
}

function mediaTitle(win: Window | null): string {
  if (!win) return "";
  const meta = win.navigator.mediaSession?.metadata;
  if (meta?.title) return meta.artist ? `${meta.artist} - ${meta.title}` : meta.title;
  return win.document.title;
}

/** The source that started last leads. When it stops and the other is still
 * going, the other takes over. With both stopped the lead stays where it is,
 * so the pill keeps showing the last one, paused. */
function leadAfter(was: Seen, musicOn: boolean, tabOn: boolean): Seen["lead"] {
  if (tabOn && !was.tabOn) return "tab";
  if (musicOn && !was.musicOn) return "music";
  if (musicOn !== tabOn) return musicOn ? "music" : "tab";
  return was.lead;
}

function useTabMedia(s: Shell) {
  // Out of `s` first: `s` is a new object on every render, this ref is not.
  const { iframeRefs } = s;
  const [media, setMedia] = useState<TabMedia | null>(null);
  const [store] = useState(createProgressStore);
  const current = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    // The app window's own addEventListener, called on the frame's document.
    // The proxy replaces the one inside every frame with a wrapper that puts
    // each listener behind a Proxy and keeps it in a table of the page's.
    const listen = EventTarget.prototype.addEventListener;
    const docs = new Map<number, { doc: Document; stop: AbortController }>();
    let cur: { tabId: number; el: HTMLMediaElement } | null = null;
    // The last element to fire `play`, so the most recent start can take over
    // from one that is still going.
    let started: HTMLMediaElement | null = null;
    let live = false;
    let title = "";
    let titleAt = 0;

    const publish = () => {
      current.current = cur?.el ?? null;
      let next: TabMedia | null = null;
      if (cur) {
        const now = Date.now();
        if (now - titleAt >= TITLE_MS) {
          titleAt = now;
          title = mediaTitle(cur.el.ownerDocument.defaultView);
        }
        next = { tabId: cur.tabId, title, playing: audible(cur.el) };
      }
      live = Boolean(next?.playing);
      setMedia((prev) =>
        prev === next ||
        (prev &&
          next &&
          prev.tabId === next.tabId &&
          prev.title === next.title &&
          prev.playing === next.playing)
          ? prev
          : next,
      );
    };

    const onMedia = (tabId: number, el: HTMLMediaElement, type: string) => {
      if (type === "play" && !el.muted && el.volume > 0) started = el;
      const on = audible(el);
      // An element that was playing all along only takes over from one that
      // has stopped. Without this two playing elements would swap places on
      // every timeupdate.
      const take =
        on && el !== cur?.el && (el === started || !cur || !audible(cur.el));
      if (take) {
        cur = { tabId, el };
        titleAt = 0;
      }
      if (el !== cur?.el) return;
      // The position goes to the store only. React hears about a timeupdate
      // when it is also the moment the element became audible or stopped
      // being so (duration arrived, first audio decoded).
      store.set(fraction(el));
      if (type === "timeupdate" && !take && on === live) return;
      publish();
    };

    // ponytail: only media elements in a tab's own document are seen. Media in
    // nested iframes or shadow roots, in a split-view pane, in an element that
    // was never put in the page (`new Audio()`), and Web Audio with no element
    // are not tracked. To go further, walk same-origin child frames from here
    // (and wrap HTMLMediaElement.prototype.play in each for detached elements).
    const attach = (tabId: number, doc: Document) => {
      const stop = new AbortController();
      docs.set(tabId, { doc, stop });
      const onEvent = (e: Event) => {
        // A playing tab ticks four times a second whether or not anyone can
        // see the pill. Starts and stops are rare and are kept, so the pill is
        // right when the window comes back.
        if (e.type === "timeupdate" && document.visibilityState !== "visible")
          return;
        try {
          const el = e.target as HTMLMediaElement | null;
          if (el && "paused" in el) onMedia(tabId, el, e.type);
        } catch {
          // The frame navigated under the event.
        }
      };
      // Capture: media events do not bubble.
      for (const type of MEDIA_EVENTS)
        listen.call(doc, type, onEvent, { capture: true, signal: stop.signal });
      // Once per document, for whatever was already playing before this ran.
      doc
        .querySelectorAll<HTMLMediaElement>("audio,video")
        .forEach((el) => onMedia(tabId, el, "scan"));
    };

    const tick = () => {
      if (document.visibilityState !== "visible") return;
      try {
        const frames = iframeRefs.current;
        for (const [tabId, seen] of docs) {
          if (frames[tabId]?.contentDocument === seen.doc) continue;
          seen.stop.abort();
          docs.delete(tabId);
          if (cur?.tabId === tabId) cur = null;
          if (started?.ownerDocument === seen.doc) started = null;
        }
        for (const key in frames) {
          const tabId = Number(key);
          if (docs.has(tabId)) continue;
          try {
            const doc = frames[tabId].contentDocument;
            if (doc) attach(tabId, doc);
          } catch {
            // Cross-origin for a moment, or mid-navigation. Next tick.
          }
        }
        // An element taken out of its page is paused by the browser, and that
        // `pause` never reaches the document. Mute and volume changes are not
        // listened for either. One look at one element covers all of them.
        if (cur && !cur.el.isConnected && cur.el.paused) cur = null;
        if (cur || current.current) publish();
      } catch {
        // A frame can navigate or be removed at any point. Next tick.
      }
    };

    const timer = setInterval(tick, SCAN_MS);
    return () => {
      clearInterval(timer);
      for (const seen of docs.values()) seen.stop.abort();
      current.current = null;
    };
  }, [iframeRefs, store]);

  const control = (what: Control) => {
    const el = current.current;
    if (!el) return;
    try {
      if (what === "prev") el.currentTime = 0;
      else if (what === "next") {
        if (Number.isFinite(el.duration)) el.currentTime = el.duration;
      } else if (el.paused || el.ended) void el.play().catch(() => {});
      else el.pause();
    } catch {
      // The frame went away under the click.
    }
  };

  return { media, store, control };
}

// The position, as a stroke that runs the whole outline of the pill and closes
// the loop as the track ends. The one place that draws it, so the only thing a
// tick re-renders. `span` is what the store counts up to: seconds for music,
// 1 for a tab.
//
// The rects are sized in percent, so they follow the pill as it widens with
// nothing measured. A rect's outline starts at its top left and runs
// clockwise; the drawing is flipped top to bottom, so this one starts at the
// bottom left, just past the round end, and runs right under the title first.
// The svg is inset by half the stroke and draws past its own box, which puts
// the stroke's outer edge on the pill's. `rx` is half the pill's height less
// that inset: the attribute for 16px rem, the CSS property for any other,
// and for a site that sets --radius-pill to something squarer. No
// non-scaling-stroke: nothing in here is scaled, so it has nothing to undo.
function Ring({ store, span }: { store: ProgressStore; span: number }) {
  const at = useSyncExternalStore(store.subscribe, store.get);
  const done = span > 0 ? Math.min(1, at / span) : 0;
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-[1.25px] h-[calc(100%_-_2.5px)] w-[calc(100%_-_2.5px)] -scale-y-100 overflow-visible fill-none stroke-[2.5px] [stroke-linecap:round]"
    >
      <rect
        width="100%"
        height="100%"
        rx="14.75"
        pathLength={1}
        className="stroke-(--accent)/20 [rx:calc(min(var(--radius-pill,1rem),1rem)_-_1.25px)]"
      />
      <rect
        width="100%"
        height="100%"
        rx="14.75"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={1 - done}
        className="stroke-(--accent) [rx:calc(min(var(--radius-pill,1rem),1rem)_-_1.25px)] [filter:drop-shadow(0_0_3px_color-mix(in_srgb,var(--accent)_55%,transparent))]"
      />
    </svg>
  );
}

/** A track's cover in a box of the size `className` gives, or the note in the
 * same box: for a tab, for a track with no art, and for art that did not load.
 * The failure is kept by art address, so the next track starts clean. `on` is
 * the at-a-glance "playing": full strength, against dimmed. */
function Cover({
  art,
  on,
  className,
}: {
  art?: string;
  on: boolean;
  className: string;
}) {
  const [bad, setBad] = useState<string>();
  if (!art || art === bad)
    return (
      <span className={`flex shrink-0 items-center justify-center ${className}`}>
        <Music2
          size={14}
          className={`transition-colors duration-200 ${on ? "text-(--accent)" : "text-(--text)"}`}
        />
      </span>
    );
  return (
    <img
      src={artworkUrl(art)}
      alt=""
      draggable={false}
      onError={() => setBad(art)}
      className={`shrink-0 object-cover transition-opacity duration-200 ${on ? "" : "opacity-50"} ${className}`}
    />
  );
}

// A title too long for the pill goes round and round: the text, a gap, the
// text again, moved left by exactly one of those, so the end of a lap is the
// picture the lap began with and nothing jumps back.
//
// How far it moves is the text's own width, which the pill opening and
// closing does not change. The earlier scroll ran to the end of the box and
// back, so it had to be given a new distance on every frame of the controls'
// spring, and stuttered through it. `hold` is that spring's cue: whether the
// title is too long is only asked while the controls are shut, and a moment
// after the box has stopped moving.
function Title({ text, hold }: { text: string; hold: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const still = useReducedMotion();
  // The text's width when it does not fit, 0 when it does.
  const [long, setLong] = useState(0);

  useEffect(() => {
    const el = box.current;
    const first = el?.firstElementChild?.firstElementChild as HTMLElement | null;
    if (!el || !first || hold) return;
    let timer = 0;
    const measure = () => {
      const pad = parseFloat(getComputedStyle(el).paddingLeft) * 2;
      const width = first.offsetWidth;
      setLong(width > el.clientWidth - pad ? width : 0);
    };
    // Both: the text's own width settles when its font arrives, and the box
    // is still widening for a few frames after the controls shut.
    const watch = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(measure, 150);
    });
    watch.observe(el);
    watch.observe(first);
    return () => {
      watch.disconnect();
      clearTimeout(timer);
    };
  }, [hold]);

  useEffect(() => {
    const track = box.current?.firstElementChild as HTMLElement | null;
    const again = track?.lastElementChild as HTMLElement | null;
    if (!long || still || !track || !again) return;
    // element.animate: a transform run by the browser's animation engine, off
    // the main thread, with nothing here rendering while it goes.
    const lap = again.offsetWidth;
    const scroll = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${-lap}px)` }],
      {
        duration: (lap / SCROLL_PX_PER_S) * 1000,
        delay: SCROLL_HOLD_MS,
        iterations: Infinity,
      },
    );
    return () => scroll.cancel();
  }, [long, still]);

  return (
    <span
      ref={box}
      className={`min-w-0 max-w-48 overflow-hidden px-1.5 font-medium whitespace-nowrap max-sm:hidden ${
        long
          ? "[mask-image:linear-gradient(to_right,transparent,black_8px,black_calc(100%_-_8px),transparent)]"
          : ""
      }`}
    >
      <span className="inline-flex">
        <span>{text}</span>
        {long > 0 && (
          <span aria-hidden="true" className="pl-10">
            {text}
          </span>
        )}
      </span>
    </span>
  );
}

function Ctl({
  label,
  onClick,
  expanded,
  ref,
  className = "",
  children,
}: {
  label: string;
  onClick: () => void;
  expanded?: boolean;
  ref?: Ref<HTMLButtonElement>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      onClick={onClick}
      className={`flex size-6 shrink-0 items-center justify-center rounded-chip text-(--bright-text) transition-[background-color,scale] hover:bg-(--bright-text)/10 active:scale-90 ${className}`}
    >
      {children}
    </button>
  );
}

function LyricsUnavailable() {
  return (
    <p className="flex h-full items-center justify-center text-xs text-(--text-muted)">
      Lyrics could not be loaded.
    </p>
  );
}

function LyricsPopout({
  track,
  progress,
  duration,
  button,
  setOpen,
}: {
  track: MusicTrack;
  progress: ProgressStore;
  duration: number;
  /** The lyrics button: a press on it is not a press outside, and focus goes
   * back to it. */
  button: RefObject<HTMLButtonElement | null>;
  setOpen: (open: boolean) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [fontScale, setFontScale] = useState(0.78);

  // Below sm the panel spans the window instead of hanging off the pill. It
  // cannot be `fixed`: the container-query wrapper around the pill is a
  // containing block. So it is pulled left by
  // the pill's own offset from the window's edge, which only a resize moves.
  useLayoutEffect(() => {
    const place = () => {
      const el = panel.current;
      const anchor = el?.parentElement;
      if (el && anchor)
        el.style.setProperty("--pill-x", `${anchor.getBoundingClientRect().left}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, []);

  useEffect(() => {
    // On the app root, not window: the closed shadow root retargets e.target
    // to the host for outside listeners, so every press would count as outside.
    const root = appRoot();
    const onDown = (e: Event) => {
      const at = e.target as Node;
      if (panel.current?.contains(at) || button.current?.contains(at)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    // A press inside a proxied page never reaches this document; the window
    // losing focus to a frame is the only sign of one. Checked a task later,
    // when the frame is the active element, so that leaving for another window
    // does not close the panel.
    const onBlur = () =>
      setTimeout(() => {
        if (deepActiveElement()?.tagName === "IFRAME") setOpen(false);
      }, 0);
    root.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [button, setOpen]);

  return (
    <motion.div
      ref={panel}
      role="dialog"
      aria-label="Lyrics"
      initial={{ opacity: 0, y: -6, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.96, transition: { duration: 0.12 } }}
      transition={SPRING}
      // A height, not a max-height: the lyrics element scrolls itself and
      // fills its parent, which a box sized by its content cannot give it.
      // Dedicated header keeps the size and close buttons clear of scrolled
      // lyric lines instead of floating over them.
      className="absolute left-0 top-full z-10 mt-2 flex h-[min(30rem,72dvh)] w-[22rem] origin-top-left flex-col overflow-hidden rounded-3xl border border-(--border-4) bg-(--bg-base)/95 text-(--text) shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl [--am-lyrics-highlight-color:var(--bright-text)] max-sm:left-[calc(0.5rem_-_var(--pill-x,0px))] max-sm:w-[calc(100vw_-_1rem)]"
    >
      <div className="flex shrink-0 items-center gap-2.5 border-b border-(--border-4) bg-(--bg-1)/60 px-3.5 py-2.5">
        <Cover art={track.artwork} on className="size-7 rounded-md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-(--bright-text) leading-tight">
            {track.title}
          </p>
          <p className="truncate text-[11px] text-(--text-muted) leading-tight mt-0.5">
            {track.artist}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Smaller text"
            title="Smaller text"
            onClick={() => setFontScale((s) => Math.max(0.6, Number((s - 0.08).toFixed(2))))}
            className="flex size-7 items-center justify-center rounded-chip bg-(--bright-text)/10 text-[11px] font-medium text-(--text) transition-colors hover:bg-(--bright-text)/20 hover:text-(--bright-text)"
          >
            A−
          </button>
          <button
            type="button"
            aria-label="Larger text"
            title="Larger text"
            onClick={() => setFontScale((s) => Math.min(1.25, Number((s + 0.08).toFixed(2))))}
            className="flex size-7 items-center justify-center rounded-chip bg-(--bright-text)/10 text-[11px] font-medium text-(--text) transition-colors hover:bg-(--bright-text)/20 hover:text-(--bright-text)"
          >
            A+
          </button>
          <button
            type="button"
            aria-label="Close lyrics"
            title="Close lyrics"
            onClick={() => {
              setOpen(false);
              button.current?.focus();
            }}
            className="flex size-7 items-center justify-center rounded-chip bg-(--bright-text)/10 text-(--text) transition-colors hover:bg-(--bright-text)/20 hover:text-(--bright-text)"
          >
            <X size={14} />
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <Suspense
          fallback={
            <p className="flex h-full items-center justify-center text-xs">
              <span className="shimmer">Loading…</span>
            </p>
          }
        >
          <LyricsPanel
            track={track}
            progressSource={progress}
            duration={duration}
            className="h-full"
            fontScale={fontScale}
            hideControls
            popover
          />
        </Suspense>
      </div>
    </motion.div>
  );
}

export default function MediaPill({ s }: { s: Shell }) {
  const { media, store, control } = useTabMedia(s);
  const music = s.musicState;
  // A tab closed within the last second is still in `media` until the next scan.
  const tab = media && s.tabs.some((t) => t.id === media.tabId) ? media : null;
  const musicOn = music.playing && Boolean(music.current);
  const tabOn = Boolean(tab?.playing);

  // Moved while rendering, not in an effect: an effect would draw the old
  // source for a frame first.
  const [seen, setSeen] = useState<Seen>({
    lead: "music",
    musicOn: false,
    tabOn: false,
  });
  if (seen.musicOn !== musicOn || seen.tabOn !== tabOn)
    setSeen({ lead: leadAfter(seen, musicOn, tabOn), musicOn, tabOn });

  const from = seen.lead === "tab" || !music.current ? tab : null;
  const track = from ? null : music.current;
  const playing = from ? from.playing : music.playing;
  const title = from
    ? from.title || s.tabs.find((t) => t.id === from.tabId)?.title || "Media"
    : track
      ? [track.artist, track.title].filter(Boolean).join(" - ")
      : "";

  const open = () => {
    if (from) s.setActiveId(from.tabId);
    else if (s.musicTabId !== undefined) s.setActiveId(s.musicTabId);
    else s.openTab(SCHEME + "music");
  };

  // Lyrics belong to the music source. Once a tab's media has taken the pill,
  // or the queue is empty, they are closed, not waiting to come back.
  const [lyrics, setLyrics] = useState(false);
  const lyricsButton = useRef<HTMLButtonElement>(null);
  if (lyrics && !track) setLyrics(false);

  // What opens the controls. Each changes on the way in and on the way out
  // and at no other time, and the spring below runs outside React, so opening
  // them costs two renders. `keys` is keyboard focus anywhere in the pill:
  // focus-visible and not plain focus, because a mouse click leaves focus on
  // what it clicked and the pill would stay open after the pointer had gone.
  const shown = Boolean(from || track);
  const [hover, setHover] = useState(false);
  const [keys, setKeys] = useState(false);
  // A pill taken away from under the pointer is sent no leave.
  if (!shown && (hover || keys)) {
    setHover(false);
    setKeys(false);
  }
  // Open under an open lyrics panel too, so the button that closes it is there.
  const controlsOpen = hover || keys || lyrics;
  // Three buttons, or four with lyrics: 24px each, 2px between, 6px before.
  const controlsWidth = track ? 108 : 82;

  return (
    // The lyrics panel hangs from this and not from the pill, which clips.
    <div className="relative flex max-w-full min-w-0">
      <AnimatePresence>
        {shown && (
          <motion.div
            key="pill"
            role="button"
            tabIndex={0}
            aria-label={`${title}. ${from ? "Go to its tab" : "Open music"}`}
            title={title}
            onClick={open}
            onKeyDown={(e) => {
              // The pill's own keys only: Enter on a control inside is that
              // control's.
              if (e.target !== e.currentTarget) return;
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              open();
            }}
            // motion's hover, which a finger does not set off.
            onHoverStart={() => setHover(true)}
            onHoverEnd={() => setHover(false)}
            onFocus={(e) => {
              if (e.target.matches(":focus-visible")) setKeys(true);
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setKeys(false);
            }}
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
            transition={SPRING}
            // Clipped a little outside its edge, not at it: the progress
            // stroke's glow lies out there. Still clipped, because in a window
            // too narrow for the open controls they would run out of the pill.
            className="relative flex h-8 w-fit min-w-32 max-w-full origin-right cursor-pointer items-center overflow-clip rounded-pill bg-(--accent)/15 px-2.5 text-xs text-(--bright-text) outline-none [overflow-clip-margin:6px] focus-visible:bg-(--accent)/25 touch:min-w-0"
          >
            <Cover
              art={track?.artwork}
              on={playing}
              className="mr-1 size-5 rounded-md"
            />
            <Title key={title} text={title} hold={controlsOpen} />
            {/* Closed it is zero wide and clipped, so it takes no clicks; the
                buttons stay in the tab order and keyboard focus opens it. On
                touch there is no hover: the two `touch:` classes outrank the
                width and opacity motion writes inline, so it stays open and
                holds Play/Pause and Lyrics. */}
            <motion.div
              onClick={(e) => e.stopPropagation()}
              initial={false}
              animate={{
                width: controlsOpen ? controlsWidth : 0,
                opacity: controlsOpen ? 1 : 0,
              }}
              transition={SPRING}
              className="flex shrink-0 overflow-hidden touch:w-auto! touch:opacity-100!"
            >
              <div
                className={`flex items-center gap-0.5 pl-1.5 touch:w-auto ${track ? "w-[108px]" : "w-[82px]"}`}
              >
                <Ctl
                  label={from ? "Back to start" : "Previous track"}
                  onClick={from ? () => control("prev") : s.playPrev}
                  className="touch:hidden"
                >
                  <SkipBack size={12} fill="currentColor" />
                </Ctl>
                <Ctl
                  label={playing ? "Pause" : "Play"}
                  onClick={from ? () => control("toggle") : s.togglePlay}
                >
                  {playing ? (
                    <Pause size={12} fill="currentColor" />
                  ) : (
                    <Play size={12} fill="currentColor" />
                  )}
                </Ctl>
                <Ctl
                  label={from ? "Skip to end" : "Next track"}
                  onClick={from ? () => control("next") : s.playNext}
                  className="touch:hidden"
                >
                  <SkipForward size={12} fill="currentColor" />
                </Ctl>
                {track && (
                  <Ctl
                    ref={lyricsButton}
                    label="Lyrics"
                    expanded={lyrics}
                    onClick={() => setLyrics((o) => !o)}
                    className={lyrics ? "bg-(--bright-text)/10" : ""}
                  >
                    {/* Not filled like the others: its strokes are open
                        paths, and a fill turns them into a blot. */}
                    <MicVocal size={12} strokeWidth={2.5} />
                  </Ctl>
                )}
              </div>
            </motion.div>
            <Ring
              store={from ? store : s.progressStore}
              span={from ? 1 : music.duration}
            />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {lyrics && track && (
          <LyricsPopout
            key="lyrics"
            track={track}
            progress={s.progressStore}
            duration={music.duration}
            button={lyricsButton}
            setOpen={setLyrics}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
