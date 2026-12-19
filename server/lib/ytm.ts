// YouTube Music as a search + audio source, reached only through an Invidious
// instance.
//
// This replaces the old `youtube` source, which went through yt-search (scraped
// watch pages, no album/ISRC metadata, and full of covers/sped-up reuploads)
// and then handed the player a raw googlevideo URL. Those URLs are IP- and
// session-bound, expire in minutes, and 403 the moment the player seeks past
// whatever the initial range covered.
//
// Nothing here talks to YouTube itself. YouTube refused this box's innertube
// searches by the hundred an hour (2026-09-29) and bot-checks its downloads,
// while the instance is not rate-limited, so searches, song radios and
// downloads all go to the instance. yt-dlp pulls the audio down once through
// it and it is served off disk, so seeking is a plain local range request that
// can't expire mid-play.

import { promises as fsp, constants as fsConstants } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import type { FileSink } from "bun";
import { ConcurrencyGate } from "./concurrencyGate";
import { r2Get, r2Has, r2PutFile } from "./r2";
import { envCount, HitCounter } from "./hitCounter";
import type { ClientTrack } from "./tidal";
import { LruCache } from "./userCache";

// Local dev has no .env entry for this and nothing else to ask, so it uses the
// instance prod uses rather than having no music at all. Read per call, not at
// load: another test file may import this module first.
const DEFAULT_INSTANCE = "yt.blobfox.org";
const invidiousHost = () => process.env.YTM_INVIDIOUS_INSTANCE || DEFAULT_INSTANCE;

/** Invidious is off by default (2026-11-28: yt.blobfox.org went down and audio
 * moved to Tidal). Opt back in with YTM_INVIDIOUS_ENABLED=1; an object so
 * tests can flip it without touching process.env. */
export const invidiousEnabled = { value: process.env.YTM_INVIDIOUS_ENABLED === "1" };

const SEARCH_TIMEOUT_MS = Number(process.env.YTM_SEARCH_TIMEOUT_MS) || 6000;
// The instance builds a mix from a watch page on every ask, 5 to 7 s cold
// (2026-10-31), so the search timeout would cut most of them off.
const MIX_TIMEOUT_MS = 10_000;
const MIX_TRIES = 3;

export interface YtmTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number | null;
  thumb: string;
}

