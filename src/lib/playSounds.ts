// A game's small noises, synthesized so there's nothing to download and nobody else's audio
// to ship. One shared context: browsers cap how many a page may open.

export type SoundName = "dice" | "buy" | "pay" | "earn" | "build" | "card" | "bid" | "turn" | "win" | "lose";

const MUTE_KEY = "play_muted";
const VOLUME = 0.18;

export function soundOn(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) !== "1";
  } catch {
    return true;
  }
}

export function setSoundOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(MUTE_KEY);
    else localStorage.setItem(MUTE_KEY, "1");
  } catch {
    // Blocked storage only means the choice lasts this visit's clicks.
  }
}

/** The parts of a view that make a noise when they change. */
export type SoundState = {
  rolls: number;
  turn: number;
  cash: number[];
  owner: number[];
  built: number[];
  log: string[];
  auction: { high: number } | null;
};

/** What changed for this seat between two views, as the noises it should make. */
export function soundsFor(prev: SoundState, next: SoundState, me: number | null): SoundName[] {
  const out: SoundName[] = [];
  if (next.rolls > prev.rolls) out.push("dice");
  if (next.log.at(-1) !== prev.log.at(-1) && next.log.at(-1)?.includes(" drew: ")) out.push("card");
  if ((next.auction?.high ?? 0) > (prev.auction?.high ?? 0)) out.push("bid");
  if (me === null) return out;
  const bought = next.owner.some((o, sq) => o === me && prev.owner[sq] !== me);
  const builtMore = next.built.some((b, sq) => next.owner[sq] === me && b > prev.built[sq]);
  if (bought) out.push("buy");
  else if (builtMore) out.push("build");
  else if (next.cash[me] < prev.cash[me]) out.push("pay");
  else if (next.cash[me] > prev.cash[me]) out.push("earn");
  if (next.turn === me && prev.turn !== me) out.push("turn");
  return out;
}

let audio: AudioContext | null = null;

function context(): AudioContext | null {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    // Still suspended means no click yet, and a sound queued now would all play at once later.
    return audio.state === "running" ? audio : null;
  } catch {
    return null;
  }
}

function note(ctx: AudioContext, freq: number, at: number, length: number, type: OscillatorType = "sine", level = 1): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const start = ctx.currentTime + at;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(VOLUME * level, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + length);
}

function tick(ctx: AudioContext, at: number, level: number): void {
  const frames = Math.floor(ctx.sampleRate * 0.03);
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
  const source = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  source.buffer = buffer;
  filter.type = "bandpass";
  filter.frequency.value = 2400;
  gain.gain.value = VOLUME * 2 * level;
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(ctx.currentTime + at);
}

const RECIPES: Record<SoundName, (ctx: AudioContext) => void> = {
  dice: (ctx) => [0, 0.09, 0.2, 0.34, 0.5, 0.63].forEach((at, i) => tick(ctx, at, 1 - i * 0.12)),
  buy: (ctx) => [523, 659, 784].forEach((f, i) => note(ctx, f, i * 0.07, 0.16, "triangle")),
  pay: (ctx) => [392, 311].forEach((f, i) => note(ctx, f, i * 0.08, 0.16, "triangle", 0.8)),
  earn: (ctx) => [880, 1175].forEach((f, i) => note(ctx, f, i * 0.06, 0.14, "sine", 0.8)),
  build: (ctx) => [330, 494].forEach((f, i) => note(ctx, f, i * 0.09, 0.12, "square", 0.45)),
  card: (ctx) => [659, 988].forEach((f, i) => note(ctx, f, i * 0.1, 0.22)),
  bid: (ctx) => note(ctx, 740, 0, 0.1, "triangle"),
  turn: (ctx) => [587, 880].forEach((f, i) => note(ctx, f, i * 0.12, 0.3, "sine", 0.9)),
  win: (ctx) => [523, 659, 784, 1047, 1319].forEach((f, i) => note(ctx, f, i * 0.11, 0.32, "triangle")),
  lose: (ctx) => [392, 349, 294].forEach((f, i) => note(ctx, f, i * 0.16, 0.34, "triangle", 0.7)),
};

export function playSound(name: SoundName): void {
  if (document.hidden || !soundOn()) return;
  const ctx = context();
  if (ctx) RECIPES[name](ctx);
}
