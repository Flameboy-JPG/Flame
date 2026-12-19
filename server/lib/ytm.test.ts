import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { promises as fsp } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

let dir: string;
let mod: typeof import("./ytm");
let prevInvidious: boolean;

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ytm-"));
  process.env.YTM_CACHE_DIR = dir;
  mod = await import("./ytm");
  prevInvidious = mod.invidiousEnabled.value;
  mod.invidiousEnabled.value = true;
});
afterAll(async () => {
  mod.invidiousEnabled.value = prevInvidious;
  await fsp.rm(dir, { recursive: true, force: true });
});

test("a track kept in the store is pulled to disk instead of downloaded", async () => {
  const id = "dQw4w9WgXcQ";
  const { get } = mod.ytmStore;
  mod.ytmStore.get = async (k) =>
    k === `ytm/${id}`
      ? new Response("audiobytes", { headers: { "content-type": "audio/mp4", "content-length": "10" } })
      : null;
  // Another test file may have imported ytm first and fixed the cache dir, so
  // go by what the module uses and clean up after.
  const file = path.join(mod.ytmCacheDir(), `${id}.m4a`);
  try {
    expect(await mod.ytmAudioFile(id)).toBe(file);
    expect(await fsp.readFile(file, "utf8")).toBe("audiobytes");
    expect(await mod.ytmCachedFile(id)).toBe(file);
    expect(await mod.ytmStoredFile(id)).toBe(file);
    expect((await fsp.readdir(mod.ytmCacheDir())).filter((n) => n.startsWith(`${id}.`) && n.includes(".tmp"))).toEqual([]);
  } finally {
    mod.ytmStore.get = get;
    await fsp.rm(file, { force: true });
  }
});

test("when Invidious is disabled, ytmSearch rejects without touching the network and ytmStoredFile returns null on miss", async () => {
  const saved = mod.invidiousEnabled.value;
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched++;
    return new Response("unexpected", { status: 500 });
  }) as unknown as typeof fetch;
  const { get } = mod.ytmStore;
  mod.ytmStore.get = async () => null;
  mod.invidiousEnabled.value = false;
  try {
    await expect(mod.ytmSearch("disabled invidious query", 5)).rejects.toThrow(/disabled/i);
    expect(fetched).toBe(0);
    expect(await mod.ytmStoredFile("missingVid1")).toBeNull();
  } finally {
    mod.invidiousEnabled.value = saved;
    mod.ytmStore.get = get;
    globalThis.fetch = realFetch;
  }
});

test("downloads go through the instance's latest_version, one audio format after another, never YouTube", async () => {
  const id = "invidiousT1";
  const log = path.join(dir, "argv.log");
  const fake = path.join(dir, "fake-yt-dlp");
  // Logs the URL (last arg); only the last format "downloads", so every attempt shows.
  await fsp.writeFile(
    fake,
    `#!/bin/sh
for a; do url=$a; done
echo "$url" >> "$FAKE_YTDLP_LOG"
case "$url" in *itag=249*) ;; *) echo "ERROR: HTTP Error 403: Forbidden" >&2; exit 1;; esac
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
printf audio > "$(echo "$out" | sed 's/%(ext)s/m4a/')"
`,
    { mode: 0o755 },
  );
  process.env.YT_DLP_PATH = fake;
  process.env.FAKE_YTDLP_LOG = log;
  const { get, putFile } = mod.ytmStore;
  const puts: string[][] = [];
  mod.ytmStore.get = async () => null;
  mod.ytmStore.putFile = async (key, _file, type) => void puts.push([key, type]);
  const file = path.join(mod.ytmCacheDir(), `${id}.m4a`);
  const other = "invidiousT2";
  const otherFile = path.join(mod.ytmCacheDir(), `${other}.m4a`);
  try {
    // No instance in the env, as in local dev: prod's, not YouTube.
    delete process.env.YTM_INVIDIOUS_INSTANCE;
    expect(await mod.ytmAudioFile(id)).toBe(file);
    expect((await fsp.readFile(log, "utf8")).trim().split("\n")).toEqual(
      [140, 251, 250, 249].map((itag) => `https://yt.blobfox.org/latest_version?id=${id}&itag=${itag}&local=true`),
    );
    // One play is not popular: nothing is copied to the store yet.
    expect(puts).toEqual([]);
    expect((await fsp.readdir(mod.ytmCacheDir())).filter((n) => n.startsWith(`${id}.`) && n.includes(".tmp"))).toEqual([]);

    await fsp.rm(log);
    process.env.YTM_INVIDIOUS_INSTANCE = "inv.test";
    expect(await mod.ytmAudioFile(other)).toBe(otherFile);
    expect((await fsp.readFile(log, "utf8")).trim().split("\n")[0]).toBe(
      `https://inv.test/latest_version?id=${other}&itag=140&local=true`,
    );
  } finally {
    for (const k of ["YT_DLP_PATH", "YTM_INVIDIOUS_INSTANCE", "FAKE_YTDLP_LOG"]) delete process.env[k];
    mod.ytmStore.get = get;
    mod.ytmStore.putFile = putFile;
    await fsp.rm(file, { force: true });
    await fsp.rm(otherFile, { force: true });
  }
});

