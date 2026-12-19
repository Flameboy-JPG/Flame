# Performance pass, 2026-09-28/29

Report: after a while in chat the site got sluggish, music stuttered, and tab
memory climbed, worst on Chromebooks. This is what was found, what changed,
and what is left. Nothing here is deployed yet.

## What was actually wrong

Heap, DOM nodes and listeners do **not** leak: they grow to the 400-message
cap and stay flat. The sluggishness was CPU. At the cap, on a CPU throttled 4x
to stand in for a Chromebook, the main thread was busy about 50 s of every
minute, and every keystroke took up to half a second to paint. Five causes
multiplied each other:

1. **Obfuscation cost at runtime.** `build/postbuild.mjs` sends every string
   literal *and every property name* (`msg.id` becomes `msg[_0x…(0x1a)]`)
   through a base64 string-array decoder. Strings were also split into 8-char
   chunks, and each lookup went through two chained wrapper functions. A
   string-heavy loop ran 66x slower than plain code, and chunks were about 4x
   their real size (Chat 1.77 MB, entry 1.70 MB, shaka 7 MB).
   **String obfuscation is kept.** Every literal still goes into the shuffled,
   rotated, base64-encoded string array (threshold 1), so none of them appear
   in a shipped file as plain text. That was checked against the committed
   options with API paths, UI text, "proxy", "unblocked" and "scramjet". Only
   the chunk-splitting and wrapper layers were removed, and those added cost
   without hiding anything more from a file scan.
2. **Chat re-rendered everything on everything.** `Chat.tsx` had no memo.
   Each keystroke, typing frame, presence delta (at most one per 2 s), voice
   speaker change and new message re-rendered all 400 rows (~15k DOM nodes)
   plus the member list, which can hold up to 6000 rows.
3. **Hidden tabs keep running.** Internal tabs are React roots under
   `display:none` on the same main thread. The music host re-rendered the
   whole shell and posted its full state, queue included, about 4x/s. The
   hidden Music page then re-rendered all 5k lines of itself and re-saved the
   queue to localStorage 4x/s.
4. **Audio on the edge.** Every user's audio went through a 16-band Web Audio
   graph at "interactive" latency from boot, whether EQ was on or off. It
   underruns as soon as the main thread is busy, which was always.
5. **Periodic stalls.** Cloud save only uploads when the data changed, but
   to find out, it read every IndexedDB database into memory every 2 min and
   on every tab hide. That included the whole ROM library, and it then hashed
   the lot with a BigInt loop, which took seconds on a Chromebook. The ROM
   bytes never survived the JSON upload anyway (an ArrayBuffer serializes as
   `{}`). The exception to "only on changes" was a save over 1 MiB: the API
   rejects it with a 413 and the client never recorded it as sent, so it
   re-uploaded the same multi-MB body every time (prod served 3,108 of those
   in 3.4 h). The panic-key handler also parsed the settings blob, which can
   hold a multi-MB wallpaper, on every keypress.

## Measured

Harness: Playwright + CDP soak of a **production build** (obfuscated like
prod), 4x CPU throttle, 1366x768, 8 bots at 2 msg/s with replies, edits,
deletes, reactions, typing and presence churn. It is described under "Re-running"
below.

| metric (10 min, 2 msg/s, at the 400-message cap) | before (821a968) | after (8454122) |
|---|---|---|
| main-thread task time per minute | 49.7 s | 7.3 s |
| script time per minute | 37.7 s | 1.9 s |
| long-task time per minute | 37.2 s | 0.05 s |
| keystroke → paint p50 / p95 | 183 / 531 ms | 20 / 25 ms |
| keystroke → next frame p50 / p95 | 157 / 337 ms | 12 / 16 ms |
| mean frame interval | 73 ms (~14 fps) | 16.8 ms (60 fps), 0 frames over 50 ms (was 362) |
| DOM nodes at cap | 15,256 | 13,832 |
| event listeners at cap | 4,340 | 4,287 |
| JS heap after GC | 34.2 MB | 17.6 MB |
| renderer RSS | 843 MB | 422 MB |

Idle (5 min, no traffic): heap 21.4 → 10.8 MB, keystroke → paint p95
136 → 25 ms, task time 1.3 → 0.3 s/min.

Timing numbers move ±50% with host load (recorded in each result JSON; it was
4.2-6.4 for the "before" run and 3.9 for "after"). The CPU differences above
are 10-20x, well outside that.

Bundle (normal build, entry + modulepreloads, gzip):

