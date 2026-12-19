# Codebase audit and plan, 2026-10-10

Audited at `5847d21` and re-validated against `0971db9`. The goal is a simpler UI, a faster backend and site, a smaller bundle and less bloat, without removing any feature. See "Status after the completion pass" and "Progress" for what has been done.

## How this was produced, and how far to trust it

Seven read-only auditors ran in parallel (four Opus, three Sonnet), one per area: profile and settings flows; shell, chat, mod and music UX; frontend boot and idle cost; backend request paths; bundle and asset bytes; backend dead code; frontend dead code.

- **✔** marks a claim that was re-checked against the code after the auditor reported it.
- Everything else was read from the code by an auditor and not re-checked. Treat it as a strong lead and confirm it when the item is picked up.
- Bundle sizes are measured: one un-obfuscated build of HEAD from a scratch config, then the real obfuscator options applied to the app chunks. The `dist/` in the checkout is from Oct 1 and 83 commits stale, so nothing here is sized from it.
- Millisecond figures for the backend and the frontend are estimates from static reading. Nothing was profiled. Anything in chat or the shell should be measured before and after with `test/perf-bench` (short runs, one at a time).
- 32 commits landed on `origin/main` while the audit ran (movies removed, a pronouns field, trusted members, voice locks, ads in the SVG builds). Every ✔ item was re-checked on `0971db9` and its line numbers are current. Line numbers on the other items are from `5847d21`; `Chat.tsx` has since grown by about 180 lines and `Profile.tsx` by about 140, so search for the code rather than trusting the number.
- Two auditor claims were wrong or unsafe and are corrected here. The recovery-email row is in `Profile.tsx`, not in Settings. And `tsx` cannot simply be removed: the build imports `esbuild` directly, and `esbuild` is only installed because `tsx` depends on it ✔.

Constraints carried through every item: no feature removed, string obfuscation stays, no new dependencies, Bun only. The 09-29 and 10-03 performance fixes are all still in place; no auditor found a regression.

## Progress

| Date | Item | Commit |
| --- | --- | --- |
| 10-10 | X1: one schema function. `server/index.ts` lost about 1,100 lines; a schema change is now two edits | `d6d3b61` |
| 10-10 | D1: Hono port parked on the `hono-port` branch (7,453 lines off `main`, docs included). X6 done with it: the live server no longer loads Hono | `e74aba2` |
| 10-10 | D2, D3: `packages/monochrome` and the unwired visualizer removed (116,473 lines). The shipped CSS shrank by 1.5 KB, because Tailwind had been scanning the vendored tree | `14f4aff` |
| 10-10 | D4: Octave and the SoundCloud stream resolvers deleted (990 lines). SoundCloud search unchanged. Not played end to end locally: the dev machine has no `yt-dlp` | `c287add` |
| 10-10 | S5: user invalidation no longer clears unrelated caches or the staff list | `815ef8f` |
| 10-10 | S1: profile message count from a covering index, cached 10 min. Query plan confirmed index-only on a copy of the dev database | `82fdab9` |
| 10-10 | S3 (server half): brief user rows cached per user | `e635517` |
| 10-10 | S4: password hashing off the main thread. Measured: sync scrypt stalls the loop 17 ms per hash and v2 bcrypt 43 ms; the async forms under 3 ms, on Bun 1.3.11 and 1.3.14 | `3ab2838` |
| 10-10 | S2: poll votes. Server tally cached per poll, total and closed flag in the frame, cards refetch with a delay. Checked in the browser with two test users | `a2e473d` |
| 10-10 | The `fullstack` preview config pointed at port 7000; it now uses Vite's real port, 2000 | `1511a40` |
| 10-10 | L4: Shop profile effects show a 288x160 WebP still (406 KB for all 23, against 56 MB of animations) and animate on hover or focus. Checked in the browser | `e86c729` |
| 10-10 | F11: one chunk per proxy transport. A scratch build shows 1.7 MB (epoxy) and 1.9 MB (libcurl), neither importing the other | `cf091c2` |
| 10-10 | F4: the extension host loads at idle only when an extension is installed. Checked in the dev browser; the two runtime script files were confirmed by code path, not by a production build | `6ea504b` |
| 10-10 | F14, F15: Inter comes from Google Fonts; Adwaita Sans stays bundled (Google does not carry it) as woff2 only. The build emits 30 font files instead of 106 and the stylesheet is 115 KB raw / 18 KB gzip, down from 129 / 20 | `689d1d5` |

## Status after the completion pass (10-11)

The owner asked for the whole plan to be completed. Everything below was done by parallel agents, one commit per item, and is on `main`. `git log --oneline 3a033e7..` is the full record; the per-phase tables further down describe the items as they were audited and are not updated row by row.