async function invidiousGet<T>(apiPath: string, timeoutMs: number): Promise<T> {
  if (!invidiousEnabled.value) {
    throw new Error("Invidious is disabled");
  }
  const response = await fetch(`https://${invidiousHost()}${apiPath}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`invidious ${apiPath.split("?")[0]} HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

interface InvidiousVideo {
  type?: string;
  videoId?: string;
  title?: string;
  author?: string;
  authorVerified?: boolean;
  lengthSeconds?: number;
  liveNow?: boolean;
  published?: number;
}

// Most searches are the same few browse-row queries for every visitor, so a
// successful one is kept for half an hour. A failure is not kept: the next ask
// tries again.
const searchCache = new LruCache<YtmTrack[]>("ytmSearch", 2000, 30 * 60_000, Date.now, false);
const searchInFlight = new Map<string, Promise<YtmTrack[]>>();

export async function ytmSearch(
  query: string,
  limit: number,
): Promise<YtmTrack[]> {
  const q = query.trim();
  if (!q) return [];
  const key = `${q.toLowerCase()}|${limit}`;
  const hit = searchCache.get(key);
  if (hit) return hit;
  const running = searchInFlight.get(key);
  if (running) return running;
  const job = invidiousSearch(q, limit).then((tracks) => {
    searchCache.set(key, tracks);
    return tracks;
  });
  searchInFlight.set(key, job);
  job.catch(() => {}).finally(() => searchInFlight.delete(key));
  return job;
}

// YouTube's search shows no upload date for the songs a "- Topic" channel
// generates from a label's delivery, and Invidious stamps such a row with the
// time it answered. That upload is the catalogue's own audio, the one YT Music
// plays, titled with the song alone. Checked 2026-10-31: an undated row was a
// Topic upload on 164 of 165 rows, and the one miss was a dated Topic upload.
const UNDATED_WINDOW_S = 600;
const isTopicUpload = (row: InvidiousVideo) =>
  row.published !== undefined && Math.abs(Date.now() / 1000 - row.published) < UNDATED_WINDOW_S;

/** Invidious searches YouTube, not YouTube Music: music videos with intros,
 * lyric-channel reuploads, 8D and sped-up edits and hours-long "playlist"
 * compilations rank alongside the album track. So each query is asked twice
 * and the answers taken in turns: once for the catalogue (CATALOGUE below), and
 * once as is, for songs that are only uploads. One upload per song is kept,
 * audio before video and the artist's own channel before a reupload; a
 * reupload counts only when its title names the artist, so a channel name is
 * never shown as the artist. Live streams are dropped: latest_version hangs on
 * them until the download times out. */
const NOT_A_SONG = /\b(mix|mixtape|playlist|compilation|full album|non-?stop|hours?|hrs?|megamix)\b/i;
const MUSIC_VIDEO = /\b(official (music )?video|music video|video oficial|video clip|official mv|m\/v)\b/i;
const SONG_MIN_S = 45;
const SONG_MAX_S = 10 * 60;
// Every Topic upload's description carries "Auto-generated by YouTube.", so
// asking for the phrase makes YouTube's search one of YT Music's catalogue.
// Checked 2026-10-31 on 12 songs: its top row was the upload innertube's songs
// search had returned for 11, and another Topic upload of the same recording
// for the twelfth, where the plain search had the song's Topic upload for 4 of
// 10 and "artist title audio" lost mangodxwns' SHOT//GUN! altogether.
const CATALOGUE = ' "auto-generated by youtube"';
async function invidiousSearch(q: string, limit: number, suffixes = [CATALOGUE, ""]): Promise<YtmTrack[]> {
  const answers = await Promise.allSettled(
    suffixes.map((suffix) =>
      invidiousGet<InvidiousVideo[]>(
        `/api/v1/search?type=video&q=${encodeURIComponent(`${q}${suffix}`)}`,
        SEARCH_TIMEOUT_MS,
      ),
    ),
  );
  const failed = answers.find((a) => a.status === "rejected");
  if (failed && answers.every((a) => a.status === "rejected")) throw failed.reason;
  const lists = answers.map((a) => (a.status === "fulfilled" && Array.isArray(a.value) ? a.value : []));
  const rows: InvidiousVideo[] = [];
  for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++)
    for (const list of lists) if (list[i]) rows.push(list[i]);

  const seen = new Set<string>();
  const ranked: [number, Upload][] = [];
  for (const row of rows) {
    if (row.type !== "video" || !row.videoId || !row.title || row.liveNow || seen.has(row.videoId)) continue;
    seen.add(row.videoId);
    const length = row.lengthSeconds ?? 0;
    if (length < SONG_MIN_S || length > SONG_MAX_S || NOT_A_SONG.test(row.title)) continue;
    const topic = isTopicUpload(row);
    // A Topic upload's title is the catalogue's, "(Video Version)" and all, so
    // none of it is an upload tag to strip.
    const video = topic
      ? { artist: channelArtist(row.author ?? ""), title: row.title.trim(), fromChannel: true, named: false }
      : splitVideoTitle(row.title, row.author ?? "");
    const track = {
      id: row.videoId,
      title: video.title,
      artist: video.artist,
      album: "",
      duration: length,
      thumb: `https://i.ytimg.com/vi/${row.videoId}/mqdefault.jpg`,
    };
    // A "- Topic" channel is generated by YouTube from the label's delivery,
    // so its name is the artist even though it is never marked verified.
    const own =
      video.fromChannel && (video.named || topic || row.authorVerified || / - Topic$/.test(row.author ?? ""));
    // A bare title from an unverified channel would show the channel as the artist.
    if (!own && !video.named) continue;
    // So would one from a channel the search did not name: a TV show's
    // performance ("The Weeknd Performs “Blinding Lights”", MTV's).
    if (!video.named && !topic && !/ - Topic$/.test(row.author ?? "") && !compact(q).includes(compact(video.artist)))
      continue;
    // Music videos carry intros and skits, so any audio upload of the song
    // beats one, and among each kind the artist's own upload beats a reupload.
    ranked.push([(MUSIC_VIDEO.test(row.title) ? 2 : 0) + (own ? 0 : 1), { track, topic }]);
  }
  ranked.sort((a, b) => a[0] - b[0]);
  return tidy(ranked.map(([, u]) => u), q).slice(0, limit);
}

const norm = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}|['’]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const compact = (s: string) => norm(s).replace(/ /g, "");

const ARTIST_SPLIT = /\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i;

/** The artist a channel's name stands for: "Drake - Topic", "TaylorSwiftVEVO",
 * "Queen Official", "Official Arctic Monkeys", "mangodxwns™", "Wisp Music". A
 * trailing "!" stays: it is part of real names ("Wham!"), and artist matching
 * ignores punctuation anyway. A trailing " Music" goes: one act's uploads came
 * back as both "Wisp" and "Wisp Music", which the per-artist caps counted as
 * two artists, so a mix played Wisp four times in twelve. */
function channelArtist(channel: string): string {
  return channel
    .replace(/ - Topic$/, "")
    .replace(/[™®]+$/, "")
    .replace(/^Official\s+|\s+Official$|VEVO$/gi, "")
    .replace(/(\S)\s+Music$/i, "$1")
    .trim();
}

/** "Queen Official", "Official Arctic Monkeys", "TaylorSwiftVEVO" and
 * "Drake - Topic" are all the artist's own channel. */
function channelIsArtist(channel: string, artist: string): boolean {
  const c = compact(channel.replace(/ - Topic$/, ""));
  return artist
    .split(ARTIST_SPLIT)
    .map(compact)
    .some((a) => a !== "" && (c === a || c === `${a}vevo` || c === `official${a}` || c === `${a}official`));
}

// Tags that describe the upload, not the song: bracketed anywhere, or bare at
// the end ("Creep HQ", "Numb Lyrics", "... / FLAC").
const UPLOAD_TAG =
  /\s*[([][^)\]]*\b(official|audio|video|lyrics?|letra|visuali[sz]er|hq|hd|4k|explicit|mv)\b[^)\]]*[)\]]/gi;
