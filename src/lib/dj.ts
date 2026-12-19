// The DJ: segments of songs from the listener's taste, each introduced by a
// line the model writes, shown as a caption as the set's first song starts.
// No voice: the browser's own speech sounded robotic. Which set comes next is
// djPlan.ts; this fetches its songs and line. The player (App.tsx) drives it.

import { planSegment, segmentTracks, templateLine, type DjSegment, type DjSession } from "./djPlan";
import type { MusicTrack } from "./music";
import { fetchRadio } from "./radio";
import { authHeaders } from "./session";
import { artistKey, getTaste, readLocalLibrary, trackKey } from "./taste";

export interface DjRun extends DjSession {
  played: Set<string>;
  spotlit: Set<string>;
  /** Only the first line of a session greets the listener. */
  spoken: boolean;
  /** The song before the set, for the line's "just played". */
  prev: MusicTrack | null;
  /** Lines waiting for the first song of their set to start, by track id. */
  lines: Map<number, string>;
}

/** A session that starts from whatever is playing, which is then not picked
 * again as the first song. */
export function newDjRun(playing: MusicTrack | null): DjRun {
  return {
    step: 0,
    last: null,
    played: new Set(playing ? [trackKey(playing)] : []),
    spotlit: new Set(),
    spoken: false,
    prev: playing,
    lines: new Map(),
  };
}

// Past this the template is shown instead: the first set waits on its line
// before anything plays.
// Over the server's own limit (DJ_TIMEOUT_MS in server/routes/aiMusic.ts),
// so every line the server counts arrives.
const LINE_TIMEOUT_MS = 8000;
// The route 400s a longer title or artist.
const LINE_FIELD_MAX = 200;

async function lineFor(seg: DjSegment, tracks: MusicTrack[], run: DjRun): Promise<string> {
  const first = !run.spoken;
  run.spoken = true;
  const hour = new Date().getHours();
  const song = (t: MusicTrack) => ({
    title: t.title.slice(0, LINE_FIELD_MAX),
    artist: t.artist.slice(0, LINE_FIELD_MAX),
  });
  try {
    const res = await fetch("/api/ai/music/dj", {
      method: "POST",
      headers: authHeaders(true),
      signal: AbortSignal.timeout(LINE_TIMEOUT_MS),
      body: JSON.stringify({
        segment: { kind: seg.kind, artist: seg.artist },
        tracks: tracks.slice(0, 5).map(song),
        prev: run.prev ? song(run.prev) : undefined,
        localHour: hour,
        first,
      }),
    });
    if (res.ok) {
      const { text } = (await res.json()) as { text?: unknown };
      if (typeof text === "string" && text.trim()) return text.trim();
    }
  } catch {
    // Timed out or offline: the template below.
  }
  // Rate limited, the model down, or an older server: the DJ never goes quiet.
  return templateLine(seg, tracks, first, hour);
}

/** The next set (marked auto) and its line, or null when there is nothing to
 * build one from. Moves `run` on: what it picked is not picked again. */
export async function nextDjSet(run: DjRun): Promise<{ tracks: MusicTrack[]; line: string } | null> {
  const lib = { taste: await getTaste(), ...readLocalLibrary() };
  // A radio set can come back empty (the radio down, everything already
  // played): the next kind is tried instead, a few times.
  for (let tries = 0; tries < 3; tries++) {
    const seg = planSegment(lib, run);
    if (!seg) return null;
    run.step = seg.step + 1;
    run.last = seg.kind;
    const tracks =
      "tracks" in seg.source
        ? seg.source.tracks
        : segmentTracks((await fetchRadio(seg.source.radio)) ?? [], seg.count, run.played);
    if (tracks.length === 0) continue;
    for (const t of tracks) run.played.add(trackKey(t));
    if (seg.artist) run.spotlit.add(artistKey(seg.artist));
    const line = await lineFor(seg, tracks, run);
    run.prev = tracks[tracks.length - 1];
    return { tracks: tracks.map((t) => ({ ...t, auto: true })), line };
  }
  return null;
}