| Phase | Done | Not done, and why |
| --- | --- | --- |
| 0, bugs | B1 to B5, B7 to B14, and the "to verify" list (logout 500, password change now signs out other devices, chat gap-fill loops, a hidden chat tab no longer counts as viewing) | **B6** was a wrong finding: proxied-site cookies already sync through Scramjet's own IndexedDB store. Re-wiring the dead module would have replaced live cookies with a copy frozen on about 09-03, so the module was deleted instead |
| 1, backend | S1 to S15. S15 is the word filter: 6.2 ms to 0.35 ms for a clean 2,000-character message against 300 rules. S14 keeps the exact total: a staff member search that matches nothing or pages past the end skips its second scan (76 to 20 ms at 67,000 users), and a credits search on a short page skips its count (33 to 16 ms). Getting the total from the page query with a window function was measured and rejected: 72 times slower with no filter | None |
| 1, frontend | F1 to F16 | F16 is a `unicode-range` on Adwaita Sans, not a Latin cut (that needs a font tool this machine lacks) |
| 1, dead code | X1 to X12 | X5 kept `scripts/strip-badge.ts` (another script points people at it). X12: only three handlers outside `moderation.ts` matched `requireActor` exactly; the rest keep their own wording |
| 2, profile | P1 to P10. One surface with a live card, Profile / Appearance / Wearing sections, one shared edit row | P8 keeps each row saving through its own request; there is no page-wide Save |
| 3, shell and chat UX | U1 to U11, U13, U14, and U12 as far as D16 recommends (the panel moved out of `Chat.tsx` unchanged) | Two product choices, not leftover work. **D16**: merging the card's inline mod panel into the mod sheet would put it behind a "Moderate" button. **U15**: the only change proposed for the Members bulk bar was dropping "Select all N", which removes a feature, so the bar stays |
| 4, larger perf | L1 to L4, L6. **L5** as an opt-in build switch, `STABLE_VENDOR_CHUNKS=1`: ten third-party chunks that are byte-identical across builds keep their names, so a returning visitor no longer re-downloads 130 KB gzip of first-load scripts (1.08 MB gzip counting livekit and the proxy transport) per deploy. Off by default, because D17 is the owner's call. **L7**: the root install now runs the server's install too. The two manifests were not merged: a fresh resolution moved about 25 packages in the server's tree (router, websocket, logger) | **L8**: the Caddy cache rule is production configuration; the owner dropped it from this plan (10-11); the corrected rule stays in `BUILD.md`. The cloud-save body limit stays at 1 MiB (see the owner list). **L9** was "only if wanted" |
| 5, bloat | D1 to D6, D21. D20 was dropped by the owner on 10-11: every route stays. The counting built for it remains (each server process saves a hit count per method and route, zero included, to `server/data/route-hits[-role].json`) | None |

Decisions taken by default, because the plan said the recommendation applies unless told otherwise: D5 (old in-app ad gating removed), D6 (static dot grid, `gsap` dropped), D9, D10, D11, D12, D13, D14, D15, D18 (recipe strings live in `src/lib/ui.ts` with a test tying them to `CLAUDE.md`; older code was not migrated), D21.

### What changed for users
- **Profile:** one page section edits everything about how you look, beside a live card. The header "Edit profile" mode is gone. The public profile page shows the same card as chat.
- **Shell:** internal tabs have working Back, Forward and Reload, and the address bar shows sub-pages. Fullscreen works on internal pages. Signing in or out updates the shell without a reload. Signed-out Home offers "Create account" and "Sign in". The app drawer and address suggestions list Shop, Members, Tools and Extensions; the dead Partners, YouTube and Settings entries are gone (Settings opens the modal).
- **Chat:** "..." on every channel row (mute, mark as read); voice volume on a left click; "New channel" is the channel settings form; staff actions ask in one form; the mod panel keeps its place and has a Roles tab; typing indicators arrive at most once a second; messages that arrive while the chat tab is hidden appear together on return (pings still arrive at once).
- **Settings:** new Chat (muted channels) and Music (search source) groups. An uploaded wallpaper now stays on the device it was uploaded on.
- **Members:** the directory asks the server for one page at a time.
- **Accounts:** changing your password signs out your other devices. Logging out removes this browser's push subscription.

### Evidence
- Checks at the final commit: frontend types clean, `bun test src` (333) and `bun test server` (445) green apart from the two known macOS cache-sweep tests, server type errors 28 down to 26, lint unchanged at its baseline. All of it also passes against an install with every undeclared package moved out of `node_modules` (Bun never prunes; 168 leftovers were masking nothing).
- A real production build (`bun run build`, obfuscation and postbuild guards included) passes with the switch off and on.
- First visit to the production build: 17 script files, 223 KB gzipped, and nothing more at idle. Before the audit, the same visit loaded 22 files and 229 KB, then a further 186 KB at idle.
- Two things the end-to-end runs caught and fixed. The helper clean-ups had pushed first load to 30 script files, each tiny shared module carrying its own copy of the string decoder; `vite.config.ts` now groups them into one `app-shared` chunk. And the comment-strip pass was reprinting already-minified vendor chunks about 5% larger; a chunk with no comment is now left as Vite wrote it.
- The Playwright chat suite (`test/perf-bench/e2e.ts`, 26 cases) passes against the production build, with the vendor-name switch off and on. A signed-in visit to each of the 15 internal pages (mod panel and activity console as staff) raises no page error.
- Music, on the production build with a real `yt-dlp`: search, play, seek, next, and every pairing of pause and resume from the toolbar and the player bar. That run found a bug older than the audit: the first Play press after a pause from the toolbar or a media key did nothing. Fixed in `4f3eb06`.
- Proxy, on the production build: `example.com` renders through it with both transports, by way of the dev wisp server.
- SVG and S3 targets: the `same-origin` profile builds, and the `s3` profile builds against a config that points only at localhost and passes on the repo's S3 simulator (four URL shapes, cross-origin API signed in, chat, no bucket request on a return visit, mirror down, mirror tampered). The SVG build had been failing since the transports were split: a chunk was named `proxy-runtime-transport-libcurl`, and postbuild scrubs that word out of import paths without renaming files. Renamed, and postbuild now refuses a chunk named after a scrubbed literal. The builds against the real production hosts were not run from this machine.
- The pooled SVG profile, built against a localhost-only config whose first pool entry is dead on purpose and opened as `index.svg`: it boots, the probe moves to the live entry, and chat opens. That run found a fault older than the audit: a pooled build always started on `pool[0]` and ignored the mirror its last visit had found, so with `pool[0]` unreachable the first requests of every visit failed, the session check among them, and the shell came up signed out. Fixed in `29739d2`; a return visit now goes straight to the live entry.
- Proxy through a temporary local `wisp-js` server (installed outside the repo, bound to localhost), so the browser reached nothing but this machine: `example.com` and Wikipedia's main page render on the normal production build with both transports, and `example.com` renders inside the pooled SVG build and the S3 build. That run found the largest fault of the pass, also older than the audit: a pooled build baked only the first entry's wisp URL. Each entry's wisp is on that entry's own domain, so with the first domain blocked the api failed over and the proxy never connected. The build now bakes one wisp per entry and the proxy uses the one beside the api that answered (`6881173`).
- The real-host builds, run with the owner's go-ahead on 10-11: `bun run build:svg -- --profile prod` and `bun run build:s3` both pass their audits, both bake the two pool entries' api and wisp addresses (the wisp ones encoded, none in plain text), and both boot from the S3 simulator with external hosts blocked. Nothing was published.
- The interactive flows, driven on the obfuscated production build rather than the dev server: signing in through the form, out and in again; editing the display name and bio in place (and cancelling); buying, wearing and taking off a shop item; switching themes and reloading; Members search to a public profile and back; muting a channel and unmuting it from Settings; the app drawer, the address bar, Back and Forward; the password generator and colour converter; launching a game; the Extensions page loading its runtime only when opened; the music palette. All pass, with no page error and no response of 500 or above.
- Browser runs on the dev server with fixture accounts covered the profile editor in three themes, Shop buy and wear, Members search and paging, public profiles, the mod panel, settings, sign-in and sign-out, channel create and delete, the app drawer, the music palette, the tour, Games favourites and Tools.