test("a track is copied to the store on its third play, not on every request", async () => {
  const id = "popularTrk1";
  const file = path.join(mod.ytmCacheDir(), `${id}.m4a`);
  // The same path as the test above: the module resolves yt-dlp's path once.
  const fake = path.join(dir, "fake-yt-dlp");
  await fsp.writeFile(
    fake,
    `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
printf audio > "$(echo "$out" | sed 's/%(ext)s/m4a/')"
`,
    { mode: 0o755 },
  );
  process.env.YT_DLP_PATH = fake;
  const { get, has, putFile } = mod.ytmStore;
  mod.ytmStore.get = async () => null;
  const { now, threshold } = mod.ytmPlays;
  const puts: string[][] = [];
  let t = 1_000_000_000;
  mod.ytmPlays.now = () => t;
  mod.ytmPlays.threshold = 3;
  mod.ytmStore.has = async () => false;
  mod.ytmStore.putFile = async (key, f, type) => void puts.push([key, f, type]);
  const flush = () => new Promise((r) => setTimeout(r, 20));
  try {
    // The range requests of one play, all inside the gap.
    for (let i = 0; i < 5; i++) await mod.ytmAudioFile(id);
    t += mod.ytmPlays.minGapMs;
    await mod.ytmAudioFile(id);
    await flush();
    expect(puts).toEqual([]);
    t += mod.ytmPlays.minGapMs;
    await mod.ytmAudioFile(id);
    await flush();
    expect(puts).toEqual([[`ytm/${id}`, file, "audio/mp4"]]);
    t += mod.ytmPlays.minGapMs;
    await mod.ytmAudioFile(id);
    await flush();
    expect(puts.length).toBe(1);
  } finally {
    mod.ytmPlays.now = now;
    mod.ytmPlays.threshold = threshold;
    delete process.env.YT_DLP_PATH;
    mod.ytmStore.get = get;
    mod.ytmStore.has = has;
    mod.ytmStore.putFile = putFile;
    await fsp.rm(file, { force: true });
  }
});