| | before | after |
|---|---|---|
| cold-load JS+CSS | 2,284 KB (6.3 MB raw to parse) | ~416 KB (1.3 MB raw) |
| all JS shipped | 21.9 MB | 5.4 MB |
| S3 build single bundle (gzip) | 1.73 MB | 1.51 MB |
| Chat / Music / entry chunk (raw) | 1.77 / 2.37 / 1.70 MB | 0.38 / 0.24 / 0.33 MB |

Chat's regression suite (26 Playwright cases: send, receive, scroll pinning,
reply, edit, delete, reactions, context menus, live edits/deletes, mentions,
typing, members at three widths, fast typing, load older, console errors)
passes on the new build. The one failure, Escape not closing the profile card,
fails identically on the old build.

## Changes (24 commits, 821a968..772dd58)

Build and bandwidth
- `f5325d0` obfuscator: no string splitting, no call transform, no wrappers.
  Strings stay base64-encoded in the shuffled array. shaka and other
  third-party chunks are not obfuscated.
- `9a348cd` libcurl's 2 MB transport is no longer preloaded by every page.
  react-router, gsap, jszip, fuse and am-lyrics/lit get their own unobfuscated
  chunks.
- `2c05125` highlight.js / markdown-it / KaTeX / CDN CSS / Google Fonts /
  lumin are out of `index.html`. Assistant and the game pages load them on
  demand. Four unused font families were dropped.
- `e2ce460` custom emoji go from 500 px to 128 px (1.7 MB → 196 KB).
- `269d276` chat image uploads over 200 KB are stored as WebP, at most
  1600 px on the long edge (and without EXIF). Moderation still sees the
  original.
- `7890e02` Shop decoration previews are stills until hovered (was up to
  ~76 MB of APNG per visit).

Chat
- `0dcfa16` memoized `MessageRow` and `MembersSidebar`. Handlers go through
  one stable action ref. The edit box and reaction picker own their input
  state. The sidebar shows the first 100 offline members behind "Show all
  offline (N)" and is not mounted below `lg`, where it was only CSS-hidden.
  No-op state writes are skipped. Images are lazy and timestamps use a shared
  formatter.
- `ab224fc` `useEquipped` wakes only the affected user's readers.
- `aa41abc` activity readers subscribe per user; unchanged statuses are not
  re-announced. The presence-driven refetch window went from 30 s to 2 min
  (friends still get pushes).
- `cd18d98` voice participants update only when the speaking set changes.
- `8454122` socket reconnect keeps backing off when a server accepts the
  connection and then closes it.

Music and shell
- `a2e9dbf` Music page: progress lives in a tiny store read only by the
  time/seek bar/lyrics. An unchanged queue keeps its reference, rows get
  stable callbacks, the key handler registers once and ignores keys while the
  tab is hidden, the now-playing bars are CSS transforms, lyrics and jszip
  are lazy, and long lists use `content-visibility`.
- `c7dba7b` shell: progress is out of App state. Pages get a bare progress
  message instead of the full state. Non-DASH tracks (all of them) skip shaka
  and the manifest round trip. The "listening to" presence report is no
  longer cancelled by unrelated state changes, and Settings loads on first
  open.
- `07f3a3f` every track plays from a plain stream URL. The shaka / DASH /
  manifest path is gone from both the host and standalone Music, because the
  server only returns JSON there now. This also removes shaka from the S3
  bundle.
- `eb2d3c7` the EQ audio graph is built only when EQ is on, at playback
  latency, with no analyser. Also fixes a stored curve staying audible with EQ
  off.
- `50ee676` Home draws its dot grid once instead of 60 fps, and the online
  count stops polling while the tab is hidden.
- `b931f9e` the panic key reads cached settings, and storage events for other
  keys no longer re-parse settings.
- `ae69edd`, `473f4c3` cloud save still uploads only on change. It skips
  binary IndexedDB stores (the ROM library) without opening them, hashes with
  two `Math.imul` lanes instead of BigInt, and remembers a 413 so the same
  oversized payload is not resent.

Follow-up fixes from a second review
- `10d863d` the panic key re-reads settings after a cloud-save restore or an
  import, which regressed when it stopped parsing settings per keypress.
- `772dd58` the new lazy Settings and lyrics chunks render nothing if they
  fail to load, instead of taking the shell or the Music tab down. The
  playlist download button re-enables after a failure.

Behavior changes to know about
- Music's keyboard shortcuts (Space, arrows, m/s/r/l/q/f, Ctrl+K) work only
  while the Music tab is visible. Before, they fired from every tab, which
  hijacked Space and arrow scrolling in chat.
- The member list shows the first 100 offline members, with "Show all offline
  (N)" for the rest.
- Non-friends' activity statuses refresh every 2 min instead of every 30 s.
- 1-2 letter search terms match whole words only.

