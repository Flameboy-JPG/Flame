import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { readJson, writeJson } from "../lib/storage";
import { onSettingsChange, readSettings } from "../lib/settings";
import { binSpectrum, clearSpectrumReader, setSpectrumReader, type SpectrumReader } from "../lib/spectrum";

export const EQ_FREQUENCIES = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000, 20000];
export const EQ_LABELS = ["25", "40", "63", "100", "160", "250", "400", "630", "1K", "1.6K", "2.5K", "4K", "6.3K", "10K", "16K", "20K"];
const BAND_COUNT = EQ_FREQUENCIES.length;

export interface EqPreset {
  name: string;
  gains: number[];
}

export const EQ_PRESETS: Record<string, EqPreset> = {
  flat:           { name: "Flat",           gains: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0] },
  bass_boost:     { name: "Bass Boost",     gains: [6,5,4.5,4,3,2,1,0.5,0,0,0,0,0,0,0,0] },
  bass_reducer:   { name: "Bass Reducer",   gains: [-6,-5,-4,-3,-2,-1,0,0,0,0,0,0,0,0,0,0] },
  treble_boost:   { name: "Treble Boost",   gains: [0,0,0,0,0,0,0,0,0,1,2,3,4,5,5.5,6] },
  treble_reducer: { name: "Treble Reducer", gains: [0,0,0,0,0,0,0,0,0,-1,-2,-3,-4,-5,-5.5,-6] },
  vocal_boost:    { name: "Vocal Boost",    gains: [-2,-1,0,0,1,2,3,4,4,3,2,1,0,0,-1,-2] },
  loudness:       { name: "Loudness",       gains: [5,4,3,1,0,-1,-1,0,0,1,2,3,4,4.5,4,3] },
  rock:           { name: "Rock",           gains: [4,3.5,3,2,-1,-2,-1,1,2,3,3.5,4,4,3,2,1] },
  pop:            { name: "Pop",            gains: [-1,0,1,2,3,3,2,1,0,1,2,2,2,2,1,0] },
  classical:      { name: "Classical",      gains: [3,2,1,0,0,0,0,0,0,0,0,1,2,3,3,2] },
  jazz:           { name: "Jazz",           gains: [3,2,1,1,-1,-1,0,1,2,2,2,2,2,2,2,2] },
  electronic:     { name: "Electronic",     gains: [4,3.5,3,1,0,-1,0,1,2,3,3,2,2,3,4,3.5] },
  hip_hop:        { name: "Hip-Hop",        gains: [5,4.5,4,3,1,0,0,1,1,1,1,1,1,2,2,2] },
  r_and_b:        { name: "R&B",            gains: [3,5,4,2,1,0,1,1,1,1,2,2,2,1,1,1] },
  acoustic:       { name: "Acoustic",       gains: [3,2,1,1,2,2,1,0,0,1,1,2,3,3,2,1] },
  podcast:        { name: "Podcast",        gains: [-3,-2,-1,0,1,2,3,4,4,3,2,1,0,-1,-2,-3] },
};

const EQ_STORAGE_KEY = "cherri_eq_v1";

function loadStoredEq(): { enabled: boolean; gains: number[]; preset: string } {
  const v = readJson<{ enabled: boolean; gains: number[]; preset: string } | null>(EQ_STORAGE_KEY, null);
  if (v && Array.isArray(v.gains) && v.gains.length === BAND_COUNT) return v;
  return { enabled: false, gains: new Array(BAND_COUNT).fill(0), preset: "flat" };
}

/** Same-document counterpart to the `storage` event, which by design only
 * fires in *other* documents on the origin. The music page is a route in the
 * shell, not an iframe, so the sliders and the filter graph are two hooks in
 * one document and `storage` never reaches the second one. */
const EQ_CHANGE_EVENT = "cherri:eq-change";