const TRAILING_TAGS =
  /(\s*[/|]?\s*\b(hq|hd|flac|mp3|lyrics?|audio|dolby atmos|\d+\s?bit|hi-?res|official (music )?(video|audio|mv)))+\s*$/i;

/** Artist and song from a video title. "Band - Song (Official Audio)" names
 * the artist; "Song" alone takes it from the channel. `fromChannel` is true
 * when that artist is the uploader, `named` when the title spelled it out. */
export function splitVideoTitle(
  raw: string,
  channel: string,
): { artist: string; title: string; fromChannel: boolean; named: boolean } {
  const cleaned =
    raw
      .split(" | ")[0]
      .replace(UPLOAD_TAG, "")
      .replace(/\s+#\S+/g, "")
      .replace(TRAILING_TAGS, "")
      .trim() || raw;
  const dash = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) {
    let [, artist, title] = dash;
    // "Numb – Linkin Park" from the Linkin Park channel.
    if (!channelIsArtist(channel, artist) && channelIsArtist(channel, title)) [artist, title] = [title, artist];
    return { artist: artist.trim(), title: title.trim(), fromChannel: channelIsArtist(channel, artist), named: true };
  }
  return { artist: channelArtist(channel), title: cleaned, fromChannel: true, named: false };
}

// Copies of a song that aren't the song. The second list only counts inside
// brackets, since "Live Forever" and "Clean" are real titles.
const ALTERED =
  /\b(\d{1,2}d|sped[\s-]?up|speed[\s-]?up|slowed|reverb|nightcore|\d+\s?hz|karaoke|bass[\s-]?boost(ed)?|dance practice|mirrored|isolated vocals|reaction|mashup)\b/gi;
const ALTERED_IN_BRACKETS = /\b(live|cover|clean|edit|remix|extended|instrumental|loop)\b/gi;

/** True for "Song (8D Audio)" or "Song (Live)", unless the search asked for it.
 * A dash suffix counts as brackets: "Espresso - Live at Coachella 2026". */
export function isAlteredCopy(title: string, query: string): boolean {
  const q = query.toLowerCase();
  const brackets = [...(title.match(/[([][^)\]]*[)\]]/g) ?? []), title.match(/\s[-–—]\s.*$/)?.[0] ?? ""].join(" ");
  const hits = [...(title.match(ALTERED) ?? []), ...(brackets.match(ALTERED_IN_BRACKETS) ?? [])];
  return hits.some((w) => !q.includes(w.toLowerCase()));
}

interface Upload {
  track: YtmTrack;
  topic: boolean;
}

/** Drops altered copies and keeps one upload per artist + title, so a song
 * shows once however many uploads of it there are, in the place its best
 * upload ranked. That upload gives way to the song's Topic upload when the
 * search found one: the same audio without a video's intro, under the id YT
 * Music itself plays. The key ignores which side is which: reuploads title it
 * "Song - Artist" as often as the other way round. */
function tidy(uploads: Upload[], q: string): YtmTrack[] {
  const picked = new Map<string, Upload>();
  for (const upload of uploads) {
    const t = upload.track;
    if (isAlteredCopy(`${t.artist} ${t.title}`, q)) continue;
    const key = [compact(t.artist.split(/,|&/)[0]), compact(t.title)].sort().join("|");
    const have = picked.get(key);
    // Setting a key the map already holds keeps its place in the order.
    if (!have || (upload.topic && !have.topic)) picked.set(key, upload);
  }
  return [...picked.values()].map((u) => u.track);
}

// --- song radio ---------------------------------------------------------------

const isRadioSong = (t: YtmTrack, seed: string) =>
  t.id !== seed &&
  t.duration !== null &&
  t.duration >= SONG_MIN_S &&
  t.duration <= SONG_MAX_S &&
  !NOT_A_SONG.test(t.title);

/** YouTube's mix for the song from the instance, without the seed and anything
 * that is not one song. */