Server
- `34ef9ed` partial index `messages_poll_id_idx`. Votes used to scan the
  1.5M-row messages table.
- `0c8c0f2` `channel_activity` goes only to open chat pages, not twice to
  every online user.
- `2924cad` search terms of 1-2 characters match the whole word instead of a
  prefix that matches most of the index.

## Deploying

A normal `bun run update`. Things to expect:
- The first boot builds `messages_poll_id_idx` with one full scan of
  `messages`: a few seconds, longer if the table is cold on disk.
- Every client uploads its cloud save once more, because the hash function
  changed.
- New chat uploads may end in `.webp`.
- The S3/CDN build needs its usual `build:s3 && deploy:svg && deploy:s3`. It
  was never obfuscated, so it gains the render and bundle wins, not the
  obfuscator one.

## Decided

- String obfuscation stays (2026-09-29): base64 string array, threshold 1.
  Dropping the encoding would be about 17x faster again on string-heavy code,
  but it would leave the strings readable in the file.

## Left for you to decide

- **Caddy cache headers (prod config, not in the repo).** Hashed `/assets/*`
  currently get Cloudflare's 4 h browser TTL, then a revalidation per file per
  visit. Suggested:
  ```
  handle @static {
      @hashed path_regexp hashed ^/assets/[^/]+$
      header @hashed Cache-Control "public, max-age=31536000, immutable"
      @elements path /elements/*
      header @elements Cache-Control "public, max-age=2592000"
      file_server
  }
  handle /uploads/* {
      root * /home/hvtrs/cherri-v3/public
      @unique path_regexp unique ^/uploads/(pfps|banners|chat)/.+-\d{13}\.\w+$
      header @unique Cache-Control "public, max-age=31536000, immutable"
      file_server
  }
  ```
  Cloudflare keeps an origin `max-age` that is longer than its own Browser
  Cache TTL (the 4 h seen today), so this should need no dashboard change.
  Check with `curl -sI` after reloading Caddy. `/assets/json/*` catalogs are
  not hashed, which is why the regex only matches direct children.
- **Cloud save body limit.** Fastify's default 1 MiB rejects saves the handler
  would accept (it allows 4 MB), so saves over 1 MiB have never synced.
  Raising `bodyLimit` on `PUT /api/saves` fixes that, at the cost of more
  database and upload volume.
- **Animated Plus avatars** play in every visible message and member row. A
  still variant with hover-to-play would cut GPU work, but it changes a perk.
- **Chat log channel.** About half of recent `messages` rows are copies in
  `chat-logs`. That doubles write load and DB growth; it is intended, but
  costly.
- Smaller items:
  - The members directory downloads every user (`/api/users/list`, ~9 MB)
    with no paging.
  - Music covers are fetched at 640 px for 40-160 px slots. Resizing server
    side is safer than asking the provider for other sizes, since it
    rate-limits.
  - The GIF picker animates 24 GIFs at once, though Giphy's still preview is
    already returned.
  - The S3 fallback bundle still inlines libcurl (861 KB gz) for visitors
    whose every mirror is blocked.
  - Pre-existing bugs found along the way, none of them touched:
    - Escape doesn't close the chat profile card.
    - The Music page's sleep timer calls `audioRef.current?.pause()`. That ref
      is null when the page is embedded in the shell, so the timer never stops
      playback.
    - Cloud-save restore uses `store.put(value, key)`, which throws on stores
      with an in-line `keyPath`.
    - Re-selecting the track that is already playing sets `loading` without
      reloading it.
  - `/emu` renders inside the shell's closed shadow root, where EmulatorJS's
    `document.querySelector("#emu-root")` can't see. If it does run there, a
    loaded game keeps emulating while its tab is hidden;
    `EJS_emulator.pause()` on hide would fix that. Untested, because the cores
    come from an external CDN.
  - `bun run lint` reports more problems in `App.tsx` than before, because the
    React Compiler rule now analyses the component instead of skipping it. The
    refs-in-render patterns it lists predate this pass.
  - `sqlite_stat1` doesn't exist on prod (`ANALYZE` has never run).

## Re-running the measurements

The harness lives in `test/perf-bench/` (gitignored, local only). Its
`README.md` has the exact commands: move the detached worktree
`.claude/worktrees/perf-bench` to a commit, `bun run build`, then
`servers.sh restart`, `bun soak.ts --minutes 10 --rate 2 --throttle 4 --label X`
and `bun compare.ts <before.json> <after.json>`. `e2e.ts` is the chat
regression suite. Everything is loopback only; external hosts are blocked in
the browser.
