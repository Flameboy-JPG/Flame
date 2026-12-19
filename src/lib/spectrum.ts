// The bars behind the shell's player widget. Whatever is playing hands in a
// reader (the equalizer's graph, when there is one); the widget asks for a
// frame and never knows where it came from.

/** Fills `out` with one level per bar, 0 to 255. False when it has nothing. */
export type SpectrumReader = (out: Uint8Array) => boolean;

let reader: SpectrumReader | null = null;

export function setSpectrumReader(next: SpectrumReader): void {
  reader = next;
}

/** Takes `gone` off, unless another graph has registered since. */
export function clearSpectrumReader(gone: SpectrumReader): void {
  if (reader === gone) reader = null;
}

/**
 * Folds an analyser's bins into `out.length` bars. The bars are spread on a
 * curve, because music keeps most of its energy in the lowest bins and an even
 * split leaves the right half of the row flat; the top quarter of the bins is
 * left out for the same reason. False when every bin is silent: a paused
 * track, or an element the browser will not let the graph hear.
 */
export function binSpectrum(bins: Uint8Array, out: Uint8Array): boolean {
  const usable = Math.max(1, Math.floor(bins.length * 0.75));
  const n = out.length;
  let heard = false;
  for (let i = 0; i < n; i++) {
    const from = Math.min(usable - 1, Math.floor(usable * (i / n) ** 1.6));
    const to = Math.min(usable, Math.max(from + 1, Math.floor(usable * ((i + 1) / n) ** 1.6)));
    let peak = 0;
    for (let b = from; b < to; b++) if (bins[b] > peak) peak = bins[b];
    out[i] = peak;
    if (peak > 0) heard = true;
  }
  return heard;
}

/**
 * Bars for a track nothing is listening to: the equalizer has never been
 * switched on, so the audio does not pass through a graph that could be read.
 * Movement that looks like music at time `t` (seconds), louder on the left as
 * a real spectrum is. It does not follow the track.
 */
export function idleSpectrum(out: Uint8Array, t: number): void {
  const n = out.length;
  const beat = (0.55 + 0.45 * Math.abs(Math.sin(t * 3.1))) ** 2;
  for (let i = 0; i < n; i++) {
    const at = i / n;
    const fast = 0.5 + 0.5 * Math.sin(t * (2.1 + ((i * 7) % 5) * 0.9) + i * 1.7);
    const slow = 0.5 + 0.5 * Math.sin(t * 0.9 + i * 0.35);
    const level = (1 - 0.55 * at) * (0.25 + 0.75 * fast * slow) * (at < 0.3 ? beat : 1);
    out[i] = Math.round(255 * Math.min(1, Math.max(0, level)));
  }
}

/** One frame for the widget: what is playing if it can be heard, or the idle movement. */
export function readSpectrum(out: Uint8Array, t: number): void {
  if (!reader || !reader(out)) idleSpectrum(out, t);
}