async function invidiousMix(seed: string): Promise<YtmTrack[]> {
  let videos: InvidiousVideo[] | undefined;
  // The instance answers 500 to about half the asks for some songs' mixes
  // (SHOT//GUN!'s 4 of 8, 2026-10-31: its parser trips on a row, "Missing hash
  // key: browseEndpoint"), and YouTube draws the mix afresh every time, so a
  // 5xx is asked again. A timeout is not: that wait has been spent.
  for (let tries = 1; ; tries++) {
    try {
      ({ videos } = await invidiousGet<{ videos?: InvidiousVideo[] }>(`/api/v1/mixes/RDAMVM${seed}`, MIX_TIMEOUT_MS));
      break;
    } catch (err) {
      if (tries === MIX_TRIES || !(err instanceof Error && / HTTP 5\d\d$/.test(err.message))) throw err;
    }
  }
  // A mix always holds its seed, so no rows at all is a refusal or a layout
  // change: thrown, so it is not kept as an empty radio.
  if (!videos?.length) throw new Error("invidious mix: no videos in the answer");
  return videos.flatMap((v) => {
    if (!v.videoId || !v.title) return [];
    const { artist, title } = splitVideoTitle(v.title, v.author ?? "");
    const track: YtmTrack = {
      id: v.videoId,
      title,
      artist,
      album: "",
      duration: v.lengthSeconds ?? null,
      thumb: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
    };
    return isRadioSong(track, seed) ? [track] : [];
  });
}

// Every listener of a song asks for the same radio and it changes slowly, so
// an answer is kept for hours. A failure is not kept: the next ask tries again.
const radioCache = new LruCache<YtmTrack[]>("ytmRadio", 1500, 6 * 60 * 60_000, Date.now, false);
const radioInFlight = new Map<string, Promise<YtmTrack[]>>();

/** YouTube's radio for a song (its RDAMVM mix, the "start radio" queue),
 * which covers the small artists Tidal's radio has nothing for. Throws when
 * the instance does not answer. */
export function ytmRadio(videoId: string): Promise<YtmTrack[]> {
  if (!isYtmVideoId(videoId)) return Promise.resolve([]);
  const hit = radioCache.get(videoId);
  if (hit) return Promise.resolve(hit);
  let job = radioInFlight.get(videoId);
  if (!job) {
    job = invidiousMix(videoId)
      .then((tracks) => {
        radioCache.set(videoId, tracks);
        return tracks;
      })
      .finally(() => radioInFlight.delete(videoId));
    radioInFlight.set(videoId, job);
  }
  return job;
}

/** A result as the player's track, the same as /api/music/search sends it. */
export function ytmClientTrack(t: YtmTrack): ClientTrack {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist || "Unknown",
    album: t.album || undefined,
    artwork: t.thumb,
    duration: t.duration ?? 0,
    explicit: false,
    source: "ytm",
    permalinkUrl: `https://music.youtube.com/watch?v=${t.id}`,
  };
}

// More than this far out and it is a different cut of the song, not the track
// we were asked for.
const RUNTIME_WINDOW_S = 8;

/** The song a title names, without what brackets and a dash suffix add:
 * "(2011 Remaster)", "(from "Silksong")", " - Single Version". */
const songOf = (title: string) =>
  norm(title.replace(/[([][^)\]]*[)\]]/g, " ").split(/\s[-–—]\s/)[0]) || norm(title);

/** Words that mark a different recording of the same song. A title has to carry
 * the same ones as the request: "Song (Live)" is not "Song", and the song
 * is not "Song - Remix" however well the runtime lines up. */
const VERSION_WORDS =
  /\b(live|remix|rmx|acoustic|instrumental|cover|karaoke|demo|a ?cappella|acapella|sped[\s-]?up|slowed|reverb|nightcore|rework|bootleg|mashup|8d|piano version|stripped|unplugged)\b/gi;

export function sameVersion(candidate: string, wanted: string): boolean {
  const words = (t: string) => [...new Set((t.match(VERSION_WORDS) ?? []).map((w) => w.toLowerCase()))].sort().join(",");
  return words(candidate) === words(wanted);
}

function sameArtist(candidate: string, artist: string): boolean {
  const have = candidate.split(ARTIST_SPLIT).map(compact);
  return artist.split(ARTIST_SPLIT).map(compact).some((a) => a !== "" && have.includes(a));
}

/** An upload of the recording that the plain search ranked out, or credited
 * in its title rather than by its channel. The upload has to name both the
 * song and the artist and run the same length: a cover names the song and
 * keeps the runtime, but is credited to whoever played it. `loose` is what
 * the plain "artist title" search already found. */