/** How many playback-host copies of the hook are mounted. The UI copy uses
 * this to avoid building a second graph on an element that never plays:
 * browsers cap concurrent AudioContexts, and once that cap is hit
 * `new AudioContext()` throws and the equalizer stops working for the rest of
 * the session. Module scope is enough because the player and the music page
 * are the same document. */
let hostGraphCount = 0;

function saveEq(enabled: boolean, gains: number[], preset: string) {
  writeJson(EQ_STORAGE_KEY, { enabled, gains, preset });
  window.dispatchEvent(new CustomEvent(EQ_CHANGE_EVENT));
}

export interface EqualizerState {
  enabled: boolean;
  gains: number[];
  preset: string;
  setEnabled: (on: boolean) => void;
  setGain: (band: number, db: number) => void;
  applyPreset: (key: string) => void;
  reset: () => void;
  isReady: boolean;
}

/**
 * @param audioRef the element that actually produces sound.
 * @param controlsUi false for the copy running on the playback host. The host
 *   has no equalizer UI — it exists purely so the filter graph is attached to
 *   the element that is really playing — so it only ever *reads* the stored
 *   settings, and picks up changes the UI copy makes via the `storage` event.
 */
export function useEqualizer(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  controlsUi = true,
): EqualizerState {
  const stored = useRef(loadStoredEq());
  const [enabled, setEnabledState] = useState(stored.current.enabled);
  const [gains, setGainsState] = useState<number[]>(stored.current.gains);
  const [preset, setPreset] = useState(stored.current.preset);
  const [isReady, setIsReady] = useState(false);

  // The sliders live on the music page and the filter graph lives on whatever
  // owns the <audio> element. Today the music page is a route in the shell, so
  // both are in one document and the in-document event is what carries the
  // change; `storage` is kept alongside it so this still works if the player
  // is ever split into a separate document again.
  useEffect(() => {
    if (controlsUi) return;
    const sync = () => {
      const next = loadStoredEq();
      setEnabledState(next.enabled);
      setGainsState(next.gains);
      setPreset(next.preset);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== EQ_STORAGE_KEY) return;
      sync();
    };
    window.addEventListener(EQ_CHANGE_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EQ_CHANGE_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, [controlsUi]);

  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const preampRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const readerRef = useRef<SpectrumReader | null>(null);

  
  // Source, preamp and the analyser, with the preamp going straight out. The
  // spectrum setting needs only this much; the filters are spliced in by
  // addFilters when the equalizer is switched on.
  const buildBase = useCallback((ctx: AudioContext, audio: HTMLAudioElement) => {
    ctxRef.current = ctx;
    const source = ctx.createMediaElementSource(audio);
    sourceRef.current = source;

    const preamp = ctx.createGain();
    preamp.gain.value = 1.0;
    preampRef.current = preamp;
    source.connect(preamp);
    preamp.connect(ctx.destination);

    // For the bars behind the shell's player widget. A branch off the end
    // of the chain and not a link in it, so the sound never passes through
    // it; it does its transform only when the widget asks for a frame.
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.8;
    preamp.connect(analyser);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    analyserRef.current = analyser;
    readerRef.current = (out) => {
      analyser.getByteFrequencyData(bins);
      return binSpectrum(bins, out);
    };
  }, []);

  const addFilters = useCallback(() => {
    const ctx = ctxRef.current;
    const preamp = preampRef.current;
    const analyser = analyserRef.current;
    if (!ctx || !preamp || !analyser || filtersRef.current.length) return;
    // Gains stay at the node default (flat) here; the effect below applies
    // the real curve once isReady flips, and only while the EQ is enabled.
    const filters = EQ_FREQUENCIES.map((freq, i) => {
      const f = ctx.createBiquadFilter();
      f.type = i === 0 ? "lowshelf" : i === BAND_COUNT - 1 ? "highshelf" : "peaking";
      f.frequency.value = freq;
      f.Q.value = 1.4;
      return f;
    });
    filtersRef.current = filters;
    preamp.disconnect();
    filters.reduce((prev, curr) => { prev.connect(curr); return curr; }, preamp as unknown as AudioNode);
    const last = filters[filters.length - 1];
    last.connect(ctx.destination);
    last.connect(analyser);
  }, []);

  const initGraph = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (ctxRef.current) {
      // Built earlier for the spectrum alone.
      addFilters();
      return;
    }
    // The UI copy's element never plays while a host copy owns playback, so
    // building a graph on it would just burn one of the browser's limited
    // AudioContexts.
    if (controlsUi && hostGraphCount > 0) return;

    try {
      // "playback" trades a few ms of latency for a much larger output buffer.
      // The default "interactive" one underruns (audible stutter) as soon as the
      // main thread is busy, which is the normal state of this app on a
      // low-end Chromebook. Nothing here needs to react to input in real time.
      const ctx = new AudioContext({ latencyHint: "playback" });
      // createMediaElementSource below reroutes the element through this
      // context for good, so a context left suspended (autoplay policy) would
      // silence a track that is already playing. Every caller is downstream of
      // the user switching the EQ on, so this is allowed to start.
      ctx.resume().catch(() => {});
      buildBase(ctx, audio);
      addFilters();
      setIsReady(true);
    } catch (e) {
      console.warn("[EQ] Failed to initialize Web Audio graph:", e);
    }
  }, [audioRef, controlsUi, buildBase, addFilters]);

  // The spectrum setting's graph, built the first time a track plays with it
  // on. Nobody switched anything on in this gesture, so unlike initGraph this
  // waits for the context to be running before taking the element: routing it
  // into a context the browser keeps suspended would silence the track.
  const alive = useRef(true);
  const starting = useRef(false);
  const initSpectrumGraph = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || ctxRef.current || starting.current) return;
    starting.current = true;
    try {
      const ctx = new AudioContext({ latencyHint: "playback" });
      await ctx.resume().catch(() => {});
      if (ctx.state !== "running" || ctxRef.current || !alive.current) {
        void ctx.close().catch(() => {});
        return;
      }
      buildBase(ctx, audio);
      setIsReady(true);
    } catch (e) {
      console.warn("[EQ] Failed to initialize the spectrum graph:", e);
    } finally {
      starting.current = false;
    }
  }, [audioRef, buildBase]);

  // Accurate bars are a setting of their own, whether or not the equalizer is
  // on: with it off they are the idle movement even over a built graph.
  const [accurate, setAccurate] = useState(() => readSettings().accurateSpectrum);
  useEffect(() => onSettingsChange((next) => setAccurate(next.accurateSpectrum)), []);

  useEffect(() => {
    const reader = readerRef.current;
    if (!isReady || !accurate || !reader) return;
    setSpectrumReader(reader);
    return () => clearSpectrumReader(reader);
  }, [isReady, accurate]);

  // Only the player that owns playback, and only on Fern: the bars are drawn
  // in Fern's shell alone. Not for reduced motion, where the bars stand still.
  useEffect(() => {
    if (!__FERN__ || controlsUi || !accurate) return;
    const audio = audioRef.current;
    if (!audio) return;
    const start = () => {
      if (audio.paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      void initSpectrumGraph();
    };
    start();
    audio.addEventListener("playing", start);
    return () => audio.removeEventListener("playing", start);
  }, [accurate, controlsUi, audioRef, initSpectrumGraph]);

  // Registered in a layout effect so the count is up to date before the UI
  // copy's init effect runs and checks it.
  useLayoutEffect(() => {
    if (controlsUi) return;
    hostGraphCount++;
    return () => {
      hostGraphCount--;
    };
  }, [controlsUi]);

  
  // The graph is built the first time the EQ is switched on (or on boot when it
  // was left on), not at startup. Routing an <audio> element through Web Audio
  // for the whole session, EQ on or off, costs audio-thread time and playback
  // latency for every user who never opens the equalizer. Once built it stays:
  // createMediaElementSource cannot be undone on an element.
  useEffect(() => {
    if (!enabled) return;
    // The UI copy never builds a graph while a host copy exists (initGraph bails
    // out), and its audioRef is never assigned then, so the poll below would
    // tick forever waiting for an element that will not arrive.
    if (controlsUi && hostGraphCount > 0) return;
    const audio = audioRef.current;
    if (audio) {
      initGraph();
      return;
    }
    // A standalone Music page creates its <audio> in an effect declared after
    // this one, so it shows up on the next tick. Bounded in case it never does.
    let tries = 0;
    const interval = setInterval(() => {
      if (audioRef.current) {
        clearInterval(interval);
        initGraph();
      } else if (++tries >= 25) {
        clearInterval(interval);
      }
    }, 200);
    return () => clearInterval(interval);
  }, [enabled, controlsUi, audioRef, initGraph]);

  /**
   * Tear the graph down when the host unmounts.
   *
   * Music.tsx is a lazy route, so it mounts a fresh <audio> element and a fresh
   * AudioContext on every visit. Without this, each visit stranded a context
   * plus its filter/gain nodes; browsers cap concurrent contexts, and
   * once that cap is hit `new AudioContext()` throws into initGraph's catch and
   * the equalizer silently stops working for the rest of the session.
   */
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const ctx = ctxRef.current;
      sourceRef.current?.disconnect();
      preampRef.current?.disconnect();
      filtersRef.current.forEach((f) => f.disconnect());
      analyserRef.current?.disconnect();
      if (readerRef.current) clearSpectrumReader(readerRef.current);
      analyserRef.current = null;
      readerRef.current = null;

      sourceRef.current = null;
      preampRef.current = null;
      filtersRef.current = [];
      ctxRef.current = null;

      // close() rejects if the context is already closed; nothing to recover.
      if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
      setIsReady(false);
    };
  }, []);

  
  useEffect(() => {
    filtersRef.current.forEach((f, i) => {
      f.gain.value = enabled ? (gains[i] ?? 0) : 0;
    });
  }, [gains, enabled, isReady]);

  
  // createMediaElementSource permanently routes the element through the graph,
  // so a suspended context means silence, not just a missing equalizer. The
  // once-only gesture listeners cover the initial autoplay block; the `play`
  // listener covers a context the browser suspended later (backgrounded tab,
  // audio focus loss), which the gesture listeners would already have spent.
  useEffect(() => {
    if (!isReady) return;
    const resume = () => {
      ctxRef.current?.resume().catch(() => {});
    };
    document.addEventListener("click", resume, { once: true });
    document.addEventListener("keydown", resume, { once: true });
    const audio = audioRef.current;
    audio?.addEventListener("play", resume);
    return () => {
      document.removeEventListener("click", resume);
      document.removeEventListener("keydown", resume);
      audio?.removeEventListener("play", resume);
    };
  }, [audioRef, isReady]);

  const setEnabled = useCallback((on: boolean) => {
    setEnabledState(on);
    saveEq(on, gains, preset);
    
    ctxRef.current?.resume().catch(() => {});
  }, [gains, preset]);

  const setGain = useCallback((band: number, db: number) => {
    setGainsState((prev) => {
      const next = [...prev];
      next[band] = db;
      saveEq(enabled, next, "custom");
      return next;
    });
    setPreset("custom");
  }, [enabled]);

  const applyPreset = useCallback((key: string) => {
    const p = EQ_PRESETS[key];
    if (!p) return;
    setGainsState(p.gains);
    setPreset(key);
    saveEq(enabled, p.gains, key);
  }, [enabled]);

  const reset = useCallback(() => {
    const flat = new Array(BAND_COUNT).fill(0);
    setGainsState(flat);
    setPreset("flat");
    saveEq(enabled, flat, "flat");
  }, [enabled]);

  return {
    enabled,
    gains,
    preset,
    setEnabled,
    setGain,
    applyPreset,
    reset,
    isReady,
  };
}