test("a stored track whose body has landed before the copy starts reading still pulls whole", async () => {
  // Fails on Bun 1.3.11 (what prod runs) with the old `for await` copy: the
  // stream was made by r2Get's `res.body` check while the body was in flight,
  // all of it arrived before fromStore read it, and the iterator then threw
  // "undefined is not a function" after the last chunk.
  const id = "landedTrk01";
  const bytes = new Uint8Array(3_000_000).fill(7);
  const server = net.createServer((sock) => {
    sock.on("error", () => {});
    sock.once("data", async () => {
      sock.write(`HTTP/1.1 200 OK\r\ncontent-type: audio/mp4\r\ncontent-length: ${bytes.length}\r\nconnection: close\r\n\r\n`);
      sock.write(bytes.subarray(0, 1000));
      await Bun.sleep(30);
      sock.end(bytes.subarray(1000));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  // Should the pull fail, the fallback must not reach YouTube. The module keeps
  // the first yt-dlp path it resolves, so after the tests above this one is
  // ignored and their fake writes "audio", which fails the size check anyway.
  const failing = path.join(dir, "failing-yt-dlp");
  await fsp.writeFile(failing, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  process.env.YT_DLP_PATH = failing;
  const { get } = mod.ytmStore;
  mod.ytmStore.get = async () => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`);
    if (!res.body) return null;
    await Bun.sleep(200);
    return res;
  };
  const warn = spyOn(console, "warn");
  const file = path.join(mod.ytmCacheDir(), `${id}.m4a`);
  try {
    expect(await mod.ytmAudioFile(id)).toBe(file);
    expect((await fsp.stat(file)).size).toBe(bytes.length);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    delete process.env.YT_DLP_PATH;
    mod.ytmStore.get = get;
    server.close();
    await fsp.rm(file, { force: true });
  }
});


// Search rows as the instance's /api/v1/search sends them. A dated upload by
// default; `topicRow` is one YouTube shows no date for, which Invidious stamps
// with the time it answered.
const row = (videoId: string, title: string, author: string, lengthSeconds: number, extra: object = {}) => ({
  type: "video",
  videoId,
  title,
  author,
  lengthSeconds,
  published: 1_600_000_000,
  ...extra,
});
const topicRow = (videoId: string, title: string, author: string, lengthSeconds: number) =>
  row(videoId, title, author, lengthSeconds, { authorVerified: true, published: Math.floor(Date.now() / 1000) });

/** A fake Invidious at inv.test behind fetch. `hits` is every path asked,
 * decoded; anything not on the instance is a 404 and shows up whole. */
function fakeInvidious(answer: (url: URL) => Response) {
  const real = globalThis.fetch;
  const hits: string[] = [];
  process.env.YTM_INVIDIOUS_INSTANCE = "inv.test";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.host !== "inv.test") {
      hits.push(String(input));
      return new Response("not here", { status: 404 });
    }
    hits.push(decodeURIComponent(url.pathname + url.search));
    return answer(url);
  }) as typeof fetch;
  return {
    hits,
    restore: () => {
      globalThis.fetch = real;
      delete process.env.YTM_INVIDIOUS_INSTANCE;
    },
  };
}

test("a search asks the instance for catalogue uploads and as is, keeps song-length ones, and is kept only when it worked", async () => {
  let fail = false;
  const inv = fakeInvidious(() =>
    fail
      ? new Response("no", { status: 500 })
      : Response.json([
          row("vidPlaylist", "Indie Compilation (2-hour playlist)", "Chan", 7200),
          row("vidPartyMix", "Band Party Mix", "Chan", 300),
          row("vidLiveNow1", "Song live 24/7", "Band", 0, { liveNow: true }),
          { type: "channel", author: "Band" },
          row("vidOfficial", "Band - Song (Official Audio)", "Band", 212),
        ]),
  );
  try {
    const songs = await mod.ytmSearch("cache me", 5);
    expect(songs.map((t) => [t.id, t.title, t.artist, t.duration])).toEqual([["vidOfficial", "Song", "Band", 212]]);
    // The same query again is served from the cache.
    expect(await mod.ytmSearch("Cache Me", 5)).toEqual(songs);
    expect(inv.hits).toEqual(['/api/v1/search?type=video&q=cache me "auto-generated by youtube"', "/api/v1/search?type=video&q=cache me"]);

    inv.hits.length = 0;
    fail = true;
    await expect(mod.ytmSearch("band song", 5)).rejects.toThrow("HTTP 500");
    fail = false;
    expect((await mod.ytmSearch("band song", 5)).map((t) => t.id)).toEqual(["vidOfficial"]);
    expect(inv.hits).toHaveLength(4);
  } finally {
    inv.restore();
  }
});

test("video titles split into artist and song, whichever way round", () => {
  const split = (title: string, channel: string) => {
    const v = mod.splitVideoTitle(title, channel);
    return [v.artist, v.title, v.fromChannel];
  };
  expect(split("Sabrina Carpenter - Espresso (Official Audio)", "Sabrina Carpenter")).toEqual(["Sabrina Carpenter", "Espresso", true]);
  expect(split("Not Like Us", "Kendrick Lamar")).toEqual(["Kendrick Lamar", "Not Like Us", true]);
  expect(split("Numb (Official Music Video) [4K UPGRADE] – Linkin Park", "Linkin Park")).toEqual(["Linkin Park", "Numb", true]);
  expect(split("Bohemian Rhapsody", "Queen Official")).toEqual(["Queen", "Bohemian Rhapsody", true]);
  expect(split("Do I Wanna Know?", "Official Arctic Monkeys")).toEqual(["Arctic Monkeys", "Do I Wanna Know?", true]);
  expect(split("BAD BUNNY - NUEVAYoL (Video Oficial) | DeBÍ TiRAR MáS FOToS", "Bad Bunny")).toEqual(["BAD BUNNY", "NUEVAYoL", true]);
  expect(split("Radiohead - Creep HQ (Audio)", "MusickLife")).toEqual(["Radiohead", "Creep", false]);
  expect(split("Sabrina Carpenter - Espresso (Lyrics)", "7clouds")).toEqual(["Sabrina Carpenter", "Espresso", false]);
  // Channel decoration is not the artist's name; a "!" can be.
  expect(split("SHOT//GUN!", "mangodxwns™")).toEqual(["mangodxwns", "SHOT//GUN!", true]);
  expect(split("Far Behind", "CANDLEBOX OFFICIAL")).toEqual(["CANDLEBOX", "Far Behind", true]);
  // One act's uploads come from "Wisp" and "Wisp Music"; a lone "Music" stays.
  expect(split("Pandora", "Wisp Music")).toEqual(["Wisp", "Pandora", true]);
  expect(split("Song", "Music")).toEqual(["Music", "Song", true]);
  expect(split("PARASITE! (feat. mangodxwns)", "Young Light - Topic")).toEqual(["Young Light", "PARASITE! (feat. mangodxwns)", true]);
  expect(split("Last Christmas", "Wham!")).toEqual(["Wham!", "Last Christmas", true]);
});

test("altered copies are dropped unless the search asked for them", () => {
  expect(mod.isAlteredCopy("Espresso (8D AUDIO)", "espresso")).toBe(true);
  expect(mod.isAlteredCopy("greedy slowed down", "greedy")).toBe(true);
  expect(mod.isAlteredCopy("Gods Plan (432hz)", "gods plan")).toBe(true);
  expect(mod.isAlteredCopy("Numb (Live)", "numb")).toBe(true);
  expect(mod.isAlteredCopy("Numb (Live)", "numb live")).toBe(false);
  expect(mod.isAlteredCopy("Espresso (Sped Up)", "espresso sped up")).toBe(false);
  // Only bracketed: these are song titles.
  expect(mod.isAlteredCopy("Live Forever", "oasis")).toBe(false);
  expect(mod.isAlteredCopy("Clean", "taylor swift")).toBe(false);
  // A dash suffix is read like brackets.
  expect(mod.isAlteredCopy("Espresso - Live at Coachella 2026", "espresso")).toBe(true);
  expect(mod.isAlteredCopy("Live Forever - Remastered", "oasis")).toBe(false);
});

test("a search keeps one upload per song, the artist's audio first, and drops reupload noise", async () => {
  const inv = fakeInvidious(() =>
    Response.json([
      row("latinhype01", "Sabrina Carpenter - Espresso", "LatinHype", 176),
      row("officialaud", "Sabrina Carpenter - Espresso (Official Audio)", "Sabrina Carpenter", 176, { authorVerified: true }),
      row("reversed001", "Espresso - Sabrina Carpenter (Audio)", "Music Audio", 176),
      row("eightdaudio", "Sabrina Carpenter - Espresso (8D AUDIO)", "8D Dream", 177, { authorVerified: true }),
      row("hqaudio0001", "Kendrick Lamar   Not Like Us HQ Audio", "HypeMusic", 274),
      row("vacation001", "Sabrina Carpenter - Espresso (On Vacation Version) [Official Audio]", "Sabrina Carpenter", 176, { authorVerified: true }),
      row("lyricsonly1", "Tate McRae - greedy (Lyrics)", "7clouds", 132, { authorVerified: true }),
      row("chappellomv", "Chappell Roan - Pink Pony Club (Official Music Video)", "Chappell Roan", 281, { authorVerified: true }),
      row("chappellaud", "Chappell Roan - Pink pony club (Official Audio)", " Too Much Music", 259),
      // A bare title from a verified channel the search did not name.
      row("mtvperform1", "The Weeknd Performs “Blinding Lights\" | 2020 VMAs", "MTV", 208, { authorVerified: true }),
    ]),
  );
  try {
    const found = await mod.ytmSearch("espresso reuploads", 10);
    expect(found.map((t) => [t.id, t.artist, t.title])).toEqual([
      ["officialaud", "Sabrina Carpenter", "Espresso"],
      ["vacation001", "Sabrina Carpenter", "Espresso (On Vacation Version)"],
      ["lyricsonly1", "Tate McRae", "greedy"],
      // The video has a 20 s intro; a reupload of the audio is the better copy.
      ["chappellaud", "Chappell Roan", "Pink pony club"],
    ]);
  } finally {
    inv.restore();
  }
});

test("a song's Topic upload stands in for its best upload, in that upload's place, and keeps its catalogue title", async () => {
  const inv = fakeInvidious((url) =>
    Response.json(
      url.searchParams.get("q")!.endsWith('"auto-generated by youtube"')
        ? [
            row("audioUpload", "Sabrina Carpenter - Espresso (Official Audio)", "Sabrina Carpenter", 176, { authorVerified: true }),
            topicRow("topicEspres", "Espresso", "Sabrina Carpenter", 176),
          ]
        : [
            // The music video, untagged and with its intro.
            row("musicVideo1", "Sabrina Carpenter - Espresso", "Sabrina Carpenter", 201, { authorVerified: true }),
            row("otherSong01", "Sabrina Carpenter - Juno (Official Audio)", "Sabrina Carpenter", 223, { authorVerified: true }),
            topicRow("topicVideoV", "Fell On Black Days (Video Version)", "Soundgarden", 328),
            topicRow("topicMango1", "SHOT//GUN!", "mangodxwns™", 102),
          ],
    ),
  );
  try {
    expect((await mod.ytmSearch("topic swap", 10)).map((t) => [t.id, t.artist, t.title, t.duration])).toEqual([
      ["topicEspres", "Sabrina Carpenter", "Espresso", 176],
      ["otherSong01", "Sabrina Carpenter", "Juno", 223],
      ["topicVideoV", "Soundgarden", "Fell On Black Days (Video Version)", 328],
      ["topicMango1", "mangodxwns", "SHOT//GUN!", 102],
    ]);
  } finally {
    inv.restore();
  }
});

test("a cover at the right runtime loses to an upload that credits the artist, and is never the answer on its own", async () => {
  const cover = (title: string) => row(`vidCover${title.length}`.padEnd(11, "x"), `${title} (from "Silksong")`, "Sheet Music Boss", 186, { authorVerified: true });
  const uploads: Record<string, ReturnType<typeof row>[]> = {
    "Deep Docks": [
      cover("Deep Docks"),
      row("vidExtended", "Hollow Knight Silksong : Deep Docks OST EXTENDED", "Purehollow", 500),
      row("vidTutorial", "Deep Docks (from Silksong) - Piano Tutorial", "Sheet Music Boss", 190),
      row("vidReupload", "Deep Docks - Christopher Larkin (Hollow Knight: Silksong Original Soundtrack)", "Free Music", 186),
    ],
    // The artist's Topic channel titles its uploads with the song alone.
    "Bone Bottom": [cover("Bone Bottom"), row("vidTopicUpl", "Bone Bottom", "Christopher Larkin - Topic", 186)],
    "Moss Grotto": [cover("Moss Grotto")],
  };
  const inv = fakeInvidious((url) => {
    const q = url.searchParams.get("q")!;
    return Response.json(Object.entries(uploads).find(([song]) => q.includes(song))?.[1] ?? []);
  });
  try {
    expect(await mod.ytmResolveVideoId("Christopher Larkin", "Deep Docks", 186)).toBe("vidReupload");
    expect(await mod.ytmResolveVideoId("Christopher Larkin", "Bone Bottom", 186)).toBe("vidTopicUpl");
    // A piano cover of the right length is not the track, so nothing is
    // returned rather than the cover.
    expect(await mod.ytmResolveVideoId("Christopher Larkin", "Moss Grotto", 186)).toBeNull();
    expect(inv.hits.every((h) => h.startsWith("/api/v1/search?"))).toBe(true);
  } finally {
    inv.restore();
  }
});

test("the artist's own track wins over an earlier cover, bracket suffixes aside", async () => {
  const inv = fakeInvidious(() =>
    Response.json([
      row("vidCoverRow", "Dreams", "Tribute Band", 257, { authorVerified: true }),
      topicRow("vidRemaster", "Dreams (2004 Remaster)", "Fleetwood Mac", 258),
    ]),
  );
  try {
    expect(await mod.ytmResolveVideoId("Fleetwood Mac", "Dreams", 257)).toBe("vidRemaster");
  } finally {
    inv.restore();
  }
});

test("a same-titled song by another artist never stands in for the one asked for", async () => {
  const inv = fakeInvidious(() =>
    Response.json([
      row("vidWrongArt", "Cellar", "Someone Else", 272, { authorVerified: true }),
      row("vidRightOne", "Johan Johnson, Peter Hont & Minecraft - Cellar", "Game Music", 272),
    ]),
  );
  try {
    expect(await mod.ytmResolveVideoId("Peter Hont", "Cellar", 272)).toBe("vidRightOne");
    expect(await mod.ytmResolveVideoId("Peter Hont", "Cellar", 400)).toBeNull();
  } finally {
    inv.restore();
  }
});

test("a remix or live cut is not the studio track, and is the track when asked for", () => {
  expect(mod.sameVersion("Song - Remix", "Song")).toBe(false);
  expect(mod.sameVersion("Song (Live)", "Song")).toBe(false);
  expect(mod.sameVersion("Song", "Song (Live)")).toBe(false);
  expect(mod.sameVersion("Song (2011 Remaster)", "Song")).toBe(true);
  expect(mod.sameVersion("Live Forever", "Live Forever")).toBe(true);
  expect(mod.sameVersion("Song (Live)", "Song - Live at Wembley")).toBe(true);
});

test("a saved runtime that is off by a few seconds still finds the artist's own track, but not a different artist's", async () => {
  const inv = fakeInvidious(() =>
    Response.json([
      row("vidWrongArt2", "Cellar", "Someone Else", 283, { authorVerified: true }),
      row("vidRightTwo", "Johan Johnson, Peter Hont & Minecraft - Cellar", "Game Music", 272),
    ]),
  );
  try {
    // Qobuz said 283s, YouTube has 272s.
    expect(await mod.ytmResolveVideoId("Johan Johnson, Peter Hont, Minecraft", "Cellar", 283)).toBe("vidRightTwo");
    // A different cut by a minute is not the same track.
    expect(await mod.ytmResolveVideoId("Johan Johnson, Peter Hont, Minecraft", "Cellar", 400)).toBeNull();
  } finally {
    inv.restore();
  }
});

test("an artist's Topic upload is found by quoting the title and one credited name", async () => {
  const inv = fakeInvidious((url) =>
    // The loose "artist title" search never surfaces the Topic upload.
    Response.json(
      url.searchParams.get("q") === '"The Arch-Illager" "Peter Hont"'
        ? [row("vidTopicArch", "The Arch-Illager", "Peter Hont - Topic", 166)]
        : [row("vidOtherTrk", "Ghast", "Peter Hont - Topic", 172)],
    ),
  );
  try {
    expect(await mod.ytmResolveVideoId("Peter Hont, Minecraft", "The Arch-Illager", 165)).toBe("vidTopicArch");
  } finally {
    inv.restore();
  }
});

// A row of the instance's /api/v1/mixes answer, trimmed from real ones
// (RDAMVMBHL5NYnHgKM and RDAMVMUtO-YNBNAL4, 2026-10-31).
const mixRow = (videoId: string, title: string, author: string, lengthSeconds: number) => ({
  index: 0,
  videoId,
  title,
  author,
  authorId: "UCx",
  lengthSeconds,
  videoThumbnails: [],
});

test("a song's radio is the instance's mix, its channels read as artists, without the seed or anything that is not one song", async () => {
  const inv = fakeInvidious(() =>
    Response.json({
      title: "Mix - SHOT//GUN!",
      mixId: "RDAMVMBHL5NYnHgKM",
      videos: [
        mixRow("Wt8Irgyasfc", "BULLET WXUND! (feat. Young Light)", "mangodxwns™", 165),
        mixRow("BHL5NYnHgKM", "SHOT//GUN!", "mangodxwns™", 102),
        mixRow("O2J0Xp3p1P4", "PARASITE! (feat. mangodxwns)", "Young Light - Topic", 99),
        mixRow("ET3-t1jFmo0", "Seether - Fine Again", "Seether", 245),
        mixRow("o9EeIscC8zA", "Far Behind", "CANDLEBOX OFFICIAL", 300),
        mixRow("vidTooShort", "Intro", "Band", 30),
        mixRow("vidTooLong1", "Epic", "Band", 725),
        mixRow("vidMix00001", "Digicore Mix 2026", "Chan", 180),
      ],
    }),
  );
  try {
    expect((await mod.ytmRadio("BHL5NYnHgKM")).map((t) => [t.id, t.artist, t.title, t.duration])).toEqual([
      ["Wt8Irgyasfc", "mangodxwns", "BULLET WXUND! (feat. Young Light)", 165],
      ["O2J0Xp3p1P4", "Young Light", "PARASITE! (feat. mangodxwns)", 99],
      ["ET3-t1jFmo0", "Seether", "Fine Again", 245],
      ["o9EeIscC8zA", "CANDLEBOX", "Far Behind", 300],
    ]);
    expect(inv.hits).toEqual(["/api/v1/mixes/RDAMVMBHL5NYnHgKM"]);
  } finally {
    inv.restore();
  }
});

test("a song's radio is kept once the instance answers; a 500 is asked again, a failure or an empty answer is not kept", async () => {
  const answers: (() => Response)[] = [];
  const inv = fakeInvidious(() => answers.shift()!());
  const fail = () => new Response('{"error":"Missing hash key: \\"browseEndpoint\\""}', { status: 500 });
  const mix = () => Response.json({ videos: [mixRow("radioSeed01", "Seed", "A", 120), mixRow("radioSong01", "Song", "B", 150)] });
  try {
    // Three 500s in a row: given up on, and not kept.
    answers.push(fail, fail, fail);
    await expect(mod.ytmRadio("radioSeed01")).rejects.toThrow("HTTP 500");
    expect(inv.hits).toHaveLength(3);
    // An empty answer is not asked again, and not kept either.
    answers.push(() => Response.json({ videos: [] }));
    await expect(mod.ytmRadio("radioSeed01")).rejects.toThrow("no videos");
    expect(inv.hits).toHaveLength(4);
    // A 500 then a mix: two asks shared by two listeners at once.
    answers.push(fail, mix);
    const [radio, again] = await Promise.all([mod.ytmRadio("radioSeed01"), mod.ytmRadio("radioSeed01")]);
    expect(radio.map((t) => t.id)).toEqual(["radioSong01"]);
    expect(again).toBe(radio);
    expect(await mod.ytmRadio("radioSeed01")).toEqual(radio);
    expect(inv.hits).toEqual(Array(6).fill("/api/v1/mixes/RDAMVMradioSeed01"));
    expect(await mod.ytmRadio("not-a-video-id")).toEqual([]);
    expect(inv.hits).toHaveLength(6);
  } finally {
    inv.restore();
  }
});