async function findUpload(
  artist: string,
  title: string,
  durationSec: number | undefined,
  loose: YtmTrack[],
): Promise<string | null> {
  const song = ` ${songOf(title)} `;
  const names = artist.split(ARTIST_SPLIT).map(norm).filter(Boolean);
  // The loose "artist title" search can bury an artist's own Topic upload
  // under reuploads and covers (The Arch-Illager, 2026-10-06), and the artist
  // string from Tidal lists every credited name. Quoting the exact title and
  // one artist at a time finds it; the loose search stays as the last try.
  const exact = title.replace(/[([][^)\]]*[)\]]/g, " ").split(/\s[-–—]\s/)[0].replace(/"/g, "").trim() || title;
  const queries = artist
    .split(ARTIST_SPLIT)
    .map((n) => n.trim().replace(/"/g, ""))
    .filter(Boolean)
    .slice(0, 3)
    .map((n) => `"${exact}" "${n}"`);
  const found = await Promise.all(queries.map((q) => invidiousSearch(q, 10, [""]).catch(() => [])));
  const seen = new Set<string>();
  const uploads = [...found.flat(), ...loose].filter((t) => !seen.has(t.id) && seen.add(t.id));
  const match = uploads.find((t) => {
    if (durationSec && Math.abs((t.duration ?? 0) - durationSec) > RUNTIME_WINDOW_S) return false;
    if (!sameVersion(t.title, title)) return false;
    const said = ` ${norm(`${t.artist} ${t.title}`)} `;
    return said.includes(song) && names.some((n) => said.includes(` ${n} `));
  });
  return match?.id ?? null;
}

/**
 * Best match for a track we already know by name. Used when the player is
 * streaming a Tidal-sourced result through ytm: search once for
 * "artist title", then prefer the candidate whose runtime lines up, since
 * YouTube readily returns a remix or a live cut under the same title.
 */
export async function ytmResolveVideoId(
  artist: string,
  title: string,
  durationSec?: number,
): Promise<string | null> {
  const results = await ytmSearch(`${artist} ${title}`.trim(), 10);
  const inWindow = durationSec
    ? results.filter((t) => t.duration !== null && Math.abs(t.duration - durationSec) <= RUNTIME_WINDOW_S)
    : results;
  const wanted = norm(title);

  // The artist has to match as well as the runtime. A soundtrack that is not
  // on YT Music still returns "songs" for its titles, all of them covers, and
  // a piano cover made to the original's length used to win on runtime alone
  // (Deep Docks, 2026-10-03).
  const theirs = inWindow.filter(
    (t) => sameArtist(t.artist, artist) && songOf(t.title) === songOf(title) && sameVersion(t.title, title),
  );
  const own = theirs.find((t) => norm(t.title) === wanted) ?? theirs[0];
  if (own) return own.id;

  const upload = await findUpload(artist, title, durationSec, results);
  if (upload) return upload;

  // Same artist, same song, same version, but the saved length is off by more
  // than a re-encode: a playlist entry saved from Qobuz carries Qobuz's
  // runtime, and the same recording often differs by ten seconds or so
  // (Cellar, 2026-10-06). The runtime only ranks these, and the bound keeps
  // a loop or an extended cut out.
  if (durationSec) {
    const bound = Math.max(RUNTIME_WINDOW_S, Math.min(60, durationSec * 0.2));
    const near = results
      .filter(
        (t) =>
          t.duration !== null &&
          Math.abs(t.duration - durationSec) <= bound &&
          sameArtist(t.artist, artist) &&
          songOf(t.title) === songOf(title) &&
          sameVersion(t.title, title),
      )
      .sort((a, b) => Math.abs(a.duration! - durationSec) - Math.abs(b.duration! - durationSec));
    if (near[0]) return near[0].id;
  }

  // No match is the answer. A last "closest result" used to play whatever
  // ranked first when nothing credited the artist, which is how a different
  // artist's "Cellar" of about the same length played in place of Peter
  // Hont's. A track that fails to play is a smaller mistake than a wrong one.
  return null;
}

// --- yt-dlp audio cache -----------------------------------------------------

const CACHE_DIR =
  process.env.YTM_CACHE_DIR ||
  path.join(process.cwd(), "server", "data", "ytm-cache");

// yt-dlp can sit for minutes when YouTube throws a bot check at it, and this
// one downloads the whole track rather than just resolving a URL. Bound it so
// a wedged download loses the stream race instead of holding a play open.
const DOWNLOAD_TIMEOUT_MS = Number(process.env.YTM_DOWNLOAD_TIMEOUT_MS) || 45000;

// Most of a cold track's wall time is yt-dlp fetching YouTube's player and
// solving its JS challenge, not the download. yt-dlp caches that work — but in
// $XDG_CACHE_HOME/yt-dlp, and a service started by pm2 may have no writable
// HOME, in which case it silently re-does the whole thing on every track. Pin
// the cache next to the audio cache so it is writable and survives restarts.
const YT_DLP_CACHE_DIR =
  process.env.YTM_YTDLP_CACHE_DIR ||
  path.join(process.cwd(), "server", "data", "ytm-cache", ".yt-dlp");

// Exactly 11 characters, not a loose length range: Tidal track ids are 8-9
// digits and would otherwise pass, which sent a Tidal id straight to yt-dlp
// ("Unsupported URL") instead of looking the track up by name.
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function isYtmVideoId(id: string): boolean {
  return VIDEO_ID_RE.test(id);
}

/** youtube-dl-exec ships a yt-dlp it downloads during postinstall, which
 * --frozen-lockfile and offline installs skip — leaving the package pointed at
 * a binary that isn't there. Prefer an explicit path, then the bundled one,
 * then the usual install locations. PATH itself is not searched. */
let ytDlpPathPromise: Promise<string | null> | null = null;
export function resolveYtDlpPath(): Promise<string | null> {
  if (!ytDlpPathPromise) {
    ytDlpPathPromise = (async () => {
      let bundled: string | undefined;
      try {
        const mod = (await import("youtube-dl-exec")) as unknown as {
          constants?: { YOUTUBE_DL_PATH?: string };
        };
        bundled = mod.constants?.YOUTUBE_DL_PATH;
      } catch {
        // Package missing entirely — the PATH candidates below still apply.
      }
      const candidates = [
        process.env.YT_DLP_PATH,
        bundled,
        "/usr/local/bin/yt-dlp",
        "/usr/bin/yt-dlp",
      ].filter((p): p is string => !!p);
      for (const candidate of candidates) {
        try {
          await fsp.access(candidate, fsConstants.X_OK);
          return candidate;
        } catch {
          // try the next one
        }
      }
      return null;
    })();
  }
  return ytDlpPathPromise;
}

// Filenames by video id, built from one readdir at first use and kept up to
// date by the rename-in below. Looking up a track used to list the whole
// directory (thousands of entries) on every play attempt and every seek.
// A file the sweep removes drops out on the stat that follows a hit.
let cacheIndex: Promise<Map<string, string>> | null = null;
function loadCacheIndex(): Promise<Map<string, string>> {
  if (!cacheIndex) {
    cacheIndex = fsp
      .readdir(CACHE_DIR)
      .then((names) => {
        const map = new Map<string, string>();
        for (const name of names) {
          if (name.includes(".tmp.")) continue;
          const dot = name.indexOf(".");
          if (dot > 0) map.set(name.slice(0, dot), name);
        }
        return map;
      })
      .catch(() => new Map<string, string>());
  }
  return cacheIndex;
}

/** A completed cache entry for `id`, or null. Partial downloads are written
 * under a `.tmp.` name and renamed into place, so anything indexed here is a
 * whole file. */
async function cachedFile(id: string): Promise<string | null> {
  const index = await loadCacheIndex();
  const name = index.get(id);
  if (!name) return null;
  const file = path.join(CACHE_DIR, name);
  try {
    await fsp.access(file);
    return file;
  } catch {
    index.delete(id);
    return null;
  }
}

// One download per video id, shared by every concurrent request. Without this,
// two listeners starting the same track (or the stream race probing while the
// player also asks) spawn two yt-dlp processes fighting over the same output.
const pending = new Map<string, Promise<string>>();

// Each yt-dlp run is a ~75MB Python process and the stream race starts one
// per play attempt, so with nothing capping it a busy hour meant dozens at
// once — several GB charged to the box rather than to this process, which is
// what got the backend OOM-killed. Cap the parallelism, and bound the queue so
// a backlog fails straight into the other sources instead of piling up.
const MAX_CONCURRENT_DOWNLOADS =
  Number(process.env.YTM_MAX_CONCURRENT_DOWNLOADS) || 3;
const MAX_QUEUED_DOWNLOADS = 12;
const downloadGate = new ConcurrencyGate(
  MAX_CONCURRENT_DOWNLOADS,
  MAX_QUEUED_DOWNLOADS,
);

// YouTube pushing back looks like every attempt failing with a bot check or a
// 403. After a few tracks in a row like that the source is parked: each further
// attempt would spend up to four 45-second runs learning the same thing while
// holding a download slot.
const BLOCKED_STREAK_TO_PARK = 3;
const PARK_MS = Number(process.env.YTM_PARK_MS) || 5 * 60_000;
let blockedStreak = 0;
let parkedUntil = 0;

// A video that just failed on every attempt will not succeed a moment later,
// but the race asks for it again on the very next play of the same track.
const FAILED_TTL_MS = 10 * 60_000;
const FAILED_MAX = 500;
const recentFailures = new Map<string, number>();

function looksBlocked(failures: string[]): boolean {
  return failures.some((f) =>
    /HTTP Error 403|HTTP Error 429|Sign in to confirm|not a bot/i.test(f),
  );
}

function noteFailure(id: string, failures: string[]): void {
  recentFailures.set(id, Date.now());
  if (recentFailures.size > FAILED_MAX) {
    const cutoff = Date.now() - FAILED_TTL_MS;
    for (const [k, at] of recentFailures) if (at < cutoff) recentFailures.delete(k);
    if (recentFailures.size > FAILED_MAX) recentFailures.clear();
  }
  if (!looksBlocked(failures)) return;
  blockedStreak++;
  if (blockedStreak >= BLOCKED_STREAK_TO_PARK && Date.now() >= parkedUntil) {
    parkedUntil = Date.now() + PARK_MS;
    console.error(
      `[ytm] YouTube is refusing downloads (${blockedStreak} tracks in a row); parking the source for ${Math.round(PARK_MS / 1000)}s`,
    );
  }
}

/** Diagnostic sizes for /api/system/memory. */
export function ytmStats() {
  return {
    ...downloadGate.stats(),
    parkedForSec: Math.max(0, Math.ceil((parkedUntil - Date.now()) / 1000)),
    recentFailures: recentFailures.size,
  };
}

function runYtDlp(binary: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`yt-dlp timed out after ${DOWNLOAD_TIMEOUT_MS}ms`));
    }, DOWNLOAD_TIMEOUT_MS);
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      // Keep only the tail: a bot-check failure can emit a lot of output and
      // all we surface is the reason the source lost the race.
      stderr = (stderr + String(chunk)).slice(-2000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(
          new Error(`yt-dlp exited ${code}${stderr ? `: ${stderr.trim()}` : ""}`),
        );
    });
  });
}