### Deployed
Production went from `dd590c6` to `fa08c32` on 10-11 at 06:20 UTC with `bun run update` (35 seconds; the first boot's index build and column add took under five). Both server processes came back at once with no new errors, and the route-hit files were being written five minutes later.

Builds published before this deploy keep working against the new server. That was checked rather than assumed: the client at the published SVG build's commit (`0971db9`) was built and run against the new server code, and passed the chat suite (25 of 26) and the page sweep. The one failing case, a profile card that Escape does not close, fails identically with that client against its own old server, so it is that client's behaviour and not something the new server changed; after the deploy the published SVG itself was opened from the CDN and reached the API. Two things would have degraded and were handled: typing indicators (the batched frame now also names one typer the way older builds read it, `fa08c32`), and thirteen custom emoji that changed from PNG to WebP, whose old files were copied into the new `dist/` for tabs that were already open.

Signed-in use on production was confirmed from the server's own records rather than by signing in as anyone: in the first 25 minutes 310 messages were sent by 16 accounts, music streamed, cloud saves were written, a sign-in created a session, and the error log gained one line (an AI title request timing out, which it also did before). No new account registered in that window, which matched the late hour but was checked anyway: the sign-up form creates an account from all four places that lead to it on a local production build of the deployed code, and a sign-up request built to fail on its email reached that check on production, so the username filter is not turning ordinary names away. The first new account after the deploy registered at 06:53 UTC. The owner clicked through the live site signed in and confirmed it works (10-11).

### Before deploying
- `bun run update` now installs the server's packages as well as the root's. Nothing else to run.
- First boot builds one index over `messages`, drops the old one, recreates the search trigger and adds `users.kept_token_hash`. Expect a few extra seconds before the server listens.
- Tabs left open from before the deploy show no typing indicators until they reload.
- Never run `drizzle-kit push --force` against production: five orphan table definitions were removed from `schema.ts`, and push would offer to drop the tables.

### Open questions: the default taken for each
None of these blocks anything. Each was settled the way the plan's own rule says (the recommendation, or no change in behaviour where there was none), and each is one line to change.
- **Vendor chunk names (D17): off.** The build behaves as before. `STABLE_VENDOR_CHUNKS=1 bun run update` turns it on and saves each returning visitor 130 KB gzip per deploy; the cost is that ten third-party chunk URLs stop changing, so a filter that blocks by URL keeps matching them, and the small module-loader chunk is left unobfuscated. `BUILD.md` has the details.
- **Cloud-save size limit: unchanged at 1 MiB**, because raising it costs upload and download volume. Saves larger than that have never synced (the handler would allow 4 MB, the server's body limit refuses them first). What did change: a save already over the limit is no longer uploaded just to be refused, which used to cost megabytes on every autosave of a large emulator save. To raise the limit, give `PUT /api/saves` a `bodyLimit` and raise `API_BODY_LIMIT_BYTES` in `src/lib/cloudSave.ts` with it.
- **Proxied-site cookies in cloud saves: kept.** They are how a proxy sign-in follows you to another device, so removing them removes a feature. They are stored as plaintext on the server, session cookies included. To stop that, add `__scramjet_controller` to `SKIP_DBS` in `src/lib/cloudSave.ts`.
- **Mod panel on the chat card (D16) and the Members "Select all N" bar: kept as they are.** D16's recommendation was to stop after the extraction; dropping "Select all N" would remove a feature.
- **Profile editor (D7):** answered in practice by the surface that was built.

### Closed by the owner on 10-11
- **Removing routes nobody calls (D20): dropped.** Every route stays. For the record, 30 of the 267 registered routes had no reference in any client code in this repository on 10-11, and that list visibly included routes with callers outside the client (the Stripe and LiveKit webhooks, the health and `/api/system/*` endpoints), which is why static search alone was never enough to delete on.
- **The Caddy cache rule: dropped from this plan by the owner on 10-11.** It was not applied and is no longer part of the audit; the rule stays documented in `BUILD.md` for whenever it is wanted. The live site met the precondition on 10-11 (a missing asset returns 404 with `no-store`, the page returns `no-cache`; a hashed asset still returned `max-age=14400`). Two lines inside the static `handle` block, before `file_server`: `@hashed path_regexp hashed ^/assets/[^/]+$` and `header @hashed Cache-Control "public, max-age=31536000, immutable"`, then `caddy validate`, a reload, and a check that a missing asset still says `no-store`.

## Baseline

| What | Today |
| --- | --- |
| First load, normal build | 22 chunks, 733 KB raw / 229 KB gzip as shipped (562 / 182 before obfuscation), plus 129 KB CSS (20 KB gzip) and about 113 KB of fonts |
| Fetched at idle on every visit | 526 KB raw / 186 KB gzip: the extension host and proxy runtime, whether or not the user has extensions ✔ |
| Proxy transport chunk | 3.7 MB raw / 1.6 MB gzip, holding both transports although a user only ever runs one ✔ |
| Opening chat | 20 to 24 requests and 2 sockets; the member list waits behind 4 sequential round trips ✔ |
| `public/elements` | 89 MB, 93 MB of it animated PNG decorations |
| Warm authenticated request | 0 queries, 2 HMACs. Already good |
| Code (at the audit) | `src` 56.8k lines, `server` 41.9k, `packages/monochrome` about 110k lines that shipped 0 bytes ✔ (removed since) |

The backend's remaining cost is not per-request overhead or the chat send path. It is a handful of single operations that block the whole process for 50 ms to seconds, and two more "one event makes every client refetch" herds of the kind fixed on 10-03.

## Decisions needed

These gate the items that reference them. Each has a recommendation; the plan assumes the recommendation unless told otherwise.

| # | Question | Recommendation |
| --- | --- | --- |
| D1 | Hono port: finish it or park it? | **Decided 10-10: park. Done.** The spec makes no performance claim, so parking costs no speed. |
| D2 | `packages/monochrome`: still used as a porting reference? | **Decided 10-10: remove if unused. Done.** Its only importer was the unwired visualizer. |
| D3 | Music visualizer (never wired in): ship it or delete it? | **Done with D2**, since it could not outlive the tree it imported from. It is in history up to `e74aba2`. |
| D4 | Octave and the SoundCloud stream resolvers: delete or keep dormant? | **Decided 10-10: delete. Done.** |
| D5 | Ads now ship in every SVG build (`d81b28a`), but through the build scripts; nothing in `src/` refers to them ✔. The old in-app ad gating (about 250 lines of constant-true branches ✔) is separate. Is it still needed for anything? | **Unsure (10-10).** Deleting it changes nothing a user or the SVG ads can see; it only matters if the old in-app "reduced mode" might return. |
| D6 | Will the Home dot-grid pointer effect be turned on again? It is the only use of `gsap` ✔ and is disabled. | Make it a static canvas and drop `gsap`. |
| D7 | Profile editing: inline click-to-edit with no mode (A), or one "Edit profile" panel with Profile, Appearance and Wearing sections beside a live card (B)? | **Unsure (10-10).** Not blocking: P2 to P7 are the same work under both. Decide after seeing those. |
| D8 | May the wallpaper image live on one device only, outside the settings blob and cloud save? | **Decided 10-10: probably yes.** P9 can go ahead. |
| D9 | Shop: put an item on automatically after buying it? | Yes. |
| D10 | Shop effect thumbnails: a still that animates on hover, instead of loading every full animation? | **Decided 10-10: yes. Done (`e86c729`).** |
| D11 | Members directory: may it lag up to 60 s behind a rename or ban, and may its filter become a server search with a short debounce? | Yes to both. |
| D12 | While the chat tab is in the background, may new messages appear in one batch when you return? | Yes. |
| D13 | May an unread dot arrive up to 2 s late and a typing indicator up to 1 s late? | Yes. |
| D14 | Staff wording: "Timeout" or "Mute", "Delete account" or "Terminate", "Reset avatar" or "Reset pfp"? | Timeout, Delete account, Reset avatar. |
| D15 | Mod actions as one form: may the owner-only "where should this show up" step become a pre-selected field in that form? | Yes. |
| D16 | One moderation sheet everywhere, with the chat profile card showing a single "Moderate" button? | Do the no-behaviour-change extraction now, decide the merge after. |
| D17 | Is renaming vendor chunks (react, motion, livekit, transports) on every deploy needed for filter evasion, or only the app chunks? | If only app chunks, stop restamping vendors: returning visitors skip about 130 KB gzip per deploy. |
| D18 | UI recipes: only about 10 to 35% of buttons, inputs and modals match the `CLAUDE.md` table. Enforce, or update the table? | Export the recipe strings from one file, add a "dense" row, migrate as files are touched. |
| D19 | `gtag` still loads at idle, and fonts and favicons still load from Google. `CLAUDE.md` listed monitoring SDKs and font CDNs as removed on purpose. Intentional? | **Decided 10-10: yes to both.** Google Fonts is wanted, to keep font bytes off our own bandwidth (see F15), and `gtag` is intentional. `CLAUDE.md` now says so. |
| D20 | Remove possibly-unused routes (about 290 lines) only after a 7-day production hit count? | **Decided 10-11: dropped.** Every route stays. The hit counts are still saved, should it be revisited. |
| D21 | One-off scripts that have run (`migrate-v2`, `scrub-remote-images`, `r2-backfill`, 820 lines) and plan docs for shipped work: delete? | Delete. |

Smaller questions are noted on the item they belong to.

## Phase 0: bugs found on the way

All small. Fix these first; several are user-visible.

| # | Bug | Where | Fix | Effort |
| --- | --- | --- | --- | --- |
| B1 | "Add email" nag dismisses itself, then opens Settings, which has no email field ✔ | `src/components/EmailNag.tsx:58`, `src/App.tsx:2740` | Open the `cherri://profile` tab instead; do not dismiss on click | S |
| B2 | Banner upload ignores Cancel: the server commits and deletes the old file at crop time, the client keeps a draft, and a later save can store a dead URL ✔ | `server/routes/users.ts:475`, `src/pages/Profile.tsx:1215,1168` | Update `user.banner` on upload success, as the avatar does; `saveHeader` sends only changed fields | S |
| B3 | A large wallpaper stops cloud save for good, game saves included: the push gets a 413 and is then recorded as pushed ✔ | `src/lib/cloudSave.ts:213`, `src/components/Settings.tsx:214` | Phase 2 item P9 (D8) | M |
| B4 | `cherri://settings`, `partners` and `youtube` are offered but are not routes, so each opens a second Home ✔. Shop, Achievements and Compat have no standalone route ✔ and reportedly 404 in split view; split view also drops the query string | `src/pages/Home.tsx:85`, `src/components/Suggestions.tsx:26`, `src/main.tsx:137`, `src/App.tsx:1876` | Delete the dead entries, make `cherri://settings` open the modal, add the three routes, keep the query | S |
| B5 | The mod panel opened from chat closes when any name is clicked, losing tab, filter and scroll ✔ | `src/pages/Chat.tsx:9112`, `src/components/ModTools.tsx:285` | Always use the slide-over sheet; offer "Open profile card" inside it | S |
| B6 | `bindProxyCookieSync` has no callers ✔, so cloud-saved proxy cookies are never applied | `src/lib/proxy/cookie-sync.ts:25` | Check git history for the intended call site, then wire it | S to M |
| B7 | Code that cannot see inside the closed shadow root: split-view divider drag ✔, music messages to split iframes ✔, the Assistant copy button, and one portal to `document.body` | `src/App.tsx:1167,1439,1482`, `src/pages/Assistant.tsx:309`, `src/components/music/TrackContextMenu.tsx:247` | Refs and `appRoot()`. Confirm each in a browser first | S each |
| B8 | Members directory shows a flat banner where the profile shows the uploaded one (it passes a different Plus check) | `src/pages/Members.tsx:103` | Falls out of X8 | S |
| B9 | Logging out leaves this browser's push subscription tied to the account; on a shared Chromebook the next user keeps receiving its mentions | `server/routes/push.ts:47` (unused DELETE), `src/lib/notifications.ts:118` | Unsubscribe on logout and on account deletion | S |
| B10 | `ChannelSettings` save and delete do nothing visible when the server refuses | `src/components/ChannelSettings.tsx:82-115` | Error banner recipe with the response's `error` | S |
| B11 | Games "Favorites N" counts all sources but lists only the current one | `src/pages/Games.tsx:666-724` | Count what resolves; say how many are in other sources | S |
| B12 | First-run tour promises DMs (removed), labels a games button under Music, and stays on top of the page it just opened | `src/components/Onboarding.tsx:41,55,142,199` | Fix the strings; the secondary button finishes the tour; backdrop click and Escape close | S |
| B13 | `src/lib/mediaSession.ts:176` contains a raw NUL byte ✔, so tools treat the file as binary. Likely the cause of grep skipping files | same | Write it as `"\u0000"` | S |
| B14 | Settings changed in the last two minutes revert when Games, Launcher or Emulator mounts, because the cloud-save pull restores an older copy | `src/lib/cloudSave.ts:58` | Skip the settings key on restore while local changes are unpushed | M |

To verify before scheduling (reported in passing, not traced): a password change does not revoke other sessions; rename does not lowercase the username although register does; `POST /api/auth/logout` reads `req.body` when there may be none; chat gap-fill after a long disconnect returns 50 rows and the client does not loop; a hidden chat tab counts as "viewing" the active room and suppresses its pings.

## Phase 1: quick wins that need no decision

### Do first: one schema function

| # | What | Where | Payoff | Effort |
| --- | --- | --- | --- | --- |
| X1 | **Done (`d6d3b61`).** `ensureDatabaseSchema()` and `runMigrations()` were the same 1,100-odd lines twice; the live body now lives in `migrate.ts` and `index.ts` calls it | `server/db/migrate.ts` | A schema change is two edits instead of three | S |

### Backend: stop blocking the process

| # | What | Where | Payoff | Effort, risk |
| --- | --- | --- | --- | --- |
| S1 | **Done (`82fdab9`).** Opening any profile counted every message that user ever sent, fetching each row to check its room. Now an index on `(from_user_id, room)` covers the count and it is cached for 10 minutes. No per-route rate limit was added: with the index and the cache the route is cheap, and the global limit still applies | `server/routes/users.ts`, `server/db/migrate.ts` | First boot builds the index with one scan of `messages` and drops the old single-column one | S to M, low |
| S2 | **Done (`a2e473d`).** One poll vote made every client in the room refetch the poll, and each refetch read every vote. The tally is built once per change, the frame carries the total and closed flag, non-voters update from the frame and reconcile 8 to 20 s later, voters refetch after a random 0.3 to 2 s | `server/routes/polls.ts`, `src/components/PollCard.tsx`, `src/lib/pollRefresh.ts` | A vote costs each open card at most one cheap request, spread out, instead of one each at the same instant | S + S, low |
| S3 | **Server half done (`e635517`).** Brief rows are cached per user id inside `briefUsers`. Still open, client half: seed `userMeta` from the member list and presence rows the client already holds, so the requests go too | `server/lib/userBrief.ts`, `src/pages/Chat.tsx:3135` | 3,000 to 4,000 queries per new speaker down to 3 or 4; with the client half the requests go too | S, low |
| S4 | **Done (`3ab2838`).** Password hashing and verification are async. A test asks every handler that checks a password to refuse a wrong one, because a missed `await` would accept any password and the compiler does not flag it | `server/lib/auth.ts` and its callers | A 17 to 43 ms stall per login (dev laptop figures) down to under 3 ms | S to M |
| S5 | **Done (`815ef8f`).** `LruCache` takes a `keyedByUser` flag; the economy and music caches opt out; the staff list refreshes on role changes only; the password-reset request no longer invalidates | `server/lib/userCache.ts`, `moderationHierarchy.ts`, `economy.ts`, `routes/roles.ts`, `routes/auth.ts` | Staff scan at most once a minute; no recount bursts | S, low |
| S6 | `/api/users/list` (about 14 MB at 66.7k users) is rebuilt on nearly every Members open because any user invalidation drops it. Expire by TTL only, load the badge joins unfiltered, add `Cache-Control` (D11) | `server/routes/users.ts:657` | An estimated 200 to 400 ms stall, at most once a minute instead of per open | S, low |
| S7 | Friends list runs one query per friend ✔; playlists run one collaborator query per playlist | `server/routes/friends.ts:29`, `playlists.ts:44` | N+1 becomes 2 | S, low |
| S8 | `GET /api/saves` parses and re-serializes a multi-MB blob on every mount. Splice the stored strings into the response | `server/routes/saves.ts:56` | Two parses and a stringify per mount | S, low |
| S9 | Role colour and top-role maps are rebuilt from a full join on every chat open; cache both as strings for 60 s. Batch the presence snapshot's badge lookups | `server/routes/roles.ts:92`, `presence.ts:276` | Two joins per chat open to none | S, low |
| S10 | The RSS watchdog reads `/proc/self/smaps_rollup` synchronously every 30 s. Read `RssAnon` from `/proc/self/status` instead (cost is suspected, not measured) | `server/lib/rssWatchdog.ts:37` | A periodic stall removed | S, low |
| S11 | The search trigger fires on any message update, not only content ✔. Channel delete, account retirement and purge run as single unbounded statements; a retired log channel is an estimated 20 to 40 s freeze. Narrow the trigger; batch the bulk writes with yields | `server/index.ts:431`, `routes/chat.ts:1059,2003`, `lib/retireUser.ts:82` | Rare multi-second freezes become short slices | M, low to medium: batched deletes are no longer atomic |
| S12 | Fan-out trims: send `user_meta` only to presence watchers, batch typing into one frame per room per second, widen the unread-marker window (D13) | `server/lib/userMeta.ts:56`, `routes/chat.ts:311,2251` | Fewer sends per event | S, low |

### Frontend: boot and idle

| # | What | Where | Payoff | Effort, risk |
| --- | --- | --- | --- | --- |
| F1 | Chat bootstrap awaits four stages in sequence ✔ and fetches presence and members twice. One `Promise.all`; a guard so the mount fetch and the socket-open fetch collapse; history gap-fill waits for the in-flight history | `src/pages/Chat.tsx:3011-3089,3572` | 2 to 4 fewer requests; members on round trip 1 instead of 4 | S, low |
| F2 | `/api/auth/me` has nine call sites in eight files ✔; mod access five, permissions four. Add `src/lib/me.ts` with single-flight getters and a refresh, with a test | listed in the audit | 1 request off boot and 1 to 3 off each page open; removes chat's first awaited stage | M, low to medium: stale `me` if a refresh is missed |
| F3 | `readSettings()` parses the whole blob on every call ✔, at least seven times during boot. Cache the parsed value against the raw string, with a test | `src/lib/settings.ts:373` | Largest for wallpaper users (est. 100 to 300 ms of boot) | S, low |
| F4 | **Done (`6ea504b`).** The extension host and proxy runtime loaded at idle on every visit. Now only when an extension is installed; the Extensions page and the proxy boot load them on demand. Browsers without `indexedDB.databases()` keep the old behaviour | `src/App.tsx`, `src/main.tsx`, `src/lib/installedExtensions.ts` | 186 KB gzip and its parse time off every visit for users without extensions | S, low to medium |
| F5 | Cloud save pulls the whole blob on boot and on every Games, Launcher and Emulator mount ✔, and the two-minute push runs while hidden. Single-flight the pull; skip the push when hidden | `src/lib/cloudSave.ts:155`, `src/App.tsx:994` | A blob download and full key rewrite per mount | S, low |
| F6 | A hidden chat tab still polls voice rooms every 60 s and the full member list every 300 s. Gate both like `useVisiblePoll` | `src/pages/Chat.tsx:3097,3550` | 1.2 fetches a minute per hidden chat tab | S, low |
| F7 | Reaction, edit and delete events for a message that is not loaded still produce a fresh array. Return `prev` | `src/pages/Chat.tsx:3335,3345,3367` | A full chat render avoided per such event | S, low |
| F8 | The composer forces a layout on every keystroke to auto-grow. Use `field-sizing: content` where supported | `src/pages/Chat.tsx:2859` | One forced reflow per keystroke | S, low |
| F9 | Two 1 Hz timers ignore visibility | `src/components/ActivityBadge.tsx:96`, `src/pages/Launcher.tsx:241` | 60 renders a minute each | S, low |
| F10 | Leftovers: skip the boot heartbeat when signed in; re-post the push subscription only when it changed; attach the character-mask observer only when it is on; let socket reconnects back off to 60 s and pause when hidden; probe pool mirrors in parallel; add `loading`/`decoding` to the remaining images | see the runtime audit | 2 to 3 requests per boot and a whole-tree observer | S each, low |
| F11 | **Done (`cf091c2`).** Split the transport chunk in two | `vite.config.ts` | 0.86 MB gzip off the default user's first proxy start | S, low |
| F12 | Load `fingerprintjs` on use, not on Chat and Login open ✔. Load the music command palette and `fuse.js` on first use | `src/lib/fingerprint.ts:1`, `src/pages/Music.tsx:90` | 15 KB gzip per chat open, about 12 KB per music open | S, low |
| F13 | Testimonials and pack emoji as WebP | `public/assets/img/testimonials`, `public/elements/emoji` | 92 KB off Home's first load, 130 KB on demand | S, low |
| F14 | **Done with F15 (`689d1d5`).** No `.woff` is emitted any more | `src/App.css` | 2 MB per build on disk, mirror and bucket | S to M, low |
| F15 | **Done (`689d1d5`).** Inter is linked from Google Fonts for the people who pick it. Adwaita Sans is not on Google Fonts and stays bundled. Not yet seen working in the SVG and S3 builds; by reading, nothing there blocks it | `src/App.css`, `src/lib/settings.ts` | 70 Inter files out of every build; an Inter user downloads 48 KB from Google instead of about 97 KB from us | M, low to medium |
| F16 | Adwaita Sans is second in the default font stack and its rules have no `unicode-range`, so any character SF Compact lacks (CJK, many symbols) makes a default user download a 158 to 171 KB file per weight from our origin. Seen in the browser check: one such file on the Home page. Give it the SF Compact treatment (a Latin cut plus `unicode-range`) | `src/App.css` | Probably the largest font cost left on our bandwidth | M, low to medium |

### Dead code and dependencies

| # | What | Payoff | Effort |
| --- | --- | --- | --- |
| X2 | Declare `esbuild` explicitly (it is already installed and imported by the build; flagged because of the no-new-dependencies rule), then remove `shaka-player`, `emoji-picker-react`, `node-emoji`, `twemoji`, `@types/twemoji`, `@mercuryworkshop/bare-mux` ✔, `tsx`, the server's unused type packages and `yt-search`, and the dead `manualChunks` lines. `playwright` now has no user in the repo except the gitignored perf bench: move it to `devDependencies`. (`hono` and `zod` already went with D1.) | About 120 to 170 MB of installs. No bundle change | S |
| X3 | Delete the unreachable Riptide engine: 11 files ✔, plus the names the build scripts still carry for a file that is never generated | 569 lines | S |
| X4 | Delete dead server constants ✔, dead helpers and the schema definitions of five orphan tables. The tables stay in existing databases, so never run `drizzle-kit push --force` against production afterwards | About 315 lines | S |
| X5 | Delete unreferenced files: `server/config/proxies.txt` ✔, `scripts/decomment.ts`, `scripts/bisect-memory.sh`, `scripts/strip-badge.ts` | 349 lines | S |
| X6 | **Done with D1 (`e74aba2`).** `linkAllow.ts` now imports from `request-ip` | 1 line | S |
| X7 | One session-token and auth-header helper (`localStorage.getItem("session_token")` appears at 50 sites in 23 files), and single copies of `fmtTime`, the progress store, `getFavs`, JSON storage readers, `clamp`, shell navigation and copy-to-clipboard | About 380 lines | S to M |
| X8 | One `bannerStyle`, `parseCardGradient` and username-style helper ✔ instead of three copies each. Fixes B8 | About 120 lines | S to M |
| X9 | Small dead exports, the unused `proxyFlags` setting, unused `.chat-mention` CSS, Vite template images, the never-running latency ping, the no-op lazy Home import ✔ | About 110 lines | S |
| X10 | `framer-motion` imports to `motion/react` (2); `red/green/yellow` classes to `rose/emerald/amber` (28 lines); README: remove 14 DM endpoints that no longer exist, document 41 live routes; fill the gaps in `.env.example` | Consistency and correct docs | S |
| X11 | Add `.claude` to the ESLint ignores (lint currently descends into four stale worktrees, 3 GB ✔) and confirm Tailwind is not scanning them | Faster lint, no stray classes | S |
| X12 | Hoist `requireActor` out of `moderation.ts` and use it in the other 21 route files. Unblocked now that the Hono port is parked. Medium risk: it touches every handler | About 250 lines | M |

Without any decision, Phase 1 removes roughly 2,900 lines.

## Phase 2: profile changes

Today "Edit profile" edits 3 of about 10 things that make up a profile. Bio and the new pronouns field are separate click-to-edit boxes, username and appearance sit at the bottom of the Account list, and decorations live in the Shop. The page has five different save models, and the only place that draws the finished card is the chat popover. No field can be written from two places, so this is one job split up, not duplicated code.

| # | What | Effort, risk |
| --- | --- | --- |
| P1 | B1 and B2 | S |
| P2 | An "Edit profile" button on your own chat card and on your own public profile; relabel the quick link that says "Settings" but opens chat | S, low |
| P3 | Move card gradient and username style out of "Account" into an "Appearance" section under the header, with a row that opens the Shop for decorations, effects and tags | S, low |
| P4 | Confirm before a rename (a typo locks the name for 14 days), show "Password changed", make Enter save and Escape cancel | S, low |
| P5 | One `InlineEditRow` for bio, pronouns, username, password, email and delete (six separate hand-written edit blocks today ✔); proper error and success styling on the gradient and name-style rows | M, medium. About 150 to 180 lines and 20 state hooks removed |
| P6 | Shop: an "Owned" filter, and put the item on after buying (D9) | S, low |
| P7 | Move the profile card (about 135 lines) out of `Chat.tsx` into its own component and use it as a live preview on Profile and as the public profile header | M, medium |
| P8 | The single editor (D7, option B): one panel with Profile, Appearance and Wearing sections beside the live card, one Save for text and colour, uploads and equips immediate and labelled as such | L |
| P9 | Wallpaper image stored under its own device-local key, out of the settings blob (D8); migrate existing ones on first read. Fixes B3 and makes every settings write small again | M, medium |
| P10 | Drop three redundant requests per Profile open (a second avatar write, a second `/api/auth/me`, a full cloud-save download to show a timestamp); unsubscribe push on logout (B9) | S, low |

P2 to P6 can ship on their own and already make profile changes noticeably simpler. P7 and P8 are the real redesign.

## Phase 3: shell, chat and mod UX

| # | What | Effort, risk |
| --- | --- | --- |
| U1 | B4, then one page registry feeding the sidebar, Home drawer, address-bar suggestions and standalone routes (four lists today, drifted) | S then M |
| U2 | B5 | S |
| U3 | Label the shell toolbar (18 buttons, 2 labels, no tooltips ✔). Back, Forward and Fullscreen do nothing on internal tabs: disable them or wire them (U9) | S, low |
| U4 | Replace the hand-rolled confirm and prompt modals in App, Music and Assistant with `confirmDialog`/`promptDialog`; make Escape close every modal (most do not today) | M, low. About 240 lines |
| U5 | B12; a visible "Create account" on Home when signed out; the shell notices a login without a reload | S each |
| U6 | Chat: a "…" on channel rows for everyone (mute and mark-as-read are right-click only today); left-click a voice participant for volume; hide the network picker while it has one option | S, low |
| U7 | Dead ends: Add friend and Block on the public profile page; "New playlist" in the empty add-to-playlist popover | S each |
| U8 | One staff vocabulary (D14); B10 | S |
| U9 | Navigation inside an internal tab reported to the shell, so Back, Forward and Reload behave like a browser | M, medium |
| U10 | Mod actions as one form (D15): ban goes from 3 to 5 dialogs to 1, timeout from 2 or 3 to 1 | M, medium: every staff action passes through it and there are no tests today |
| U11 | "New channel" becomes a create mode of `ChannelSettings` | M. About 190 lines out of `Chat.tsx` |
| U12 | Moderation panel moved out of `Chat.tsx` unchanged (about 650 lines), then merged with the mod sheet (D16) | M, then L and medium to high |
| U13 | A Roles tab in the mod panel; the track context menu rebuilt on the shared `ContextMenu`; Chat and Music groups in Settings listing muted channels and the music source | M |
| U14 | Recipes (D18) | M |

## Phase 4: larger performance work

| # | What | Effort, risk |
| --- | --- | --- |
| L1 | One notify socket per tab instead of two ✔ (a small bus owned by `ActivityReporter`; needs an unsubscribe frame on the server) | M, medium |
| L2 | Hidden chat tab buffers stream frames and applies them on return (D12) | M, medium |
| L3 | Members directory paged and searched on the server (D11) | L, medium |
| L4 | **Done (`e86c729`).** Stills for Shop effect thumbnails (D10) | M, low to medium |
| L5 | Vendor chunks keep their names across deploys (D17) | S to M |
| L6 | Chat send in one transaction: 7 fewer reads, 1 commit instead of 3. Low priority; the send path is not where the time goes | M, medium |
| L7 | One install: merge `server/package.json` into the root so a new server dependency cannot miss production. Needs a planned deploy | S to M, medium |
| L8 | Still open from 09-29: immutable cache headers in Caddy, and the body limit on `PUT /api/saves` | S |
| L9 | Only if wanted: the S3/SVG build inlines every lazy chunk (6.2 MB raw); transports as binary wasm; decorations as animated WebP (about 11 of 93 MB) | L |

## Phase 5: bloat gated on decisions

| Decision | What goes | Lines |
| --- | --- | --- |
| D1 | **Done.** Hono port, with the duplicated IP and crypto modules and the mirror rule in `CLAUDE.md` | 7,453 incl. docs |
| D2, D3 | **Done.** `packages/monochrome` and the visualizer | 116,473 |
| D4 | **Done.** Octave and the SoundCloud stream resolvers | 990 |
| D5 | Ad remnants | about 250 |
| D6 | Dot-grid effect and `gsap` | about 250 |
| D20 | Routes with no caller, after the hit count | about 290 |
| D21 | One-off scripts and old plan docs | 820 + 882 docs |

## Checked and fine

Do not send anyone back to these: the Settings modal (one autosave model); report-a-message and join-voice flows; the report assistant; the activity console; presence, voice-roster and activity paths; warm auth caching; SQLite pragmas; image processing limits; message history queries; the music progress store and EQ; lazy loading of livekit, lyrics and the proxy transports; hover-gated avatar decoration stills. `LazyMotion`, further `lucide` splitting and obfuscator tuning were measured or reasoned as not worth doing.

## Working through it

- One item per commit. Before each: `bunx tsc --noEmit -p tsconfig.app.json`, `bun run lint`, `bun test` for the area. UI items are checked in the `cherri`, `light` and `mono` themes.
- Known baseline, so compare counts instead of expecting green: `bun run lint` already reports findings on `main` (20 in `server/routes/music.ts` alone); `tsc` on `server/` reports 28 errors, none new; 2 cache-sweep tests in `bun test server` fail on macOS.
- This machine has no `yt-dlp`, so music playback cannot be verified end to end locally.
- New logic in `src/lib` or `server/lib` gets a test (F2, F3, S3, S5, the form validation in U10).
- X1 lands before any item that changes the schema.
- Deploy notes: S1 builds an index on first boot (one scan of `messages`, before the server listens) and drops the old one; D1 removed three packages from `server/`, so run `bun install` there; X2 and L7 need `bun install`; S4 should be watched on the lag sampler after deploy.
- Browser checks: the `fullstack` preview works on port 2000. A fixture script that inserts test users and mints tokens with `createAccessToken`, then sets `localStorage.session_token`, is enough to log in; remove the fixture afterwards.
- Suggested order: Phase 0, X1, the backend table, the frontend table, dead code, then Phase 2.