/** Remove any partial output from a failed attempt. yt-dlp leaves `.part`
 * files (and the target itself) behind when it is killed mid-download. */
async function cleanupTemp(id: string, tag: string): Promise<void> {
  try {
    const names = await fsp.readdir(CACHE_DIR);
    await Promise.all(
      names
        .filter((x) => x.startsWith(`${id}.${tag}.tmp.`))
        .map((x) => fsp.rm(path.join(CACHE_DIR, x), { force: true })),
    );
  } catch {
    // Best effort — a stale temp file is harmless, cachedFile ignores them.
  }
}

/** Where the popular tracks are kept for good; the disk holds the recently
 * played ones. An object so tests can swap in a Map. */
export const ytmStore = { get: r2Get, has: r2Has, putFile: r2PutFile };

// A track is copied to R2 on its third play, not on download: most tracks are
// played once, and their PUTs were most of the bucket's Class A bill. One play
// is a stream resolve plus a range request per seek and buffer refill, so uses
// of one id within the gap count once.
export const ytmPlays = new HitCounter(envCount(process.env.R2_KEEP_TRACK_PLAYS, 3), 50_000, 15 * 60_000);

async function keepInStore(id: string, file: string): Promise<void> {
  const key = `ytm/${id}`;
  try {
    if (await ytmStore.has(key)) return;
    await ytmStore.putFile(key, file, ytmMimeType(file));
  } catch (err) {
    // A failed copy only means the next eviction costs a fresh download.
    console.warn(`[ytm] copying ${id} to R2 failed:`, err instanceof Error ? err.message : err);
  }
}

/** Pulls a stored track back onto the disk, or null to fall through to yt-dlp. */
async function fromStore(id: string): Promise<string | null> {
  const res = await ytmStore.get(`ytm/${id}`);
  if (!res) return null;
  const ext = res.headers.get("content-type") === "audio/mp4" ? ".m4a" : ".webm";
  const tmp = path.join(CACHE_DIR, `${id}.${crypto.randomBytes(4).toString("hex")}.tmp${ext}`);
  const final = path.join(CACHE_DIR, `${id}${ext}`);
  // A reader, not `for await`: under Bun 1.3.11 a fetch body's async iterator
  // throws "undefined is not a function" after the last chunk when the stream
  // was made (r2Get's `res.body` check) before the body finished arriving and
  // read only after it had, which a busy event loop makes common. Every one of
  // those pulls fell through to a fresh yt-dlp download.
  const reader = res.body!.getReader();
  let sink: FileSink | undefined;
  try {
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    // Not Bun.write(tmp, res): with an abort signal on the fetch (r2Get's
    // header timeout) it never resolves, and every evicted track hung.
    sink = Bun.file(tmp).writer();
    let written = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sink.write(value);
      written += value.byteLength;
    }
    await sink.end();
    // A cut-off body would otherwise be cached, and served, as the whole track.
    // Too many bytes happens too: Bun retries a GET whose reused connection
    // drops mid-body and appends the whole second answer to the first.
    const expected = Number(res.headers.get("content-length"));
    if (expected && written !== expected) throw new Error(`got ${written} of ${expected} bytes`);
    await fsp.rename(tmp, final);
  } catch (err) {
    // Give back the connection and the file handle before the file goes.
    await reader.cancel().catch(() => {});
    try {
      await sink?.end();
    } catch {
      // already closed
    }
    await fsp.rm(tmp, { force: true }).catch(() => {});
    console.warn(`[ytm] pulling ${id} from R2 failed:`, err instanceof Error ? err.message : err);
    return null;
  }
  ytmPlays.markKept(id);
  (await loadCacheIndex()).set(id, path.basename(final));
  return final;
}

function download(id: string): Promise<string> {
  const existing = pending.get(id);
  if (existing) return existing;
  // R2 before yt-dlp: a track downloaded once still plays while YouTube is
  // refusing us, and a pull never takes one of the yt-dlp slots.
  const job = fromStore(id).then((file) => file ?? downloadWithYtDlp(id));
  pending.set(id, job);
  job.catch(() => {}).finally(() => pending.delete(id));
  return job;
}

// The audio formats the instance's latest_version serves, best first: AAC,
// then Opus at three bitrates (139, 141 and 599/600 answer 400, 2026-10-31).
const AUDIO_ITAGS = [140, 251, 250, 249];

/** yt-dlp runs to try in order for `id`, each as [label, args ending in the URL].
 * Every one goes through the instance: with local=true it streams the audio
 * itself, where the yt-dlp-invidious plugin and YouTube's own player clients
 * hand yt-dlp googlevideo URLs that this box then fetches directly, and
 * YouTube throttles and bot-checks us there. Measured on prod the same 4 MB
 * track took 5.9 s this way and 27.4 s through the plugin. */
function ytDlpAttempts(id: string): [string, string[]][] {
  // googlevideo throttles an unranged GET to ~30 KB/s; a chunk size makes
  // yt-dlp ask in ranges, which come back at full speed.
  return AUDIO_ITAGS.map((itag) => [
    `latest_version ${itag}`,
    ["--http-chunk-size", "10M", `https://${invidiousHost()}/latest_version?id=${id}&itag=${itag}&local=true`],
  ]);
}

function downloadWithYtDlp(id: string): Promise<string> {
  if (Date.now() < parkedUntil)
    return Promise.reject(new Error("YouTube is refusing downloads, retrying later"));
  const failedAt = recentFailures.get(id);
  if (failedAt !== undefined) {
    if (Date.now() - failedAt < FAILED_TTL_MS)
      return Promise.reject(new Error("yt-dlp failed for this track recently"));
    recentFailures.delete(id);
  }

  return downloadGate.run(async () => {
    const binary = await resolveYtDlpPath();
    if (!binary)
      throw new Error(
        "yt-dlp not found. Install it, or set YT_DLP_PATH to its location.",
      );

    await fsp.mkdir(CACHE_DIR, { recursive: true });

    const failures: string[] = [];
    for (const [attempt, extra] of ytDlpAttempts(id)) {
      // A random tag per attempt keeps two runs for the same id — a retry with
      // the next format, or a concurrent run after a restart, where `pending`
      // is empty — from colliding on the same temp file.
      const tag = crypto.randomBytes(4).toString("hex");
      const target = path.join(CACHE_DIR, `${id}.${tag}.tmp.%(ext)s`);

      try {
        await runYtDlp(binary, [
          "-f",
          "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
          "-o",
          target,
          "--cache-dir",
          YT_DLP_CACHE_DIR,
          "--no-warnings",
          "--quiet",
          ...extra,
        ]);
      } catch (e) {
        failures.push(`${attempt}: ${e instanceof Error ? e.message : e}`);
        // A killed run can still leave a partial file behind; drop it so the
        // cache scan can't mistake it for a finished download.
        await cleanupTemp(id, tag);
        continue;
      }

      const name = (await fsp.readdir(CACHE_DIR)).find((x) =>
        x.startsWith(`${id}.${tag}.tmp.`),
      );
      if (!name) {
        // Exit 0 with nothing written: treat as a failure of this attempt
        // rather than of the track.
        failures.push(`${attempt}: exited 0 but produced no file`);
        continue;
      }

      const final = path.join(CACHE_DIR, `${id}${path.extname(name)}`);
      await fsp.rename(path.join(CACHE_DIR, name), final);
      (await loadCacheIndex()).set(id, path.basename(final));
      blockedStreak = 0;
      return final;
    }

    noteFailure(id, failures);
    throw new Error(`all yt-dlp attempts failed — ${failures.join(" | ")}`);
  });
}

export function ytmMimeType(file: string): string {
  return path.extname(file) === ".m4a" ? "audio/mp4" : "audio/webm";
}

/**
 * Path to a fully downloaded audio file for `id`, fetching it if we don't have
 * it yet. Resolving through this (rather than handing back a googlevideo URL)
 * is what makes the /api/music/ytm/audio route a plain local file read.
 */
export async function ytmAudioFile(id: string): Promise<string> {
  if (!isYtmVideoId(id)) throw new Error("invalid YouTube Music video id");
  const file = (await cachedFile(id)) ?? (await download(id));
  if (ytmPlays.hit(id)) void keepInStore(id, file);
  return file;
}

/** A cache hit, without triggering a download. */
export function ytmCachedFile(id: string): Promise<string | null> {
  if (!isYtmVideoId(id)) return Promise.resolve(null);
  return cachedFile(id);
}

/** Disk cache or R2 store only — never touches Invidious or yt-dlp. Lets
 * previously cached YouTube-only tracks keep playing after Invidious is off. */
export async function ytmStoredFile(id: string): Promise<string | null> {
  if (!isYtmVideoId(id)) return null;
  return (await cachedFile(id)) ?? (await fromStore(id));
}

export function ytmCacheDir(): string {
  return CACHE_DIR;
}
