
hi! i, x8rr, am the original author of a major portion of this source. i founded cherri in november 2025, and released cherri v3 in august 2026. however, on september 10, 2026, i sold cherri to 4xmq/akane/rah, who owns fern. over the course of 3 months, i was progressively removed from the repo, the vps, and other aspects of the website. furthermore, fern v2 was also held on this repo shortly after acquisition, because fern v2 is just cherri v3 with layout and color tweaks. feel free to do whatever you would like with this code. cheers!

p.s. i recommend checking out what i like to call the "cherri fed panel"

privacy concerns in this repo:
- owners can log into any account and act as them
- people with panel access can see your browser history, music history, game history, chat history etc
- eligible staff can collect your isp, ip, hardware id, and a LOT more fingerprinting about you
- there is probably more

outside of the repo, in the current day cherri version, eligible staff CAN see your browser extensions to better profile you.

---

# Cherri v3

A browser-style web shell and music player. React + TypeScript frontend, Bun + Fastify backend, SQLite via Drizzle, deployed behind Caddy.

## Fern is Cherri with a reskin

Fern is not a second app. It is this exact tree built with `BRAND=fern`: the same features, the same backend, the same accounts and the same tokens, under a different shell and skin. The differences are a different top bar and sidebar layout (`src/v2/`), a different accent and type, and a different set of backend profiles. Everything else, including every API route in the reference below, is shared, so a fix or feature in Cherri lands in Fern unless a line is explicitly gated on `__FERN__`.

The `fern-v2` branch is the earlier line of Fern work. Everything on it is already part of `main`, and it is kept only as a reference. Work continues on `main`, so when the two disagree, `main` is right. See `docs/design-fern.md` for how the look is layered on top of Cherri's.

## Getting started

Requires [Bun](https://bun.sh) 1.3+.

```bash
bun install
bun run dev:fullstack        # frontend (Vite) + backend (Bun) together
```

The SVG and S3 builds need your own backend profiles. Copy the template and fill in the `REPLACE-ME` values; the real file is gitignored:

```bash
cp backends.example.json backends.json
```

Common scripts:

| Script | Purpose |
| --- | --- |
| `bun run dev:frontend` | Vite dev server only |
| `bun run dev:backend` | Bun/Fastify server with `--watch` |
| `bun run dev:fullstack` | Both, via `concurrently` |
| `bun run dev:fullstack:host` | Same, but binds Vite to `0.0.0.0` |
| `bun run build` | Production build in `dist/`: plain `vite build`, then `build/postbuild.mjs`. It does not type-check; run `bunx tsc --noEmit -p tsconfig.app.json` for that |
| `bun run build:svg` | Build the single-SVG CDN / S3 target into `svg/` (see `BUILD.md`) |
| `bun run lint` | ESLint over the repo |

## Project layout

```
src/          React frontend
server/       Bun + Fastify backend
  routes/     Route handlers (one file per feature area)
  lib/        Auth, permissions, realtime, moderation helpers
  data/       Drizzle schema + SQLite database
  config/     Static catalogs and constants
  stratus/    Cloud-gaming session core
public/       Static assets served as-is
build/        Post-build pass and the S3 loader (see BUILD.md)
scripts/      Build/tooling scripts
livekit/      LiveKit-related server bits
```

## Credits

The in-app proxy engine is [Scramjet](https://github.com/MercuryWorkshop/scramjet) by Mercury Workshop (AGPL-3.0, `@mercuryworkshop/scramjet`). The app's own copy says "Proxy engine" because the build scrubs the name from shipped text.

---

# API Reference

All endpoints are served under `/api/*` by the Bun/Fastify backend (default port `2001`, `BACKEND_PORT` to override). Auth uses a bearer access token with an `HttpOnly` refresh cookie. Access tokens live as long as a session, so a kick or a password reset (`POST /api/mod/kick`, `POST /api/mod/reset-password`, `POST /api/auth/reset`) also refuses every access token issued up to and including that second (`users.tokens_valid_after`, unix seconds, read through the cached user row). Unless noted otherwise, `Unauthorized` responses are `401`, permission failures are `403`.

## Table of contents

- [System](#system)
- [Auth](#auth)
- [Users & profiles](#users--profiles)
- [Rate limits](#rate-limits)
- [Presence & members](#presence--members)
- [Friends](#friends)
- [Blocks](#blocks)
- [Roles & permissions](#roles--permissions)
- [Custom badges](#custom-badges)
- [Shop & economy](#shop--economy)
- [Casino](#casino)
- [Leaderboards](#leaderboards)
- [Playables](#playables)
- [Moderation](#moderation)
- [Chat (channels, categories, messages)](#chat)
- [Push notifications](#push-notifications)
- [Voice / LiveKit](#voice--livekit)
- [Watch parties](#watch-parties)
- [Playlists](#playlists)
- [Music taste](#music-taste)
- [Music](#music)
- [Search suggestions](#search-suggestions)
- [Giphy](#giphy)
- [Link check](#link-check)
- [AI chat](#ai-chat)
- [Emulator (ROMs + arcade)](#emulator)
- [Game library (gmshelf)](#game-library-gmshelf)
- [Games library](#games-library)
- [Cloud saves](#cloud-saves)
- [Billing](#billing)
- [Inbound mail relay](#inbound-mail-relay)
- [Chrome Extensions marketplace](#chrome-extensions-marketplace)
- [WebSocket streams](#websocket-streams)
- [Not found](#not-found)

---

## System

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/site/proof` | `?n=<32 lowercase hex>` → plain text, an HMAC of the nonce under a key derived from `JWT_SECRET` (`siteProof()` in `server/lib/auth.ts`); `400` for anything else. `Cache-Control: no-store`. Public: it is how the link rule tells that a linked host fronts this backend (see [Messages](#messages)). |
| GET | `/api/ping` | Backend probe for portable (CDN / S3) builds. Returns `{ ok: true }`, `Cache-Control: no-store`. CORS follows `CORS_ORIGINS` like any other route, on purpose: a host that does not allow the page's origin must look unreachable to the pool probe. |
| GET | `/api/system/ping` | Health check. Returns `text/plain` `server OK`. |
| GET | `/api/server/ping` | Alias of `/api/system/ping`. |
| GET | `/api/system/ip` | Returns `{ "ip": "…" }`: the visitor's address as the server sees it, behind Cloudflare or an edge proxy. |
| GET | `/api/geo` | Public. `{ country: "US" \| null, state }` for the ad script (it replaces the vendor's `geo.js`): Cloudflare's `CF-IPCountry` and `CF-Region-Code` (the latter only with Cloudflare's visitor location headers on), else the IP cache for the visitor's address (never a live lookup), else `null`. `Cache-Control: no-store`. |
| GET | `/api/health` | Public, 120/min. `{ status: "ok" \| "degraded", db: boolean, uptimeSec }`; `503` when the database does not answer. `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`. |
| GET | `/api/system/memory` | Owner only, or any caller on loopback with no token; anyone else gets `404`. Query: `gc=1` forces a full collection first and reports what it freed. `{ uptimeSec, gcFreedMb, rssMb, heapUsedMb, heapTotalMb, externalMb, arrayBuffersMb, native, realtime, caches, musicStreams, ytDlp, requests, eventLoop }`; `native` is read from `/proc`, so it is empty off Linux. |
| GET | `/api/system/heap` | Same gate. Live JS objects by class, from a heap snapshot taken synchronously: `{ totalObjects, stride, rssMb, top: [{ cls, count, mb }] }` (the 25 most numerous). `501` when the runtime cannot snapshot. |
| GET | `/api/system/smaps` | Same gate. The 12 largest mappings in `/proc/self/smaps`: `{ rssMb, top: [{ label, rssMb }] }`. `501` off Linux. |

---

## Auth

Access tokens go in the `Authorization: Bearer …` header. Refresh tokens are set as an `HttpOnly` cookie by register/login/refresh and cleared by logout/delete.

### `POST /api/auth/register` — rate-limited 5/hour per device id, 5/hour per IP without one, 60/hour per IP in all

**Body:** `{ username, password, fingerprint?, hardware?, email?, d?, chk?, acceptTerms? }`

- `chk`: the pass from the [browser check](#browser-check). A build that can run the check always sends the field, empty until it has a pass, and is answered `403 { error, check: "signup" }` once the form itself is valid; it runs the check and sends the request again with the pass. A request with no `chk` field at all is a build from before the check and is let through with a `no_check` signal, until `CHECK_REQUIRED=1`. With the package missing nothing is asked for.
- `acceptTerms`: sent by the sign-up form, which shows the agreement line above its button. Any truthy value records the current terms version and the time on the account. Without it the account gets asked (see [`POST /api/auth/accept-terms`](#post-apiauthaccept-terms--rate-limited-10minute)); it is never refused, so an older build can still sign up.
- Username: 1–24 chars, `[A-Za-z0-9_]`, stored lower-cased.
- `email` is optional and must look like an address when sent (`400` otherwise).
- Username must not hit the chat [word filter](#word-filter) while it is switched on: `400 "That name isn't allowed."` (see below).
- Password: ≥8 chars.
- Rate limit: counted per browser when the request carries a signed device id (5 an hour), and per IP when it does not (5 an hour). Every attempt from one IP (an IPv6 address as its /64) also counts toward 60 an hour whatever device id it carries, since `POST /api/device/hello` hands out a new id per call; loopback is exempt. Over either limit is `429`. Behind it, accounts actually created from one network are capped per hour: 5 on an ordinary network, 60 on a school or shared one (`403`, below).
- Rejected up-front if the caller's device is banned (`did:`, `hw:` or legacy `fingerprint` key, see [Device ids](#device-ids-and-the-d-payload)), or while sign-ups are paused (see [Lockdown](#lockdown)).
- Also refused with `403` from Tor, or a VPN, proxy or other hosting network (a vpn or proxy flag refuses only on a hosting network, or for a VPN whose operator proxycheck.io names; on a home, business or school line it is recorded and nothing more, a school network or school web filter is never treated as hosting, and a hosting network refuses only when it is AWS, Google Cloud, Azure or a VPN host such as Datacamp or M247; another known cloud or VPS provider such as DigitalOcean or OVH is let in with the `cloud_hosting` signal, which marks the account watched), when the network is over its hourly cap, and, once `risk_mode` is `enforce` (in `log` it only marks the account watched), from a browser linked to a currently banned account, or (enforce only) from a network closed after ban evasion (`"New accounts can't sign up or post from this network right now."`, see [Risk](#risk)). The message is shown to the user as is. The network refusals end in `(ref xxxx)`, a short code staff look up in the risk console; the device-ban refusals carry the ban's reason (or "This device is banned from this site.") and no ref. Every check fails open: a lookup that errors lets the sign-up through.
- `d` is the device report (see [Device ids](#device-ids-and-the-d-payload)). Optional, and a missing, oversized or malformed one is ignored rather than refused.
- `fingerprint` is the device id the client computes: the FingerprintJS visitor id hashed with a random id the browser keeps in storage (`cherri_device`), because identical, identically managed laptops all produce the same visitor id (one sat on 263 accounts across 495 IPs). `hardware` is that bare visitor id; a live device ban on it that was shared by at most 10 accounts is copied onto `fingerprint` before the ban check, so bans placed before the salt kept working for the device that earned them, while a ban that had landed on a whole classroom is left behind.

**Response:** `{ token, user: { id, username, display, pfp, badges }, did? }`. `did` is the signed device id the client should keep, present when the server minted one or the request's id came from somewhere other than `d` (its cookie, an older store). The access token carries the raw id as a `did` claim.

**Errors:** `400` missing/invalid fields, `403` banned, refused by the network or link checks above, or sign-ups paused, `409` username taken, `429` rate limited. A refusal that minted an id still returns it as `did`, so the browser's next try counts against the same one.

### `POST /api/auth/login` — rate-limited 10/minute

**Body:** `{ username, password, fingerprint?, hardware?, d?, chk? }` → same response as register, `did` included. `d` is read the same way; the risk checks on a sign-in run after the reply goes out and never refuse it. `401` on bad credentials. A watched account, while puzzles are configured, is answered `403 { error, check: "login" }` after its password is accepted and has to send a `chk` pass from the [browser check](#browser-check) (same old-build rule as register). `403 { error: "Your account is scheduled for deletion" }` while a self-deletion is pending (checked after the password).

### `POST /api/auth/refresh`

Uses the refresh cookie (or `{ refreshToken }` in body). Rotates the refresh token and returns a fresh access token + user; the new token keeps the `did` claim of the one it replaces. `401` when there is neither or the session is gone.

### `POST /api/auth/logout`

Deletes the refresh session named by the cookie (or by `refreshToken` in the body) and clears the cookie. Returns `{ success: true }`, also when there is neither: the web client sends no body, and without the cookie there is no session to delete.

### `POST /api/auth/delete`

**Body:** `{ password }`. After re-verifying the password, schedules the account for deletion in 7 days and returns `{ success: true }`. Right away it signs the user out everywhere (`revokeAllSessions`, plus a `terminated` push), removes them from voice, and refuses sign-in while the deletion is pending. The account and its posts stay until then, so staff can still open the profile and ban. Staff review it under `/api/mod/deletions`; a 10-minute sweep deletes it once due. `403` on wrong password.

### `POST /api/auth/device` — rate-limited 10/minute

**Body:** `{ fingerprint?, hardware?, d? }`, as at sign-in; it needs a `fingerprint` or a usable `d`. Records the device the signed-in user is on now (`users.last_fingerprint` and `user_devices`) and carries a ban on `hardware` the same way sign-in does. The web client sends it once a day per account and browser, so a change in how fingerprints are made reaches the moderation tables without waiting for the next sign-in.

**Response:** `{ ok: true, success: true, did?, token? }`. `did` is as at sign-in. `token` is a re-issued access token that carries the device id, returned only when the token on this request has none (a session from before device ids) and the server has an id for the browser; the client swaps it in, and the old client ignores it. `401` without a session; `400 "Invalid fingerprint"` on an oversized id or with neither a `fingerprint` nor a usable `d`.

### `POST /api/device/hello` — 30/minute per IP

Public. **Body:** `{ have: string[] }`, the signed device ids the browser's stores hold, at most 4, each at most 200 characters (`400 "Invalid device list"` for more, or for something that is not a list). **Response:** `{ did }`, the signed id to keep: the one with the oldest valid timestamp among `have` and the `cherri_dev` cookie, else a newly minted one. Ids that do not verify are skipped. Taking the oldest means clearing one store cannot give a browser a fresh identity while another still holds the old one. Writes nothing to the database. It needs only `Content-Type`, so it works cross-origin: the stores, not cookies, carry the ids there.

### Device ids and the `d` payload

- A **device id** (`did`) is a server-minted UUIDv7 naming one browser profile; its age is the timestamp in the id. The client keeps the **signed** form, `<uuid>.<signature>` (the same cookie signer as the presence visitor ids), so it cannot claim an id it was not given: a ban on an id it picked would land on someone else's browser. The database and the access token hold the raw uuid. Only version 7 ids count, so a visitor id (version 4, same signer) cannot pass as one.
- A request's id is read from `d.did`, else a `did` body field (AI-chat guests send only that), else the `cherri_dev` cookie (`Path=/api`, own-domain builds). Register, login and `/api/auth/device` hand back `did` when it should change what the client stores; the client adopts it.
- Access tokens carry the raw id as a `did` claim. A refresh (and `GET /api/auth/me` when it rotates tokens) keeps the claim from the token it replaces, else uses whatever the request still holds.
- Rows in `user_devices` and `hardware_bans` are typed: `did:<uuid>`, `hw:<visitorId>` (the FingerprintJS id or its `fb_…` fallback), or a bare 64-hex legacy salted fingerprint. `user_ips` also gets one IPv6 `/64` row per IPv6 address, keyed `<prefix>::/64`.
- **`d`** is a base64url UTF-8 JSON object. The client caps itself at 3 KB; the server ignores one over 8 KB, one that is not base64url or JSON, and one whose `v` is not `2`. Every field is the client's word: unknown keys are dropped, strings cut to length, numbers clamped, and a field of the wrong type reads as empty. Never sent: anything the user typed.

| Field | Meaning |
| --- | --- |
| `v` | always `2` |
| `did` | the signed id as the client stores it, or `""` |
| `lg` | the legacy salted fingerprint (64 hex) when `cherri_device` existed before this page load |
| `hw` | FingerprintJS visitor id, or the `fb_…` fallback |
| `s` | which stores held the id at boot, before re-seeding: 1 localStorage, 2 IndexedDB, 4 Cache Storage, 8 cookie |
| `ua` | `navigator.userAgent` (≤300 chars) |
| `ctx` | browser context: `gpu`, `tz`, `locale`, `scr` (`WxH`), `dpr`, `cores`, `mem`, `net`, `fr` (top, same-origin frame, cross-site frame), `ao` (ancestor origin), `qb`/`ub`/`jh`/`lk` (log2 of storage quota, usage, JS heap limit and localStorage key count), `plat`, `mob` |
| `c` | component name → 8-hex hash, max 64 |
| `hm` `hb` `hp` | 16-hex aggregate hashes of the machine-class, browser-class and profile-class components |
| `x` | tamper bits: UA/platform mismatch, chrome-object mismatch, patched navigator getter or `Function.toString`, webdriver or empty languages, GPU contradicting the OS, `Date` against `Intl` time zone, mobile UA with a fine pointer |
| `e` | components that errored, max 32 |
| `f` | form trace, register and login only: `{ t0, t1, kd, pc, fc, pm, it }`, the times to first input and to submit and counts of key downs, pastes, focus changes and pointer moves, and whether a browser or a script submitted it |
| `tm` | ms spent collecting |

### Browser check

A page from the ahki package (cloned to `vendor/ahki` by `scripts/ahki-sync.sh`, none of it in this repository) that the client opens in a frame (`src/lib/check.ts`). It takes its own fingerprint, reads bot signals, scans for installed extensions and, when asked, shows a GeeTest puzzle. Results go to the package's own SQLite file (`AHKI_DB`), not the main database. Without the package every route below answers `404`/`503` and nothing is gated. Served by the api workers too: nothing is held in the process.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/check/gate` | Asked by the front proxy (Caddy `forward_auth`) before it serves a site's page. `204` when the request's `_cv` cookie is a valid gate pass matching the browser/OS family (or the check is off); otherwise `401` with the gate page (`private, no-store`), which the proxy sends in the site's place with a `200`. Obvious scrapers, held IPs, and cached refused cloud IPs receive a static educational page matching the sticky daily cover; filter-vendor and `*.site.com` referrers override existing passes, serve the full concrete curriculum page, and set a decoy-pin `_cv` cookie (400-day rolling + persisted SQLite pin for `*.site.com`). Not rate limited. |
| GET | `/api/check/wisp-gate` | Asked by Caddy (`forward_auth`) before upgrading `/socket*` to the LAN wisp pool. `204` when the upgrade carries a valid `/socket/s/<token>/` ticket (verified against `WISP_TOKEN_SECRET`) or a valid same-origin `_cv` cookie (or when wisp tickets/ahki are off); `403` otherwise (never HTML). Not rate limited. |
| POST | `/api/check/wisp-token`, `/api/t/w` | 600/minute per IP. Mints a short-lived signed Wisp handshake ticket (default 30 min, signed with `WISP_TOKEN_SECRET`) for a request carrying either a valid `_cv` cookie or a fresh `wisp`/`gate` check `pass`. Accepts either masked protobuf (`application/x-protobuf`, always answering `200` with a size-padded protobuf envelope) or legacy JSON (`{ pass?, d? }` → `{ status: "ok", token, exp }`, `{ status: "off" }`, `401 { error, check: "wisp" }`, or `403`). |
| GET | `/api/check/page`, `/api/t/p` | The check page. Frameable from any origin. `#s` runs it with nothing drawn. |
| GET | `/api/check/a/:file`, `/api/t/a/:file` | Its scripts: the per-build randomized single-bundle check module (and legacy `check.js`, `tmark.js`). |
| GET | `/api/check/list`, `/api/t/m?v=<version>[&p=deep][&b=1\|2]` | The extensions to scan for, as ids and file paths (no names): the core every check scans, or with `p=deep` the long tail and the hidden ones only the deep check (`sync`) fetches. `b=2` serves the active per-build-key masked protobuf list, `b=1` serves the legacy-key protobuf list, and omitted returns JSON for older cached scripts. Immutable when `v` is the current version. |
| POST | `/api/check/start`, `/api/t/s` | 600/minute per IP. Accepts either masked protobuf (`application/x-protobuf`, always answering `200` with a size-padded protobuf envelope, trying the per-build rotated key then the legacy key) or legacy JSON `{ purpose: "signup" \| "login" \| "sync" \| "daily" \| "gate" \| "wisp", d?, s?, ref?, path?, e?, v? }` → `{ status: "challenge", token, trace, task: { p?, ext?, timed?, captcha?: { id, type, script, api? } } }`, or `{ status: "blocked", decoy? }` for a `sync`, `gate` or `wisp` start from a refused host (AWS, Google Cloud, Azure, VPN hosts) and a `gate`/`wisp` start from an address held for failing it (below). `daily` needs a session (`401`); `sync` and `wisp` do not. |
| POST | `/api/check/finish`, `/api/t/f` | 600/minute per IP. Accepts either masked protobuf (`application/x-protobuf`, always answering `200` with a size-padded protobuf envelope for pass, fail, and decoy) or legacy JSON `{ token, r, s?, ref?, path? }` → `{ status: "success", pass }`, or `403 { error, status: "fail", decoy? }` when a puzzle that was asked for is unsolved or, for `signup`, `login`, `daily`, `gate` and `wisp`, the browser is automated or fails the execution proof. |

- The challenge and the pass are signed tokens (key derived from `JWT_SECRET`): the challenge lasts 5 minutes, the pass 10. A pass is tied to its purpose and to the request's device id (its IP without one).
- Puzzles need `GEETEST_ID` and `GEETEST_VALIDATE_URL`. The solved `lot_number` is checked with `GET <GEETEST_VALIDATE_URL>?lot_number=..&key=<GEETEST_VALIDATE_KEY>`, which answers `{ result: "success", captcha_type }`; the type has to be the one asked for. If that server cannot be reached the person passes and the check is stored as unverified.
- The puzzle type follows risk (`GEETEST_TYPES`, default `slide,icon,winlinze`): a sign-up gets the first, the second when its browser sends no device report, hides behind a VPN or relay, shows tamper bits or sits on a banned hardware hash, and the third on a banned device id. A flagged sign-in and a watched account's report get the third.
- `daily` needs a session and always asks for the first (mildest) puzzle. It is what a feature behind the day's puzzle sends people to: `aiGate` (`/api/ai/chat`, `/api/ai/title`, `/api/ai/music/playlist`, `/api/ai/music/dj`) answers `403 { error, check: "daily" }` when the account's last solved puzzle of any kind is more than 24 hours old. Only for a request whose body carries `chk` (the assistant and the playlist maker send it; DJ lines and titles do not, so they are never interrupted) or with `CHECK_REQUIRED=1`, never for staff, and never while puzzles are not configured. The client solves it and sends the request again (`gatedFetch` in `src/lib/check.ts`). To put another route behind it: `if (dailyCheckDue(me.id, req.body)) return reply.status(403).send({ ...DAILY_CHECK })` from `server/lib/check.ts`.
- The gate: the front proxy asks `/api/check/gate` before serving the app's page on the sites, so a browser without a pass gets the gate page (the check page standing alone at the site's URL) and never the app or its bundle names. Passing a `gate` check (`purpose: "gate"`: those hosts refused, a puzzle per `AHKI_GATE_CAPTCHA`, and a fail on what a person's browser never shows: webdriver, a headless user agent, a driver's or a scripted browser's globals) sets `_cv` (`HttpOnly; Secure; SameSite=None; Partitioned`, `AHKI_GATE_HOURS`, default 24) and the page reloads into the site. The API, sockets, uploads and the CDN copies are not gated. If the gate cannot answer, the proxy serves the site.
- An address whose gate checks fail on those signals 5 times within 15 minutes gets `{ status: "blocked" }` for its gate starts for the next 15 minutes (per process, the package's `gateHeld`). Never a school's or a mobile carrier's address, and never one whose network could not be looked up: one driven browser must not shut out everyone behind the same NAT. Sign-up, sign-in and daily checks are not held.
- `sync` works signed out too, but the shell (`syncCheck` in `src/lib/check.ts`) only makes it for signed-in browsers: out of sight once a day on the sites, which the gate has already checked, and on a CDN copy in view once after an update, then out of sight. Its `start` answers `{ status: "blocked" }`, which the page shows as its failure screen, for a visitor on a refused host (the sign-up rule's `datacenter` reason: an AWS, Google Cloud, Azure or VPN-host ASN that is not a school, a school filter or allowlisted). Other clouds are not refused.
- Every check is stored with what is known of its network (`network` in the owner view: provider, type, school, hosting/VPN/proxy/Tor, place). For a page load that comes from `server/lib/ipLight.ts`: the proxycheck cache, else `IP_LIGHT_URL` (ip-api.com through the captcha proxy, cached a day per address, given 15 s), and a metered proxycheck lookup to confirm an address that looks like a server on one of those networks before refusing it, or in place of the cheap source when it does not answer in time (it then rests a minute, and visits go straight to proxycheck). A lookup that fails, or a proxycheck over its budget, refuses nobody.
- Every check is also written to ClickHouse when `CLICKHOUSE_URL` is set (`<CLICKHOUSE_DB>.checks`, one row per finished check, per gate challenge handed out (`event = 'start'`) and per refused visit, with the network's fields and the site in columns). The SQLite file keeps only the latest row per browser profile, which is what the app reads. The owner's Scrapers list (`/api/mod/risk/scrapers`) reads the history back.
- Everything fails open: a route that throws answers `503` (the page lets the person on), a cheap IP lookup that fails is asked of proxycheck and, past its budget, classifies nobody, an unreachable validation server or a puzzle the page could not show passes (stored as `<type>:unverified` / `<type>:unavailable`), and a ClickHouse or store write that fails loses nothing the app needs. Each is logged as one line a minute per kind: `grep -h "check-fail" logs/*.log`.
- `sync` asks for a puzzle only from a watched account that has not solved one in the last 14 days; bot signals never fail it.
- A sign-up whose browser profile (the check's fingerprint plus its extension set, when it has two or more ordinary extensions and at most 10 accounts share it) is also a banned account's gets the `linked_banned_ext` signal (40). The same link found on a signed-in account's report is written as a `device` risk event.
- The stored checks are also alt links (`classifyLinks()` in `server/lib/userDevices.ts`), in the dossier, the ban dialog's suggestions and on sign-up and sign-in, read through the package's `related`: a distinctive browser profile is `ext`, strong on 3 accounts or fewer and possible on more (up to 10) or when any check on it came from ChromeOS or a school's network; the check's fingerprint and GPU without the extensions is `tm`, possible only, on 3 accounts or fewer and never such a fleet image; and a device id the check saw counts as one the device report did (`did`). On sign-up and sign-in they are looked up by the request's device id, so what a signed-out check saw on that browser counts. A banned account on them is `linked_banned_ext` (40, score only, a watch at sign-in when strong) or `linked_banned_tm` (0: written down, never scored). A possible `ext` or `tm` link alone is not a coin link (`isCoinLink`): a class on one school's laptops shares both.
- Both `POST` routes are refused from a view-as window.

### Proxy error codes

Every failure of the proxy carries a code (`CH-<stage><nn>`, the table is `FAULTS` in `src/lib/proxy/faultCodes.ts`). The browser draws it into the error page for a page that failed to load, into a notice when the proxy itself is down, and into the `[CH-..]` prefix of the error message. A person copies it with the diagnostic text; the six-digit reference after it (`CH-RL02-a1b2c3`) is the one the server's log line repeats.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/diag/net` | 60/minute per IP, anonymous. `{ code, ref, transport, ticket }` from the browser: `code` one of the known codes, `ref` six hex digits, `transport` `epoxy` \| `openssl` \| `""`, `ticket` `off` \| `attached` \| `missing` \| `none` \| `""`. `202 { ok: true }`; `400 { error: "Invalid report" }` for anything else. Nothing is stored: the process counts it and writes one line (`[net-diag] CH-RL02 ref=a1b2c3 stage=relay transport=epoxy ticket=attached`), at most one per code every 10 seconds. No address, relay host, message or stack is ever in a report. The browser sends at most one per code a minute and eight per page. |
| GET | `/api/diag/net` | Owner only. `{ since, total, counts: { "CH-RL02": n }, recent: [{ code, ref, at }] }` for the process that answers (each worker counts its own). |

Codes by stage. "Site" codes are shown on the page that failed; "system" ones also raise the notice.

| Code | Stage | Scope | Means |
| --- | --- | --- | --- |
| `SW01` `SW02` `SW03` | worker | system | No service worker support; registration failed or was blocked; the worker never took control of the page |
| `RT01` `RT02` | runtime | system | The proxy's files did not load; the engine failed to start |
| `ST01` `ST02` `ST03` `ST04` | engine | system | STomp (the second engine) is not in this build; its files did not load; its worker could not start; it was not ready within 45 seconds |
| `ST05` | engine | site | STomp failed on one page with an error of its own |
| `CF01` | config | system | The relay address is not `ws://`/`wss://` ending in a slash |
| `TK01` `TK02` `TK03` `TK04` | ticket | system | The verification service was unreachable; refused; the browser check was not completed; its answer was unreadable |
| `RL01` `RL02` `RL03` `RL04` `RL05` | relay | system | The relay never opened; refused a connection that carried a ticket; dropped an open one; is throttling or full; wants a login or another protocol version |
| `DN01` `NT01` `NT02` `NT03` `NT04` `NT05` `BL01` | network | site | Host not found; unreachable; refused; no answer in time; closed during the secure handshake; closed mid-answer; destination refused by the relay |
| `TL01` `TL02` `TL03` `TL04` | tls | site | Certificate untrusted; expired; for another name; handshake failed |
| `TO01` `UP01` | site | site | No answer within 45 seconds; the site itself answered 5xx |
| `IN01` | internal | site | An error with no known wording |

### `GET /api/auth/me`

Returns `{ user }` for the current session; if the access token is missing/expired but a valid refresh cookie exists, it rotates tokens and returns `{ token, user }`. `user.termsRequired` (boolean) says whether to ask this account to agree to the Terms of Service: true when it hasn't agreed to the current version, false for a banned account and in a view-as window.

### `POST /api/auth/accept-terms` — rate-limited 10/minute

Signed-in, no body. Records the current terms version (`TERMS_VERSION` in `server/lib/auth.ts`) and the time in `users.terms_version` and `users.terms_accepted_at`. Answering again on a version already agreed to keeps the first time, because the arbitration opt-out runs from it. Returns `{ ok: true }`. `401` without a session, or for a banned account. `403` from a view-as window.

### `POST /api/auth/email` — rate-limited 5/10 minutes

**Body:** `{ email, password }`. Sets the account's recovery email, or clears it when `email` is empty or `null`. The current password is required, so a stolen session cannot quietly attach its own address. Returns `{ ok: true, email }` (lower-cased, or `null`). `403 "Incorrect password"`, `400 "Invalid email"`.

### `POST /api/auth/request-reset` — rate-limited 3/10 minutes

Public. **Body:** `{ identifier, brand? }`, a username or an email, and optionally which site asked. Mails a reset link (`APP_URL/reset?token=…`, valid 30 minutes) when the account exists and has an email on file. `brand: "fern"` (the Fern build sends it; any other value is Cherri) names Fern in the subject, links to `FERN_APP_URL` (`https://fern.best` when unset, never `APP_URL`) and sends from `FERN_MAIL_FROM` (when unset, `MAIL_FROM`'s address under the name "Fern"). The link's host only ever comes from these settings, not from the request. Always answers `{ ok: true }`, so it cannot be used to find out whether an account or an address exists. `400` without an `identifier` or with one over 254 characters.

### `POST /api/auth/verify-email/send` — rate-limited 10/hour, and 3/hour per user

Signed-in. **Body:** `{ brand? }` (`"fern"` links to `FERN_APP_URL`, as in `request-reset`). Mails a link to `<APP_URL>/verify-email?token=…` (valid `EMAIL_VERIFY_TTL_HOURS`, 24) to the account's email; only the token's sha256 is stored (`email_verifications`). Returns `{ ok: true }`. `400 "Add an email first"`, `400 "Email already verified"`, `429` over the per-user cap, `502` when the mail could not be sent.

### `POST /api/auth/verify-email/confirm` — rate-limited 10/10 minutes

Signed-in. **Body:** `{ token }`. Sets `users.email_verified_at`, spends the token and every other open one for the account. The link must belong to the caller and the account's email must still be the address it was sent to. Returns `{ ok: true }`. `400 "Invalid or expired link"`. `GET /api/auth/me` returns `user.emailVerified` (boolean).

### `POST /api/auth/reset` — rate-limited 10/10 minutes

Public. **Body:** `{ token, password }` (password ≥8 chars). Sets the password, spends the token and signs the account out everywhere. Returns `{ ok: true }`. `400 "Invalid or expired token"`.

---

## Users & profiles

### `PATCH /api/users/settings`

**Body:** any subset of `{ bio, pronouns, pfp, username, password, currentPassword, display, banner }`.

- `pronouns` is free text, at most 24 characters after control characters are stripped and whitespace collapsed; blank clears it. A new value goes through the same name filter as display names.
- `password` requires `currentPassword` and must be ≥8 chars. A change signs the account out everywhere else, as `/api/auth/reset` does: every refresh session is deleted and every access token issued so far is refused, except the one this request was made with, so the device changing the password stays signed in (`users.kept_token_hash`; cleared by the next full revoke). Other devices are not pushed a sign-out; they get `401` on their next request.
- `username` may change at most once every 14 days, and is stored lower-cased as at sign-up. The current name in a different case is not a change.
- A new `username` or `display` that hits the chat [word filter](#word-filter) gets `400 "That name isn't allowed."`. For names, words of 4+ letters match anywhere (`xXwordXx`, `word123`), shorter ones only as a whole word, spaces are ignored, and `flag`-only words don't count (`server/lib/nameFilter.ts`). Re-sending the current display name is never refused. Staff renames skip this.
- A new `pronouns` or `display` follows the chat link rule (see [Messages](#messages)): a link that is not a build of either site gets `400 "Only links to this site are allowed here"` (`linkBlockedOutsideChat()` in `server/lib/linkAllow.ts`). Holders of Manage Channels are exempt, as when posting.
- A new non-empty `bio` goes through strict bio automod (`moderateBio()` in `server/lib/bioModeration.ts`): blocks ALL links, URLs, domains, invites (including obfuscated links and `.gg/...`), emails, phone numbers, slurs, site word-filter hits, NSFW/sexual content, self-harm encouragement, and prompt-injection attempts, backed by OpenAI omni-moderation and a prompt-injection-hardened Cloudflare gateway LLM pass (`400` on violation, `503` if the check is unavailable). Plain social handles without URLs/domains stay allowed. Staff (`MODERATOR_PERMISSIONS`) are exempt. Clearing a bio or re-sending an unchanged bio always succeeds.

Returns `{ message: "Settings updated successfully" }`.

### `POST /api/users/upload-pfp`

Multipart file upload (JPEG/PNG/GIF/WebP, ≤3 MB, ≤8 MB for staff). Resized to 150×150 WebP. Animated inputs preserved only for Cherri Plus users. Runs through image moderation and (for non-staff) vision link/QR scanning (`scanImageForLinks()` in `server/lib/imageLinkScan.ts`). Returns `{ success, pfpUrl }`. `400` for bad type/magic bytes, `413` over the cap, `422` if flagged or containing a link/QR code, `503` if moderation is unavailable.

### `POST /api/users/upload-banner`

Multipart file upload (≤5 MB, ≤8 MB for staff). Resized to 1200×360 WebP. Runs through content moderation and (for non-staff) vision link/QR scanning (`scanImageForLinks()` in `server/lib/imageLinkScan.ts`); `422` if flagged or containing a link/QR code, `413` over the cap, `503` if moderation is unavailable. Returns `{ success, bannerUrl }`.

### `GET /api/users/profile/:username`

Public-ish profile (auth optional): `{ id, username, display, pfp, banner, bio, pronouns, badges, createdAt }` with badges merged from role grants. `404` if unknown.

### `POST /api/users/card-gradient`

Plus only (`403 "Plus only"`). **Body:** `{ colors: [top, bottom] }` as hex strings, or `{ colors: null }` to clear. Returns `{ ok: true, cardGradient }` (the stored JSON string, or `null`). `400 "Two hex colors required"`.

### `POST /api/users/username-style`

Cherri Plus only. **Body:** `{ style: { color?, glow?, gradient?: [hex, hex], font? } }`, or `{ style: null }` to clear. Only the fields sent are stored; `font` keeps letters, digits and spaces, 60 characters at most. Returns `{ ok: true, usernameStyle }` (the stored JSON string, or `null`), and every open chat page gets `user_meta`. `400` for a bad colour, glow, gradient or font.

### `POST /api/users/:username/view`

Auth required. Counts a profile view: one per viewer per 24 hours, never your own. Returns `{ ok: true, counted: boolean }`. `404` for an unknown user.

### `GET /api/users/list`

Auth required. The member directory with merged badges (personal + top-role badges + custom badges granted to that top role), ordered by display name. The Members page is its only consumer: chat gets badges from `/api/members` and `/api/members/brief`.

**One page of a search** (any of `q`, `page`, `limit` or `ids` present; this is what the Members page asks for):

| Query | |
| --- | --- |
| `q` | The search, 200 characters and 12 bare words at most. Empty or missing is everyone. |
| `page` | From 1, default 1. |
| `limit` | 1 to 100, default 24. |
| `ids` | Owner only. Return the matching ids instead of a page (below). |

Returns `{ users, total, page, limit, unknown }`. Each user is `{ id, username, display, pfp, banner, bio, badges, createdAt, online }`, where `online` is the server's own presence at the time of the request. `total` is every match, not just this page; it is counted at most once a minute per search and corrected early when the rows show it is wrong, so it can trail a new account or a deletion by up to 60 s. A `page` past the end is `users: []` with a fresh `total`. `unknown` lists the filters that were not understood and were ignored. `400 { error }` for a bad `page` or `limit` or a `q` that is too long or has too many words. 60 requests per minute per user.

`q` is the search box's grammar. Terms are ANDed; repeating `@handle`, `role:` or `badge:` ORs its values. Quote a value that contains spaces (`role:"junior mod"`); a bare quoted phrase is always literal text.

| Term | Matches |
| --- | --- |
| bare word | Display name, handle or bio contains it, ignoring case |
| `@handle` | That exact handle, never a substring |
| `role:mod` | Holds a role whose name contains the value |
| `has:role` / `no:role` / `is:staff` | Holds any role, or none |
| `badge:plus` | A merged badge whose name contains the value |
| `is:plus` (`is:premium`) / `is:free` | Has a Plus badge (`PLUS`, `PREMIUM`, `CHERRI+`, `OWNER`), or not |
| `is:online` / `is:offline`, `online:yes` / `online:no` | Presence |
| `has:bio` / `no:bio` | Wrote a bio, or did not |
| `after:2025-01-01` / `before:2025-06-01` | Joined after or before a date, both exclusive. A date without a time is UTC; a time without a zone is read in the server's time zone |

With `ids=1` the reply is `{ ids, total, cap }`: the ids of every match in directory order, `cap` (100,000) at most, for the page's "Select all N matching", which then feeds `/api/mod/bulk/*`. `403 { error: "Owner only" }` for anyone else.

**The whole list** (none of those parameters): `{ users }` with every account, about 14 MB. Kept for tabs that were loaded before the directory was paged. The body is built at most once a minute and served as a cached string that expires by age only, so a new account, a profile edit or a role change can take up to 60 s to appear here. Sent with `Cache-Control: private, max-age=<seconds the cached copy has left>` (60 at most), so the browser's copy never outlives the server's; 6 requests per minute per user.

Three badges are synthesised rather than stored, here and everywhere else badges are returned: `TRUSTED` for a [trusted member](#trusted-members) (always first, and drawn as a checkmark beside the name instead of a chip; left out of the legacy whole-directory response and the `badge:` filter, which would need a message count per account), `PLUS` for a live day-pass or subscription, and `MANAGER` for anyone whose roles carry `MANAGE_ROLES` (the manager tier) without `ADMINISTRATOR`. `MANAGER` is a default: a custom badge titled "Manager" on the user or their top role replaces it. Like `OWNER`, it is not in the assignable badge list, so a role cannot hand it out.

---

## Rate limits

Every route shares a global budget of 600 requests per minute, keyed by user id when the request carries a valid access token and by client IP otherwise, so a room full of signed-in people behind one NAT do not share a bucket. Routes with a tighter budget say so in their row. Loopback is exempt.

---

## Presence & members

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/presence` | `{ online: string[], idle: string[] }`: user ids with active notify sockets or a recent heartbeat, and the subset that is idle. One snapshot per 2 s is shared by every caller; chat fetches it when its notify socket opens and follows `presence_delta` / `presence_resync` events after that (a notify socket opts in by sending `{"sub":"presence"}` and back out with `{"unsub":"presence"}`). A delta is `{ joined, left }` plus `idle` (went idle) and `active` (no longer idle) when either is non-empty, and `users`: the brief rows (`/api/members/brief` shape) for `joined`, so watchers can draw newcomers without each asking for them. `users` is left out only when the lookup failed, in which case clients fall back to `/api/members/brief`. |
| GET | `/api/presence/count` | `{ count }` of everyone on the site: signed-in users plus anonymous visitors, each counted once. Cached 5 s; 120/min per IP. |
| POST | `/api/presence/heartbeat` | Sent every 25 s by every visible tab whose notify socket is not open (anonymous tabs always; a closing socket stamps a heartbeat server-side so the gap never reads as offline). Signed in: marks the user online. Signed out: body `{ visitorToken? }`; the reply's `visitorToken` (a server-signed id) is stored by the client and sent back, so one browser counts once. Never keyed by IP. |
| POST | `/api/internal/presence` | Not for clients. A `ROLE=api` worker that answered heartbeats posts `{ users, visitors, signedIn }` (id lists) here every 2 s with the `x-presence-relay` key (derived from `JWT_SECRET`); chat marks them seen and returns `{ ok, applied }`. `404` without the key. |
| GET | `/api/members` | Everyone online (up to 5000) plus up to 1000 other accounts, each `{ id, username, display, pfp, badges, online }` with merged badges. One snapshot per 5 s is shared by every caller. The chat sidebar refetches it every five minutes. 30/min. |
| GET | `/api/members/brief?ids=a,b,c` | The same shape for up to 200 specific ids (`{ users: [...] }`), without `online`. Chat uses it for message authors it has not seen (newly-online users arrive on the presence delta instead). 120/min. |
| GET | `/api/presence/activity/public` | Signed in, 30/min. `{ at, activities: { [userId]: activity } }`: every current status whose owner's scope is `everyone`, which is exactly what any non-friend may see. One string per 5 s shared by every caller. The chat member list polls it about once a minute while visible, for strangers; friends' and your own statuses arrive by push or through `GET /api/presence/activity`. A stranger missing from a newer snapshot has cleared their status. |
| POST | `/api/presence/activity` | Auth required, 60/min. Body: `{ activity }`. `{ kind, title, subtitle?, artwork?, url?, track? }` sets the caller's status (`kind` is `music`, `game`, `movie`, `youtube` or `page`; `artwork` is held to the cover-CDN allowlist; `track` is kept for `music` only) and `null` clears it. Other people never see a site address in it: a `title` that is a host or holds a link becomes a plain line for its kind ("Browsing the web"), a `subtitle` with a link is dropped, and `url` is kept only when it is a path on this site. Returns `{ ok: true, activity }` as shown to others. `400 "Invalid activity"`. |
| GET | `/api/presence/activity` | Auth required. Query: `userIds=a,b,c` (the first 200). `{ activities: { [userId]: activity } }` for those whose scope lets the caller see them. |
| GET | `/api/presence/scope` | Auth required. `{ scope }`: who sees the caller's status, one of `everyone`, `friends`, `nobody`. |
| POST | `/api/presence/scope` | Auth required, 10/min. Body: `{ scope }`. Returns `{ ok: true, scope }`. `400 "Invalid scope"`. |
| GET | `/api/me/chat-status` | Auth required. `{ banned: false }`, or `{ banned: true, reason, until, appealable }` while the caller or their device is banned from chat. The chat page uses it to choose between the app and the ban screen. |

Every status a client posts to `POST /api/presence/activity` is also written to the staff activity log (`/api/mod/activity`), including for users whose scope is `nobody`, and with the site address left in: the scope decides what other users see, not staff.

---

## Friends

### `GET /api/friends`

`{ friends[], incoming[], outgoing[] }` — each entry `{ id, user, status }`.

### `POST /api/friends/request`

**Body:** `{ username }`. `409` if a request already exists in either direction. `403 "This user isn't accepting friend requests"` when they have closed their requests (see below).

### `GET /api/friends/settings` · `PATCH /api/friends/settings`

`{ acceptRequests: boolean }`. Off closes the door on new requests to the caller; requests already waiting stay. The toggle is in Profile.

### `POST /api/friends/respond`

**Body:** `{ id, accept: boolean }` — accept flips status to `accepted`, decline deletes the row. Only the recipient may respond.

### `POST /api/friends/remove` — rate-limited 20/minute

**Body:** `{ userId }`. Deletes the friendship or pending request between the caller and that user, whichever of them created it: the one endpoint for unfriending, cancelling a request you sent and declining one you received. Returns `{ success: true, removed: boolean }`; `removed: false` means there was nothing to delete, which is not an error. The other user gets `friend_removed` on the notify stream.

---

## Blocks

A block cuts both ways: neither user can send the other a friend request (`server/lib/blocks.ts`). All routes require auth.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/blocks` | `{ blocked: [{ id, createdAt, user: { id, username, display, pfp } }] }`: the users the caller has blocked, newest first. |
| POST | `/api/blocks` | Body: `{ userId }` or `{ username }`. Blocks the user and deletes any friendship or pending request between the two. Blocking someone already blocked succeeds. Returns `{ success: true }`; the other user gets `friend_removed` on the notify stream. `404` unknown user, `400` for yourself. 20/min. |
| POST | `/api/blocks/remove` | Body: `{ userId }`. Unblocks; succeeds when there was no block. Returns `{ success: true }`. 20/min. |

---

## Roles & permissions

Bit-field permissions live in `server/lib/permissions.ts`. Role edits are gated by rank: you can only touch roles strictly below your highest role's position.

They are also gated by what you hold. Creating, editing, deleting or assigning a role is refused with `403` if the role carries (or would carry) a permission you can't grant. You can grant only bits you hold yourself, and `ADMINISTRATOR`, `MANAGE_ROLES`, `MENTION_EVERYONE`, `LOCKDOWN`, `MANAGE_SHOP`, `MANAGE_FILTER`, `PING_STAFF` and `RESET_PASSWORDS` can be granted by an `ADMINISTRATOR` alone (`grantableBits()` in `server/lib/permissions.ts`). Assigning is looser than creating or editing: a `MANAGE_ROLES` holder may assign any role below them that carries none of those owner-only bits, whether or not they hold its other bits themselves (`assignableBits()`), because the staff tiers' bits sit on the roles they hand out and not on the manager. Unassigning is exempt, since it only removes power.

Anyone holding `BAN_MEMBERS` also holds `VIEW_ALTS` (the device/alts lookup), because a ban they can't check for evasion is easy to dodge; it is also a plain role toggle for roles without `BAN_MEMBERS`. Managers (holders of `MANAGE_ROLES`) implicitly hold `MANAGE_SHOP`, `MANAGE_ACCOUNTS`, `MANAGE_FILTER`, `PING_STAFF`, `MANAGE_PROFILES`, `VIEW_ACTIVITY`, `VIEW_RISK`, `MANAGE_BADGES` and `RESET_PASSWORDS` (`MANAGER_IMPLIED`, folded in by `getEffectivePermissions()`), so no role needs editing for a manager to manage shop tags, the word filter, accounts, profiles or page staff. `VIEW_RISK` (`1 << 24`) is the risk dossier: it shows the devices, networks and linked accounts behind an account, and what each tier sees of it is decided in one place (`shapeDossier()` in `server/lib/riskView.ts`). Managers hold it and may grant it to a role: a holder below the manager tier reads the `admin` tier, where IPs and device ids are masked refs, so delegating it never spreads the raw values. `MANAGE_PROFILES` (renames, avatar resets, the alt list), `VIEW_ACTIVITY` (the activity console and last-seen line) and `MANAGE_ACCOUNTS` (which also deletes accounts) are the ones a manager may also grant, for the Admin tier. `VIEW_ACTIVITY` was split off `MANAGE_PROFILES`: the boot that adds `users.activity_blocked` gives it to every role holding `MANAGE_PROFILES`, once. An owner can also take it from one person whatever their roles grant (`POST /api/mod/activity-access`); `getEffectivePermissions()` then strips the bit, so every check and the client's own permissions see it gone. Owners can't be blocked.

Four bits were split off broader ones so a role can hold one tool without the rest: `MANAGE_TRUST` (`1 << 25`, trust overrides) and `MANAGE_NETWORK_BANS` (`1 << 27`, the standalone device-ban and IP routes) came off `BAN_MEMBERS`; `MANAGE_BADGES` (`1 << 26`, badges on one user) and `RESET_PASSWORDS` (`1 << 28`) came off `MANAGE_ROLES`. The first boot after the split gives `MANAGE_TRUST` and `MANAGE_NETWORK_BANS` to every role holding `BAN_MEMBERS`, once (`backfillSplitPermissions()`, marked done in `migration_marks`), so an owner can untick them afterwards; the other two are implied for managers. Banning an account still bans its devices without `MANAGE_NETWORK_BANS`. Bits stop at `1 << 30`: masks are 32-bit signed integers.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/me/permissions` | `{ permissions: number, mediaRevoked: boolean }` — merged permission bits for the caller, and whether staff turned off their images and GIFs (`/api/mod/media`). |
| GET | `/api/roles` | All roles, ordered by position desc. |
| GET | `/api/users/:id/roles` | Roles held by a user. |
| GET | `/api/roles/colors` | Map `userId → top role color`. Cached in the process for 60 s; every role write (create, edit, reorder, delete, assign, unassign) drops it. |
| GET | `/api/roles/top` | Map `userId → { name, color, position }` of the user's top role. Cached and dropped the same way. |
| GET | `/api/roles/members` | Auth required. Map `userId → roleId[]`: every role each user holds, not only the top one. Nothing in the app calls it any more: the member directory's `role:` filter runs inside [`GET /api/users/list`](#get-apiuserslist). |
| POST | `/api/roles` | Create role. Body: `{ name, color?, permissions?, position?, badges? }`. Requires `MANAGE_ROLES`. `position` must be below your rank; grant-gated. |
| PATCH | `/api/roles/:id` | Update role. Same body fields, all optional. Rank-gated and grant-gated. |
| DELETE | `/api/roles/:id` | Delete role. Rank-gated and grant-gated. |
| POST | `/api/roles/reorder` | Body: `{ items: [{ id, position }] }`. Rank-gated per item. |
| POST | `/api/roles/:id/assign` | Body: `{ userId }`. Rank-gated and grant-gated. |
| POST | `/api/roles/:id/unassign` | Body: `{ userId }`. |

---

## Custom badges

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/badges/custom` | All custom badges. |
| POST | `/api/badges/custom` | Create. Body: `{ title, icon?, color? }`. `MANAGE_ROLES`. |
| PATCH | `/api/badges/custom/:id` | Update `{ title?, icon?, color? }`. |
| DELETE | `/api/badges/custom/:id` | Delete. |
| GET | `/api/roles/:id/custom-badges` | Custom badges granted by a role. |
| POST | `/api/roles/:id/custom-badges` | Body: `{ badgeId }`. `409` when the role already carries two. |
| DELETE | `/api/roles/:id/custom-badges/:badgeId` | Revoke a grant. |

`icon` must be in the allowed icon set; `color` must be a valid hex.

---

## Shop & economy

Cosmetics bought with coins (`server/routes/shop.ts`, catalog seeded from code on boot). Name tags are the one kind managers curate from the UI: rows they create carry `createdBy` and survive the seed sync. Seasonal collections can ship with code too (`SEED_COLLECTIONS`, e.g. `col_winter_2026`, 1 November 2026 to the end of February 2027): each is inserted once, and on that first insert it claims the seeded items that name it and have no collection yet. After that its dates, name and members belong to the manager like any other collection. Every slot holds one item except `name_tag`, which holds up to two (`MAX_EQUIPPED_NAME_TAGS` in `server/lib/shopTags.ts`). Custom tags (given to the account, or carried by its top role) share those two places: each one leaves one fewer for shop tags (`nameTagCap`), a name never draws more than two custom tags (`capCustomTags` in `server/lib/permissions.ts`), and shop tags past the room left are taken off at boot. Role chips (Admin, Plus) are not counted.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/shop` | Items on sale, with `effectivePriceCoins`, `giftPriceCoins`, `onSale`, `collectionId` and `collection` (`{ id, name, endsAt, sortOrder }` while its collection is live, else `null`). A signed-in caller also gets the items they own that are off sale (retired, or their collection is outside its window) with `onSale: false`, so they can still be worn. Public. |
| GET | `/api/me/wallet` | `{ coins }`. |
| GET | `/api/me/inventory` | `{ owned: itemId[], equipped: { [slot]: itemId[] }, maxNameTags }`. `maxNameTags` is how many name tags the account may wear (0 to 2). |
| GET | `/api/me/achievements` | Auth required. Every achievement and whether the caller has it: `[{ code, title, description, hint, coinReward, comingSoon?, unlocked }]`. |
| POST | `/api/shop/buy` | `{ itemId }`. `410` if the item is retired or its collection is outside its window. |
| POST | `/api/shop/gift` | `{ itemId, toUsername }`. `410` as for buy. `403` when `coinGuard` refuses the move, as for `/api/wallet/gift`. |
| POST | `/api/wallet/gift` | `{ toUsername, amount }`. `403 { error }` when `coinGuard` refuses the move: the sender is banned or watched, is under 7 days old, or is linked to the recipient (same browser, device or home network); or, below trust (750 channel messages and 14 days), the amount is more than its channel messages minus what it has already gifted and its net loss at stakes; or, under 30 days old, is past 1,000 coins of gifts today or the recipient has had gifts from 5 other accounts that young in 7 days. Staff, trust grants and device-ban exemptions skip all but the ban and link checks. A refusal is a `coin_block` risk event. Log mode records it and lets the gift through. |
| POST | `/api/shop/equip` | `{ itemId }` wears an item: other items in the slot come off, except name tags, which stack to two less the account's custom tags (`409` at the cap). `{ itemId, unequip: true }` takes that one item off; `{ itemId: null, slot }` clears a slot. |
| GET | `/api/users/:username/equipped` | `{ [slot]: { itemId, payload } }` plus `name_tags: [...]` in the order they were put on (`name_tag` stays the first, for old readers). |
| POST | `/api/users/equipped` | Batch form: `{ usernames: string[] }` (≤200) → the same, keyed by username. |
| GET | `/api/shop/manage/items?kind=` | `MANAGE_SHOP`. Every item of `kind` (`name_tag`, `avatar_decoration`, `profile_effect`), retired ones included, with `owners`. |
| POST | `/api/shop/manage/items` | `MANAGE_SHOP`. `{ kind, name, sub?, priceCoins, collectionId? }` plus `text` and `color` for a tag (`text` ≤12 chars, upper-cased; `color` `#rrggbb`) or `payload` for an image (`{ asset }` for a built-in file, `{ url, stillUrl }` from the upload route). Returns `{ id }`. |
| PATCH | `/api/shop/manage/items/:id` | `MANAGE_SHOP`. Any of the fields above plus `active`. `collectionId: null` takes it out of its collection. |
| DELETE | `/api/shop/manage/items/:id` | `MANAGE_SHOP`. Deleted outright if nobody owns it, otherwise retired (`{ retired: true }`) so buyers keep it. |
| POST | `/api/shop/manage/items/reorder` | `MANAGE_SHOP`. `{ kind, ids }`: every id of that kind, retired ones included, in the new order (`400` otherwise). New items go last. |
| GET | `/api/shop/manage/collections` | `MANAGE_SHOP`. Every collection with `state` (`upcoming`, `live`, `ended`) and `items` (how many items are in it). |
| POST | `/api/shop/manage/collections` | `MANAGE_SHOP`. `{ name, startsAt, endsAt }` (ISO times, end after start, name ≤40 chars). Items in it are on sale only from `startsAt` until `endsAt`. Returns `{ id }`. |
| PATCH | `/api/shop/manage/collections/:id` | `MANAGE_SHOP`. Any of `name`, `startsAt`, `endsAt`, `sortOrder`. |
| DELETE | `/api/shop/manage/collections/:id` | `MANAGE_SHOP`. Deletes it and takes its items out of it (`{ unlinked }`); the items themselves are untouched. |
| POST | `/api/shop/manage/upload?kind=` | `MANAGE_SHOP`. Multipart `file`: PNG/APNG, GIF or WebP, ≤4 MB, 128 to 1024 px on each side, square for `avatar_decoration`. Checked by image moderation and stored as uploaded (animations kept). Returns `{ url, stillUrl }` for an item's `payload`; `stillUrl` is the first frame as WebP. |

---

## Casino

Coin games in the `#casino` channel (`kind: "casino"`), answered by Cherribot with a game card that updates in place (`server/routes/casino.ts`, engines in `server/lib/casino.ts` and `server/lib/blackjack.ts`). The channel is seeded on boot (position after the last channel, created by Cherribot). Staff turn the casino off by locking `#casino` or giving it view roles: the post gate then refuses new commands and accepts, while games already running can still finish. Don't delete the channel; the boot seed recreates it.

Coins can't be bought or cashed out, and that has to stay true: a real-money way into coins would make this regulated gambling.

### Commands

Typed in `#casino`. A bet is a whole number from 10 to 5,000.

| Command | Game |
| --- | --- |
| `/bj <bet>` | Blackjack: hit, stand, double. |
| `/mines <bet> [mines]` | 5×5 grid, 1–24 mines (default 3); cash out after at least one safe tile. |
| `/crash <bet> [auto]` | Joins the room's round during its 10 s betting window, or opens a new one. `auto` is 1.01–1000 (2 decimals, `2x` works). |
| `/dice <bet> <over\|under> <n>` | Instant. `n` has up to 2 decimals; the win chance must be 1–90%. |
| `/limbo <bet> <target>` | Instant. Target 1.01–1000. |
| `/plinko <bet> [low\|med\|high]` | Instant, 12 rows, default `med`. |
| `/roulette <bet> <pick>` | Instant. `0`–`36`, `red`, `black`, `odd`, `even`, `low`, `high`, `1-12`, `13-24`, `25-36`, `col1`–`col3`. |
| `/hilo <bet>` | Hi-lo chain: call the next card `higher` or `lower` (the same rank wins either way), `skip` a card, cash out after at least one right call. |
| `/keno <bet> [numbers]` | Instant. Up to 10 distinct numbers from 1–40, comma or space separated; none means 5 quick picks. 10 are drawn. |
| `/c4`, `/ttt`, `/rps`, `/duel`, `/ms` `[@user] <bet>` | Connect 4, tic-tac-toe, rock paper scissors (first to 2 round wins), a coinflip duel and a minesweeper race (`/minesweeper` works too). Without `@user` anyone can accept. |

`/bal`, `/stats` and `/casino` are client-only: `/bal` reads `GET /api/me/wallet`, `/stats [@user]` reads `GET /api/casino/stats/:userId` and flashes one line, `/casino` opens the command list (`src/components/CasinoHelp.tsx`, also behind the `?` button in the `#casino` header), which also shows your own stats.

### Minesweeper race

Both players get the same 9×9 board with 10 mines (`server/lib/minesweeper.ts`), made when the challenge is accepted. The start cell and its neighbours are never mines, so both seats open on the same free flood; a board whose opening uncovers more than half the safe cells is dealt again. Each player then reveals and flags on their own copy: `reveal` on a hidden cell opens it (zeros flood), `reveal` on an open number whose flags are all placed opens its other neighbours (a chord), `flag` toggles a flag. First to open all 71 safe cells wins the pot; opening a mine loses at once. There are no turns: each seat has its own 60 s idle clock, and a race lasts at most 10 minutes. When one clock runs out that player forfeits; when both do, or at the 10-minute cap, whoever has opened more cells wins, and level is a draw.

The broadcast card only carries each seat's progress. A player's own board comes back as `view` in the reply to their own action, and from `GET /api/casino/messages/:id/view`; it is never broadcast, since the opponent could copy safe cells from it.

### House edge

Every game returns 90% (`RTP = 0.9`) up to 10×; the 10% has no house account to go to, so it is a coin sink. Above 10× a win is taxed in bands (`TAX_BANDS`): the part of the multiplier from 10× to 100× pays at 85%, the part above 100× at 70%, so a long shot returns less than 90% and a higher multiplier never pays less than a lower one. Payouts are `pay(stake, mult) = min(5000000, floor(stake × taxed(mult)))`, so rounding only ever favours the house. Every multiplier on a card is the taxed one, and the crash card carries the bands as `tax` so the live cash-out figure matches. Randomness is `crypto.randomInt`.

Examples on a 5,000 stake: 33.3× pays 149,025, 60× pays 262,500, 1000× pays 3,582,500.

| Game | Rule |
| --- | --- |
| Dice | `R = randomInt(10000)`, shown as `R/100`. `under N` wins on `R < 100N`, `over N` on `R > 100N` (so `over 50` is 49.99%). Pays `0.9 / p`. |
| Limbo | `X = floor(90 / (1 − r)) / 100` with `r` uniform in [0, 1); wins when `X ≥ target` and pays the target. `P(X ≥ T) = 0.9 / T` for every target. |
| Crash | Crash point `min(1000, max(1, X))`, the same `X` (about 11% of rounds bust at 1.00×). The multiplier is `e^(0.00006 · ms)` from the end of betting: 2× at 11.6 s, 10× at 38 s, 1000× at 115 s. A cashout pays `min(current, auto)`; an auto target at or below the crash point wins at the target. |
| Mines | After `k` safe tiles with `m` mines: `0.9 · C(25,k) / C(25−m,k)`. Clearing every safe tile, or reaching the 5,000,000 cap, cashes out automatically. |
| Roulette | European, `randomInt(37)`. Pays `0.9 · 37 / pockets covered` (straight 33.3×, red 1.85×, dozen 2.775×). |
| Plinko | `bits = randomInt(4096)`, slot = number of set bits. Stake's 12-row low/med/high tables, scaled at load so `Σ P(slot) · mult = 0.9` exactly. |
| Hi-lo | Infinite deck, so each next rank is 1/13. From rank `r` (A = 1, K = 13) `higher` wins with `P = (14 − r)/13`, `lower` with `P = r/13`; a guess that can't lose (higher on an ace, lower on a king) is refused. Cash-out value `0.9 · Π 1/P` over the right calls. Reaching the 5,000,000 cap or 52 cards settles it. |
| Keno | 10 of 40 drawn with `randomInt`. Stake's classic tables for 1–10 picks, scaled at load so `Σ P(hits) · mult = 0.9` exactly (`P` hypergeometric). |
| Blackjack | Infinite deck, dealer stands on soft 17 and peeks, double on the first two cards only, no split or insurance. `BJ_WIN_PAY = 0.82`: a win pays 1.82×, a natural 2.23×, a push returns the stake. About a 10.4% edge with basic strategy. |
| 1v1 | Both stakes go into escrow. The winner gets `floor(2 · stake · 0.9)`; a draw refunds `floor(stake · 0.9)` to each. |

### Limits and timeouts

- One live blackjack, one live mines game and one crash bet per user (a partial unique index backs this up). At most 3 live 1v1 matches per user, counting both sides (minesweeper races included).
- An unaccepted challenge expires after 5 minutes and is refunded in full.
- A turn times out after 60 s (45 s per RPS round) and the player on turn forfeits. In RPS whoever hasn't picked forfeits; if neither has, it is a draw.
- An idle blackjack hand auto-stands after 10 minutes. An idle mines or hi-lo game cashes out after 10 minutes, or is refunded if nothing was revealed (no call made).
- Minesweeper: see [Minesweeper race](#minesweeper-race).
- Crash rounds live in the chat process's memory. Crash bets left by a restart are refunded on boot, and any crash bet that outlives its round is refunded by the sweeper.
- A sweeper runs every 5 s in the chat process (never `ROLE=media`). A click that lands after the deadline settles the timeout instead and gets `409 { error: "Time's up", casinoJson }`.

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/casino/command` | Body: `{ room, text }`, `text` being the command with its `/`. Same ban, timeout and post-access checks as a message, and the channel must be the casino. Returns the inserted Cherribot message row, `casinoJson` included. A crash bet that joins a round returns that round's existing row. `400` bad command, `402` can't afford it, `403` gate or wrong channel or a blocked user, a bet over 100 coins from an account under 7 days old, or a 1v1 `coinGuard` refuses as for `/api/wallet/gift` (accepting one takes the same check), `404` unknown `@user` (deleted and pending-deletion accounts included), `409` already playing, 3 live matches, or the crash round is already running. 20/min. |
| POST | `/api/casino/messages/:id/action` | Body: `{ action, index?, pick? }`. `:id` is the card's message id. Actions: `accept`, `decline`, `cancel`, `hit`, `stand`, `double`, `reveal`, `cashout`, `drop`, `move`, `pick`, `higher`, `lower`, `skip`, `flag`. `index` is the mines tile (0–24), the connect 4 column (0–6), the tic-tac-toe cell (0–8) or the minesweeper cell (0–80, row-major); `pick` is `rock`, `paper` or `scissors`. Returns `{ casinoJson }`, plus `view` (the caller's own board, see below) for a minesweeper player. `accept` takes the full post gate plus a block check against the challenger; every other action only needs the caller not to be chat-banned and to be able to see the channel, so a lock or a timeout mid-game doesn't force a forfeit. `400` an action the game refuses (not your game, not your turn, game over), `402` can't afford an accept or a double, `404` no such game, `409` the game changed under you, time ran out, or the crash round is over. 240/min (a minesweeper race is a click a second or faster). |
| GET | `/api/casino/messages/:id/view` | A minesweeper player's own board: `{ view: { slot, cells, flags, idleAt? } }`. `cells` has 81 entries: `0`–`8` open, `-1` hidden, `-2` flagged, `-3` a mine (only once the race is over). `idleAt` (ms) is when this player's idle clock runs out. Same light gate as an action. `403` not a player, `404` no such minesweeper game. 60/min. |
| GET | `/api/casino/stats/:userId` | Signed in. `{ userId, username, games, wins, net, biggestWin, byGame: { [game]: { games, wins, net } } }` over the user's settled games (open, live and voided ones are left out). `net` per game is the sum of that user's ledger rows for it (bets, accept escrow, doubles, payouts, refunds), so a win is a game that paid back more than went in, and `biggestWin` is the best single-game net. `400` bad id, `404` unknown or deleted user. 30/min. |

Each start and action is one database transaction: the debit, the engine step, a compare-and-set on the stored game row, the card and the payout ledger rows. Two clicks can't settle a game twice.

### Card JSON

`messages.casinoJson` holds the public view. It never contains mine positions (mines or minesweeper), either minesweeper player's board while the race is on, the dealer's hole card, an RPS pick before its round is revealed, or the crash point before the bust; those stay in `casino_games.state`.

- Every card: `game`, `status`, `ownerId`, `ownerName`, `bet`, `at` (ms of the last change), `deadlineAt?`, `payMult?`, `payout?`. `payout` (sent when the game is done) is the coins paid back. `payMult` is what a win pays and is there from the first frame: blackjack 1.82, dice `0.9/p`, limbo the target, roulette per pick, 1v1 1.8. Mines, plinko, hi-lo and keno set it only when done, to the multiplier paid.
- Solo `status`: `playing` or `done`.
- 1v1: `status` is `challenge`, `playing`, `done`, `declined`, `cancelled` or `expired`. Also `players: [{ id, name }, { id, name } | null]` (`null` is an open challenge), `pot` (what the winner gets), `winner?` (`0` = draw). Connect 4 and tic-tac-toe add `board` (row-major, 42 or 9 cells, `0` empty, `1`/`2` a player), `turn` while playing and `line?` (the winning cells).
- Blackjack: `player[]`, `dealer[]` (`"?"` is the hole card while playing), `pTotal`, `dTotal` (when done), `canDouble` (while playing). Cards are rank + suit letter: `"AS"`, `"10H"`, `"KD"`.
- Mines: `revealed[]`, `mineCount`, `mult` (cash-out value now), `next` (after one more safe tile), and when done `mines[]` and `hit?`.
- Dice: `dir`, `target`, `roll`, `chance` (percent). Limbo: `target`, `result`, `chance` (percent). Roulette: `pick`, `pocket`, `color` (`red`, `black` or `green`).
- Plinko: `rows` (12), `risk`, `path` (12 bits, `1` = right), `slot`, `table` (13 multipliers, rounded down) and `mult`.
- Hi-lo: `cards[]` (oldest first), `guesses[]` (`hi`, `lo`, `skip`), `bets` (calls made), `mult` (cash-out value now), and while playing `hi?` / `lo?: { mult, chance }` (left out when that call can't lose); when done `lost?`.
- Keno: `picks[]`, `drawn[]`, `hits`, `table` (multiplier per hit count, rounded down), `mult`.
- Minesweeper: `cols` (9), `mineCount` (10), `safe` (71), and once accepted `start` (the free opening's cell), `progress: [n, n]` (cells each seat has open) and `endsAt` (the 10-minute cap). When done also `mines[]`, `boards: [cells, cells]` (as in the view, mines shown), `end` (`clear`, `boom`, `idle` or `time`) and `boom?: { slot, cell }`. No board or mine position is in it while the race is on.
- RPS: `round`, `score: [n, n]`, `locked: [bool, bool]`, `last?: { picks: [p1, p2], winner }`. Duel: `coin` (`heads` = the challenger wins).
- Crash: `status` is `betting`, `running`, `busted` or `void` (refunded), as of when the card was written; clients go from betting to running on `bettingEndsAt` themselves. Also `bettingEndsAt`, `startedAt`, `growth`, `bettors: [{ id, name, bet, auto?, cash?, payout? }]` (`cash` is the multiplier cashed at) and `crashAt` (the crash point, only after the bust). Card writes are capped at one a second; the bust goes out immediately.

### Ledger

Rows are `casino:bet:<game>` (stake, accept escrow, double), `casino:pay:<game>` and `casino:refund:<game>`, with the game id as `refId`. Casino credits are exempt from the daily earn cap. In the mod ledger they have their own `casino` type and are left out of `all`.

---

## Releases

The loader manifest of each mirror repo in `backends.json` (`server/routes/release.ts`, `server/lib/releaseManifest.ts`). Copies ask for it ahead of every mirror, since jsDelivr follows a branch hours late and GitHub's raw host caches for 5 minutes. A manifest is taken only when it is signed by one of the repo's `loader.keys` and its `seq` is higher than the one held, so the POST needs no secret. The server also polls GitHub's API for it (every 30 s with `GITHUB_TOKEN`, every 5 min without) and keeps the last one in `server/data/db/release-<owner>__<repo>.json`. A newly taken manifest is sent to every signed-in tab as `{ type: "release", repo, seq }` on the notify socket; the app then asks its loader worker to check, within 30 s at random.

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/api/release/:owner/:repo/m.json` | — | The latest signed `m.json`, as published. `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`. `404` before the first one is known. 120/min. |
| POST | `/api/release/:owner/:repo/m.json` | the `m.json` text | `scripts/deploy-svg.sh` sends each publish here. `{ ok, taken, seq }`; `400` when it is not signed for that repo, `404` for a repo with no loader block. 10/min. |
| POST | `/api/release/force-reload` | `{ repo?, reason? }` | Owner only. Broadcasts `{ type: "release", force: true, repo?, reason? }` over `/api/notify/stream` so open mirror and site tabs fetch the latest manifest and present a non-dismissible reload prompt (plus hidden-tab auto-reload after 60 s). Audited as `release.force_reload`. |

## Leaderboards

`cherri://leaderboard` (`src/pages/Leaderboard.tsx`), served by `server/routes/leaderboard.ts`.

### `GET /api/leaderboard?board=<id>&period=<all|week>` — 60/minute

No sign-in needed; with one, `me` is the caller's own place. `period` defaults to `all`.

| `board` | Value | Periods |
| --- | --- | --- |
| `coins` | Current balance (`users.coins`). | `all` |
| `casino_net` | Sum of the player's `casino:*` ledger rows: payouts and refunds minus stakes. Can be negative. | `all`, `week` |
| `casino_big_win` | Largest profit on one settled game (`payout − stake`): a solo game that paid more than its stake, or a won 1v1. | `all`, `week` |
| `versus_wins` | 1v1 games won (`casino_games.winner_id`), every versus game kind. | `all`, `week` |
| `achievements` | Achievements unlocked. | `all`, `week` |

`week` is the last 7 days by ledger time, `settled_at` or `unlocked_at`. Banned accounts, accounts waiting to be deleted, the deleted-user placeholder and Cherribot never appear. Chat messages and music listening are not boards: each would be a walk over millions of rows.

Returns `{ board, period, periods, updatedAt, rows: [{ rank, user: { id, username, display, pfp }, value }], me: { rank, value } | null }`. `rows` is the top 50; ties share a rank (1, 2, 2, 4). Each board is rebuilt at most once a minute, so it can be up to 60 s old (`updatedAt`). `400` for an unknown `board` or a `period` the board does not keep.

---

## Playables

`cherri://play` (`src/pages/Play.tsx`, standalone at `/p`), served by `server/routes/play.ts`. One pure engine per game in `server/lib/play/`. Everything answers `403` until the owner opens it with `POST /api/mod/play-access`.

**Who is calling.** `Authorization: Bearer <token>`, either a session token or this browser's signed device id, which is all a guest is. A session token that fails is `401`, never a guest. A banned device is `403`.

**Rooms.** A `private` room is joined with its code and takes guests. `public` is listed and takes accounts only: a guest gets `403 { error, signup: true }`. A code is 5 characters from consonants and 2-9. The seat holding 0 is the host; seats close up when someone leaves a lobby, and a lobby closes 5 minutes after someone last joined or left. A game on a turn clock that nobody has made a move in for 10 minutes is called off and any stakes refunded. You can be in one game at a time, watching doesn't count, and a daily puzzle doesn't count either way. A guest who signs up in the same browser keeps their seat.

**Threads.** All typed chat about a match is public: a hidden channel row `m_<id>` (`kind: "match"`, `private: true`) under the seeded `#playables`, read and sent through the ordinary `/api/chat/channels/:name/...` routes, so every moderation check applies and it can be reported and deleted like any message. It follows #playables' roles and lock, is locked when the match ends, and is deleted a week later. Threads are left out of the channel list, the "all" search scope, mentions, the unread dot and trust counts. A public match opens one when it is created; a code room when someone signed in first types, through `/thread` below. Guests only have quick chat. A card in #playables (`messages.play_json`, `{ matchId, game, status, public, stake, thread, seats: [names], max, winners, draw, gone? }`) changes live through `{ type: "play", messageId, playJson }` on the channel's stream. It never carries a code.

**Links in chat.** A room's link in a message is `cherri://play?c=CODE` or `fern://play?c=CODE`, sent by the lobby's Send to chat through the ordinary message route. The client draws it, or a pasted `/p?c=CODE` share link, as a Join button that opens the room in a new shell tab. It names no host, so the link rule has nothing to fetch and it works from any site or mirror.

**Giving a game away.** In Rent Day a bankrupt player's creditor gets their cash, up to the debt, and everything else goes back to the bank. A trade is refused if it would take what a player has given away over the game, on paper and less anything they've had back, past half of what they had before giving any of it (cash, plus each square at its price, or half that if mortgaged).

**Cards.** A card is CherriBot posting in #playables for whoever asked, so `POST /api/play/matches` with `visibility: "public"` and a `POST /api/play/:id/thread` that opens a thread first pass the checks a message of theirs in #playables would: `403` with the chat ban or `You are timed out` body, or when the channel is locked, under lockdown, trusted-only or not theirs to post in. One account gets 5 cards per 5 minutes (`429`; staff are not counted). Playing, joining and code rooms are not affected.

**Coins and ranking.** Rent Day, Last Card and Liar's Dice may be played for a stake of 10 to 5,000 coins each, accounts only and never against an account linked to yours. Anything else answers `400`: Stockfish, a solver or a chatbot could win those for you. Everyone's stake is debited as they sit down; winners split the pot less 10%, which is burned; a full tie refunds everyone, as does leaving a lobby, being removed from one, or the match being called off. Whether a match is `ranked` is decided when it starts: a duel ranks between two accounts up to 3 times a UTC day per pair, a group game with at least 3 accounts, and nothing ranks between linked accounts. Ranked play updates `play_ratings` (Elo from 1000 for duels; wins, losses and draws for everything). A solo run writes `play_scores`, and an account's first solo finish each UTC day earns 25 coins under the ordinary daily cap. A daily puzzle has one answer for everyone, so it takes accounts only (a guest gets `403 { error, signup: true }`), and a run finished after an account linked to it has already guessed that day keeps its reward but loses its score, and its `result` says `offBoard: true`. Top 3 on each Minesweeper board each Monday-to-Monday UTC week win 500, 250 and 100 coins, paid once by a sweeper and posted in #playables (Daily Word's boards pay nothing); accounts must be 14 days old, and claimed guest runs don't count. Ledger reasons are `play:bet|pay|refund:<game>`, `play:daily` and `play:prize:<game>:<board>`; only `play:daily` counts toward the earn cap. No coins for winning, by design: an alt can be made to lose.

**A match** is `{ id, game, status: "lobby"|"active"|"done"|"abandoned", visibility, board, stake, version, code, seats: [{ seat, name, username, pfp, guest, left, place }], you, thread, ranked, limits: [min, max], view, deadlineAt, result: { places, score?, offBoard? }, winnings }`. A seat also has `ratingDelta`. `winnings` is what the caller took from the pot. `you` is the caller's seat, or null when watching. `view` is what that seat may see, and `view.legal` is every input `/act` would take from them right now. `code` is null for someone watching a code room.

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/api/play/me?roll=<n>` | — | `{ open, kind: "user"\|"guest"\|"none", name, id }`. `id` is null for a guest. No token needed. `roll` is how many times a guest has rerolled their name. 60/min. |
| GET | `/api/play/live` | — | `{ matches: [{ id, game, status, board, stake, seats: [{ name, username, pfp }], max }] }`, the newest 30 public matches. Up to 3 s old. 60/min. |
| GET | `/api/play/boards?game=<id>&board=<id>&period=<all\|week>` | — | `{ game, board, period, rows: [{ rank, user: { id, username, display, pfp }, value }], me: { rank, value } \| null }`, top 50, rebuilt at most once a minute. `board` is `rating` for a duel (shown after 10 games), `wins` for a group game (the last 7 days), `today` or `week` for a daily game, and a difficulty for the rest, which also take `period=week`. `400` for a board the game doesn't have. Banned and deleted accounts never appear. 60/min. |
| GET | `/api/play/stats/:username` | — | `{ games: [{ game, rating, wins, losses, draws, rated }] }`. No sign-in needed. 60/min. |
| POST | `/api/play/claim` | — | `{ scores, wins }`. Moves this browser's guest runs and finished seats from the last 24 hours onto the account, marked `claimed`. Found through the device id signed into the session token. 10/min. |
| GET | `/api/play/nearby?site=<cherri\|fern>` | — | `{ matches: [{ id, game, board, stake, open, ageMs }] }`, up to 10 rooms still filling whose host opened them as `network`, from this address (its /64 for IPv6) on this site. No names and no code. The address is compared through an in-memory HMAC and never stored. 60/min. |
| GET | `/api/play/mine` | — | `{ matches: [{ id, game, status }] }`, the caller's live seats. 60/min. |
| POST | `/api/play/matches` | `{ game, visibility?, board?, stake?, turn?, roll?, site? }` | `{ match }`. `409 { error, inGame }` if you're already in a game. `turn` is the host's time per turn in seconds, 10, 20, 30 or 60 (`400` otherwise, or on a game without a turn clock), and comes back as `turnSeconds`; with none it's 20. Rent Day's `board` is its length in minutes, 20, 10 or 30, after which the richest player wins (taxes, card fines and Prison fees build a pot that goes to whoever lands on Vacation), and its lobby sends a `view` so the board can be drawn before the start. `visibility` is `private` (default), `network` or `public`. A solo game with no `visibility` starts at once. A once-a-day game takes today's board and reopens your run if you've started it. `402` when you're short of the stake, `403 { signup: true }` for a guest staking or starting a once-a-day game, `403` when `coinGuard` refuses the stake as for `/api/wallet/gift`. `409` past 5 live games. 20/min, and 240/min per address with joins. |
| POST | `/api/play/join` | `{ code }` or `{ id }`, `roll?`, `site?`, `stake?` | `{ match }`. `409 { error, inGame }` if you're already in another game. A staked room answers `409 { error, stake }` until `stake` repeats that amount, so a shared link can't spend coins on its own. `id` works for public rooms, and for network rooms only from the network they're listed on. If the game has started or every seat is taken you come in watching (`you: null`), and none of the refusals here apply. `402` when you're short of the stake. `403` if the host removed you, someone seated has blocked you or you've blocked them, or a stake is up between linked accounts or `coinGuard` refuses it as for `/api/wallet/gift` (`signup: true` for a guest joining a staked match). 30/min, and 240/min per address with creates. |
| GET | `/api/play/:id?since=<version>&c=<code>` | — | `{ match }`, or `{ unchanged: true }` when `version` is still `since`. For the networks that block websockets. Someone not seated needs a public match, a nearby lobby or the code, or to be staff; otherwise `404`. 120/min. |
| POST | `/api/play/:id/start` | — | Host only. `{ match }`. `409` under the game's minimum. 30/min. |
| POST | `/api/play/:id/act` | `{ input }` | `{ match }`. A refused move is `400 { error }`. A move after the deadline is `409 { error: "Time's up", match }`: the clock's move was played instead. 600/min. |
| POST | `/api/play/:id/leave` | — | `{ ok }`. Walking out of a live game loses it. 30/min. |
| POST | `/api/play/:id/kick` | `{ seat }` | Host only, lobby only. `{ match }`. They can't come back in. 30/min. |
| POST | `/api/play/:id/thread` | — | Seated account only. Opens the match's public thread and its card if it has none. `{ thread }`. A guest gets `403 { signup: true }`. Opening one is a post in #playables: see **Cards** above. 10/min. |
| POST | `/api/play/:id/invite` | `{ username }` | Seated account, lobby only, friends only. Sends them `{ type: "play_invite", matchId, code, game, title, from }` on the notify socket. `{ ok }`; `404` for anyone who isn't a friend, with no reason given. 20/min. |
| POST | `/api/play/:id/say` | `{ phrase }` | A number into the client's preset list. `{ ok }`; sent to the room as `play_say` and not stored. 20/min. |

Finished matches are deleted after 7 days. Boot pushes every live clock to at least 30 s away, so a deploy forfeits nobody.

---

## Moderation

All `/api/mod/*` routes require auth. Permission bits: `MUTE_MEMBERS`, `BAN_MEMBERS`, `KICK_MEMBERS`, `WARN_MEMBERS`, `MANAGE_REPORTS`, `MANAGE_ROLES`, `MANAGE_ACCOUNTS`, `MANAGE_PROFILES`, `VIEW_ACTIVITY`, `MANAGE_FILTER`, `MANAGE_TRUST`, `MANAGE_BADGES`, `MANAGE_NETWORK_BANS`, `RESET_PASSWORDS`. Password resets need `RESET_PASSWORDS`, which managers hold and only an owner can put on a role. Moderation follows a strict member < staff < manager < administrator < site-owner hierarchy (`moderationLevel()` in `server/lib/moderationHierarchy.ts`): nobody can act on a peer or a higher level. Nobody can act on themselves either, except an Owner (`ADMINISTRATOR`), who can use any mod route on their own account (credits, warnings, roles, profile resets) apart from `/api/mod/terminate`.

A timeout, warning, ban or unban also posts a Cherribot notice into chat (`server/lib/modNotices.ts`): the member and the outcome, never the moderator. It lands in the `room` the request names if that is a public text channel, otherwise the first public text channel.

An Owner (`ADMINISTRATOR`) can leave an action out of either: `announce: false` skips the chat notice and `audit: false` skips the audit log entry (including an automatic timeout it trips) on `mute`, `ban`, `unban`, `kick` and `warn`, and `DELETE /api/mod/warnings/:id?announce=0&audit=0` does the same for excusing one; `hide=1` there removes it from the record entirely. For owners, the action dialogs in the profile card's Moderation panel and the mod panel end with a pick-one step (*Announce and log*, *Audit log only*, *Announce only*, *Silent*), the way a ban ends with the appeal step. Anyone else's flags are ignored. The member is still notified and the infraction is still recorded.

`via: "report_assistant"` marks an action applied from a report assistant suggestion (see [Report assistant](#report-assistant)). It is read from the body, or the query string for `DELETE /api/chat/messages/:id?via=report_assistant` and the bodiless resolve/dismiss routes, on `mute`, `ban`, `warn`, `reports/:id/resolve`, `reports/:id/dismiss` and message delete. The audit entry (and the chat-log line for a delete, an automatic timeout the warn trips, and the alt-account bans offered after an assistant ban) then reads `… via Report assistant`. The actor is still the moderator who clicked. Any other value is ignored.

- **Staff** is anyone holding a moderation permission. Trial mods, mods and admins are all staff, so they cannot act on each other.
- **Manager** is anyone holding `MANAGE_ROLES`. Managers act on staff: moderate them, and assign or remove their roles. `MANAGE_ROLES` is owner-grant-only, so nobody is promoted into it. They wear a derived `MANAGER` badge (see [`GET /api/users/list`](#get-apiuserslist)).
- **Administrator** is the `ADMINISTRATOR` bit, which is the owner tier, not the staff guide's "Admin".
- **Site owner** is `rah` or an account carrying the `OWNER` badge, and is the only level that can act on administrators.

### User actions

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/api/mod/mute` | `{ userId, minutes, reason, room?, deleteHours? }` | Max 28 days. `reason` is required (400 without one) except with `minutes: 0`, which clears. The setter is stored (`users.muted_by`, null for an automatic timeout): changing or lifting someone else's active timeout needs `BAN_MEMBERS` as well, so a trial mod can only undo their own (`403` otherwise). Replies `{ success, until, reason, mutedBy }`; `/api/mod/status/:id` also returns `mutedBy`. Counts as an infraction unless the user was already timed out. Returns the `until`/`reason` actually in force, which an automatic timeout may have lengthened. Setting a timeout removes them from any voice call server-side. `deleteHours: 1` or `24` (anything else is 400) also with a timeout (not a lift) deletes their channel messages from that window, newest first and at most `RECENT_DELETE_CAP` (200), never DMs, the audit-log or chat-log channels, or CherriBot's posts; it needs `PURGE_MESSAGES` as well (403 `Missing Purge Messages`). Each deleted message gets a `delete` frame and a chat-log copy, and the audit log gets one `chat.messages_purged` with the count and window. While chat logging is off nothing is deleted, since the log is staff's only copy: the action still goes through and the reply carries `deletedMessages: 0` and `deleteNote` to show the moderator. Otherwise the reply has `deletedMessages`. |
| POST | `/api/mod/ban` | `{ userId, days?, reason, noAppeal?, room?, deleteHours? }` | `reason` is required. Omit or zero `days` for permanent (max 3650). `noAppeal: true` hides the ban screen's appeal form (`appealable: false` from `/api/me/chat-status`) and makes `POST /api/appeals` answer 403 for that account or device until the ban is lifted. Bans the account. Its last device fingerprint is banned too (`hwBanned: true` in the reply) only when at least two accounts that used that device are banned and they make up at least half of its accounts, so a fingerprint shared by identical machines does not take out strangers. Does not log the user out: they keep the rest of the site, but are removed from any voice call server-side. The reply's `altSuggestions: [{ id, username, display, strength, why }]` (max 10, strongest first) lists unbanned accounts the caller may moderate that are linked to the banned one (`findStrongAltLinks()` over `user_devices` + `user_ips`, recorded at register, login and `/api/auth/me`): `strength` is `definitive`, `strong` or `medium`, and `why` says how in words (`same browser`, `same computer + same network`, …), never the device or address itself. The ban dialogs offer them as a list with the definitive and strong ones ticked, and ban the ticked ones with reason `Alt of @x: …`. A ban with `days` is recorded as a `ban` infraction unless the user was already banned (see [Infractions](#infractions)). `deleteHours: 1` or `24` (anything else is 400) also deletes their channel messages from that window, newest first and at most `RECENT_DELETE_CAP` (200), never DMs, the audit-log or chat-log channels, or CherriBot's posts; it needs `PURGE_MESSAGES` as well (403 `Missing Purge Messages`). Each deleted message gets a `delete` frame and a chat-log copy, and the audit log gets one `chat.messages_purged` with the count and window. While chat logging is off nothing is deleted, since the log is staff's only copy: the action still goes through and the reply carries `deletedMessages: 0` and `deleteNote` to show the moderator. Otherwise the reply has `deletedMessages`. |
| POST | `/api/mod/unban` | `{ userId, room? }` | Clears mute + ban + reasons, and lifts the device bans that ban placed (`hardware_bans.source_user_id`, see `liftDeviceBansFor()`) plus the ban on the account's last legacy fingerprint. A device ban placed by hand stays. |
| GET | `/api/mod/bans` | — | `BAN_MEMBERS`. `{ accounts: [{ id, username, display, pfp, until, permanent, reason, deviceBanned }], devices: [{ id, fingerprint, fingerprintPrefix, reason, bannedBy, createdAt, expiresAt, usernames }] }`. Below the owner `fingerprint` and `fingerprintPrefix` are both the masked ref (`dev-…`, `hw-…`, `fp-…`); lift a row by `id` with `DELETE /api/mod/hw-ban/id/:id`. `usernames` are the accounts seen on the device or whose last fingerprint it is; `deviceBanned` is true when any of the account's device keys is banned. |
| POST | `/api/mod/kick` | `{ userId, reason, room? }` | `reason` is required. Deletes sessions, refuses the user's existing access tokens and removes them from any voice call; user can re-login. CherriBot posts the kick in `room` (or the first open channel). |
| POST | `/api/mod/warn` | `{ userId, reason, room? }` | Records an infraction + notifies. Returns `{ warning, count, autoMutedUntil }`. An automatic timeout removes them from any voice call. |
| GET | `/api/mod/status/:id` | — | Current mute/ban state, plus `mediaRevoked`, `dmsDisabled` (manager tier only) and `deletionDueAt` (set while a self-deletion is pending). Requires mute, ban, `MANAGE_PROFILES`, `VIEW_ACTIVITY`, `MANAGE_TRUST` or `MANAGE_NETWORK_BANS`. Owners also get `activityAccess: { blocked }` for anyone their roles would let into the activity console (absent for owners and for people without it). With `VIEW_ACTIVITY` it also carries `seen: { online, idle, lastSeenAt, last }`: `lastSeenAt` is now while online, else `users.last_seen_at` (written when they go offline and for everyone online at a graceful restart, null if never seen since it was added); `last` is the newest activity log entry or null. Anyone with a risk tier (see [Risk](#risk)) also gets `watch: { until, label } | null` and `autoban: { eventId } | null`, the newest automatic ban that is in force and not undone (what `POST /api/mod/watch/autobans/:eventId/undo` takes); null once a person has banned the account since. `deviceBanned` (`MANAGE_NETWORK_BANS`) is true when a ban that blocks is on any of the account's device keys or its last fingerprint: any ban on a browser (`did:`) or a salted fingerprint, and on a hardware hash (`hw:` or a bare visitor id) only one staff placed. |
| GET | `/api/mod/warnings/:userId` | — | The infraction history: `[{ id, kind: "warn" \| "mute" \| "ban", reason, issuedBy, createdAt, active, excused, excusedBy, excusedAt }]`. Excused rows stay on the record but count for nothing (not the barrier, trust, link rules or appeals); `active` is false for them. Anyone can read their own, with `issuedBy` reading `Staff` (CherriBot stays named) and `excusedBy` null; else needs `WARN_MEMBERS`. |
| DELETE | `/api/mod/warnings/:id` | Query: `room?` (the channel the moderator has open), `hide?` | Requires `WARN_MEMBERS`. Excuses the infraction: marks it excused (`excusedBy` = the moderator) instead of deleting it, lifts any barrier it was holding up, and CherriBot posts that it was excused, in `room` when that is an open public channel, else in the default one. Excusing an already-excused one is a no-op. `hide=1` (owners only, else `403 Owner only`) deletes it from the record entirely. Audited as `member.warning_removed` with a `note` saying which. |

### Infractions

A warning, a staff-issued timeout or a temporary ban is one infraction. A warning stays active for 15 days, a timeout or a ban for 30, counted from the day it was issued (`INFRACTION_DAYS`). A permanent ban is not recorded, and neither is changing the length of a ban already in force. A ban does not run the automatic timeout when it lands; it counts toward the next warning or timeout. Excusing a ban infraction does not lift the ban. Barriers follow from how many are active (`server/lib/infractions.ts`, all constants):

| Active | Barrier |
| --- | --- |
| 2+ | A personal 10 s slowmode in every channel, including bot commands and uploads. Staff exempt from channel slowmode are exempt from this too. |
| 4+ | The above, plus an automatic 24 h timeout each time a new infraction lands. It only ever lengthens a timeout: a moderator's longer one, and their reason, stand. |

The slowmode is computed from the count on each send, so it lifts as soon as an infraction is removed or ages out. The timeout is stored; removing an infraction clears it only if the system applied it (its reason starts `Automatic:`), never one a moderator set. Re-timing someone who is already timed out is a correction and adds no infraction.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/me/standing` | The caller's own account standing: `{ infractions: [{ id, kind, reason, createdAt, active, excused, automatic, appeal }], activeCount, windowDays: { warn, mute, ban }, slowmodeAt, autoMuteAt, slowmodeSeconds, timeout: { until, reason } \| null, ban: { until, reason, appealable } \| null, voiceMuted, mediaRevoked }`. Never says who issued an infraction; `automatic` marks CherriBot's. `appeal` is that infraction's appeal status (`"pending"` / `"rejected"`) or null. `ban.until` is null for a device ban. `excused` marks one staff excused: it is never active and never counted, and who excused it is never sent. |
| POST | `/api/me/infractions/:id/appeal` | `{ message }` (10–2000 chars). Appeals one of the caller's own active CherriBot infractions; it lands in the mod panel's Appeals queue (`ban_appeals.warning_id`). One appeal per infraction, ever: `409` for a second, `404` for someone else's or a staff-issued one, `400` once it has expired or been excused. Approving it (`POST /api/mod/appeals/:id/approve`) excuses the infraction (it stays on the record, marked) exactly like `DELETE /api/mod/warnings/:id`, which lifts CherriBot's timeout, and does not touch bans. `GET /api/mod/appeals` rows carry `warningId` and `infractionReason` (null for ban appeals). No per-IP rate limit. |
| POST | `/api/appeals` | Ban appeal (public, 2/hour/IP). It snapshots the ban's reason (`banReason`, shown to staff even after the ban is lifted) and keys itself to that ban: one appeal per ban, whatever staff decided, `409` after that. A new ban on the same account or device can be appealed again. |
| GET | `/api/mod/appeals` | `?status=pending\|approved\|rejected\|all` (default `pending`) · `VIEW_APPEALS`. The newest 200 appeals, each with `warningId` and `infractionReason` (null for ban appeals). Below the owner `ip` is its masked ref (`net-…`) and `fingerprint` its device ref (`fp-…`, `hw-…`). |
| POST | `/api/mod/appeals/:id/approve` | `VIEW_APPEALS` + hierarchy on the appellant. An infraction appeal excuses the infraction; a ban appeal clears the account's ban and timeout, lifts the device ban on the appeal's fingerprint, the device bans the account's ban placed, and the automatic ones other accounts' bans placed on the account's own device keys (a device ban staff placed by hand stays). `{ success: true }`; `404` for an unknown appeal. Audited as `appeal.approved`. |
| POST | `/api/mod/appeals/:id/reject` | `VIEW_APPEALS`. Marks the appeal rejected. `{ success: true }`. Audited as `appeal.rejected`. |

### Reports

| Method | Path | Body / Query | Notes |
| --- | --- | --- | --- |
| POST | `/api/mod/report` | `{ messageId, reason }` | Any authed user. `403` while the caller is banned (a timeout still allows reports), and `403` once 10 of their reports have been dismissed (child-safety ones don't count; staff can clear it with `POST /api/mod/reporters/:userId/reset`). Starts a report assistant suggestion in the background. |
| GET | `/api/mod/reports` | `?status=pending\|resolved\|dismissed\|past&userId=` | `MANAGE_REPORTS`. `past` is resolved + dismissed, newest decision first. `userId` keeps reports against that user. Each row carries `reporterDismissed` / `reporterBlocked` (the reporter's count against the filing limit), `reporter` and `reported` (`{ id, username, display }`), the live `message` (null once deleted) and `snapshot`, the messages around the reported one as they were when it was filed (`reported: true` marks it). `assistant` is the stored [report assistant](#report-assistant) suggestion, or null. |
| POST | `/api/mod/reports/:id/assist` | `?fresh=1` | `MANAGE_REPORTS`. The report assistant's suggestion for a pending report: `{ assistant }`. Waits for a running suggestion up to 80 s, then answers `202 { status: "pending" }` so the client asks again. `fresh=1` runs it again (20 per 10 minutes per staff member). `404` unknown, `409` already handled, `503` when too many suggestions are queued. |
| POST | `/api/mod/reports/:id/assist/applied` | `{ offered, picked, ran }` | `MANAGE_REPORTS`. Called by the mod panel after an Apply: each is a list of step ids (`punish`, `delete`, `report`, `others`): what the staff member's permissions offered, what they left ticked, and what succeeded. Writes one `report.assistant_applied` audit entry on the reported user whose `changes` describe the stored suggestion and what was applied, unticked, not offered, or failed. `404` when the report has no ready suggestion. |
| POST | `/api/mod/reports/resolve-all` | — | `MANAGE_REPORTS`. Resolves every pending report except `child_safety` ones (never dismisses, since dismissals count against the reporter's filing limit). `{ success, resolved, skipped }`; audited once as `report.bulk_resolved`. |
| POST | `/api/mod/filter-hits/resolve-all` | — | `MANAGE_REPORTS`. Resolves every pending filter attempt. `{ success, resolved }`. |
| POST | `/api/mod/appeals/reject-all` | — | `VIEW_APPEALS`. Rejects every pending appeal (never approves: that is an unban). `{ success, rejected }`. |
| POST | `/api/mod/reporters/:userId/reset` | — | `MANAGE_REPORTS`. Lets someone who hit the dismissed-report limit file again: only reports dismissed after now count (`users.reports_reset_at`). Their dismissed reports stay on record. Audited as `report.reporter_reset`. |
| POST | `/api/mod/reports/:id/resolve` | — | `MANAGE_REPORTS`. Returns `{ success, resolvedBy, resolvedAt }`, or `{ success, alreadyHandled: true }` when the report was no longer pending (nothing is rewritten or logged). |
| POST | `/api/mod/reports/:id/dismiss` | — | `MANAGE_REPORTS`. Returns `{ success, resolvedBy, resolvedAt }`, or `{ success, alreadyHandled: true }` when the report was no longer pending (nothing is rewritten or logged). |

**Auto-resolve.** When someone is warned, timed out (by staff or CherriBot) or banned, every open report against them is resolved by CherriBot, except `child_safety` ones, which always wait for a human. One `report.auto_resolved` audit entry records how many. Their pending word filter attempts close the same way (resolved by CherriBot, one `filter.auto_resolved` entry); a dismissed attempt stays dismissed.

### Report assistant

`server/lib/reportAssistant.ts`. Filing a report starts one AI call per reported message (several reports on one message share it) that recommends what staff should do: `{ summary, verdict: "violation" | "no_violation" | "unclear", action, deleteMessage, report: "resolve" | "dismiss" | "leave_open", why: string[], confidence }`, where `action` is `{ kind: "none" }`, `{ kind: "warn", reason }`, `{ kind: "timeout", minutes, reason }` or `{ kind: "ban", days, reason, noAppeal }` (`days: 0` is permanent). It never acts on its own: the mod panel's Apply runs the normal routes with `via: "report_assistant"` (see [Moderation](#moderation)), so permissions, hierarchy, notices and infractions behave as if the moderator did each step by hand.

- **Models.** `REPORT_ASSISTANT_MODEL` (default the gateway's `dynamic/mod` route), then `REPORT_ASSISTANT_FALLBACK_MODEL` (default `dynamic/primary`, AI chat's route) when the first errors, stalls past 120 s or answers with something unreadable. Both are gateway routes, so `CLOUDFLARE_AI_URL` must be the gateway's compat endpoint; the default Workers AI URL (as in a fresh dev setup) can't resolve them and every suggestion fails. An empty `REPORT_ASSISTANT_MODEL` turns the assistant off.
- **Prompt.** The system prompt carries the staff guide, read live from `#staff-guide` (staff-authored messages only, cached 5 minutes), which decides the punishment and its length, and the house triage rules for what the guide doesn't cover: account age, whether the incident was already handled, who is never punished, and when to leave a report for a human. The evidence is the report, the reported user's account age, rank, ban/timeout state, infraction history and other pending reports, and the message with its saved context. The reported message's image and up to 3 from the context around it (the nearest first) are attached to the user turn as image parts, each numbered on its line of the evidence: `chatImageStill()` in `server/lib/chatImage.ts` reads the upload from disk, or the picker GIF from Giphy, and sends a JPEG data URL downscaled to 1024px, an animation as its first, middle and last frame side by side. Sources over 8 MB, results over 1 MB and anything not loaded within 15 s for the whole report are left out, and the model is told that message has an image it can't see; a failed image never fails the suggestion.
- **Skipped.** Reports from DMs or group chats (anything not in `channels`) are never sent to the provider, nor are reports with no reported user or no saved context: `/assist` answers `{ assistant: { status: "skipped", reason: "dm" | "nothing_to_judge" | "disabled" } }`, which is not stored.
- **Stored.** The result lands in `message_reports.assistant` as `{ status: "ready", rec, model, otherReportIds, at }` or `{ status: "failed", at }`. `otherReportIds` are the user's other pending reports the model saw (never `child_safety` ones), which Apply resolves along with this one.
- **Limits.** Two calls run at once and 25 may wait; past that the background run is skipped and `/assist` answers `503`. A failed run is logged to the audit log as CherriBot `report.assistant_failed` with only a vague note (main model failed and the backup answered, both failed, or the answer couldn't be read).
- **Safety.** The server, not the model, binds the target and message. Durations must be integers (a `0`-minute timeout or a non-numeric ban length is rejected, not coerced), are clamped to the route caps, and the reason is stripped of `@` and line breaks and cut to 120 characters since it is posted publicly. `unclear` verdicts and dismissed `child_safety` reports are forced to `leave_open`.

### Trusted members

`server/lib/trust.ts`. Images and GIFs, and posting in channels set to `trustedOnly`, are for members who have earned it, so a brand-new account that breaks a rule can't just do it somewhere quieter. The rule follows the DM trust plan: **trusted** once the account has at least 750 messages in real channels (DMs and bot commands don't count), is more than 14 days old, and has no infraction in the last 30 days that still counts. Any recent infraction takes it away again, but only while it is active: a warning stops counting after 15 days and a timeout or ban after 30 (the same windows as the barrier), and an excused one never counts. With a verified email the bar is 500 messages, 7 days and 14 clean days; nothing sets `users.email_verified_at` yet, so that path is dormant. Staff (any moderator bit) are always trusted.

A trusted member wears a checkmark beside their name: the synthetic `TRUSTED` badge, decided for many users at once by `trustedIn()` (the message count stops at the threshold and is kept for five minutes, so the mark can trail the real status by a few minutes).

`users.trust_override` is staff's word on one person: `granted` is trusted whatever their history, `revoked` is never (staff themselves are not affected). The existing per-user "revoke images & GIFs" still applies on top.

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/api/me/trust` | — | `{ trusted, via: "staff"\|"granted"\|"earned"\|null, override, progress, hint }`. `progress` has `messages`, `ageDays` and `clean`, each with what they have, what is needed and whether it is met; `hint` says what is still missing. |
| POST | `/api/mod/trust` | `{ userId, override: "granted"\|"revoked"\|null }` | `MANAGE_TRUST` + hierarchy. Audited as `account.trust_changed`; every open chat page gets `user_meta`, so the checkmark follows at once. `GET /api/mod/status/:id` carries `trust: { trusted, via, override }` for `MANAGE_TRUST`. |

Not trusted gets `403 { error, code: "not_trusted" }` on `POST /api/chat/channels/:name/upload` and on a GIF send, and `403` "This channel is for trusted members" on a trusted-only channel.

### Mod panel (`cherri://mod`)

| Method | Path | Body / Query | Notes |
| --- | --- | --- | --- |
| GET | `/api/mod/access` | — | Any authed user. `{ panel, audit, chat, activity, risk, riskTier, labels }`: which panel tabs the caller gets, plus the audit action labels. `panel` is true for any moderator bit or either log; `activity` (the activity console and its sidebar icon) is `VIEW_ACTIVITY`, which a per-person block removes. `riskTier` is `none`, `mod`, `admin`, `manager` or `owner` (see [Risk](#risk)) and `risk` is whether it is anything but `none`. |
| GET | `/api/mod/logs` | `?kind=audit\|chat&type&actor&target&q&before&limit` | Structured history of the audit log and of deleted/edited messages. `{ items: [{ id, type, at, actor, target, data }], next }`, newest first; pass `next` back as `before`. `actor`/`target` take an id or username, `q` searches reasons and message content, `limit` ≤ 100. |
| GET | `/api/mod/members` | `?q&handle&role&page&limit…` | Member search. Any of `KICK_MEMBERS`, `WARN_MEMBERS`, `MUTE_MEMBERS`, `BAN_MEMBERS`. Each item carries the member's `bio`, which the search also matches on. |

The Deletions tab lists `/api/mod/deletions` and refetches when staff receive `{ type: "account_deletions_changed" }` on the notify stream, sent on every deletion request, vote, approval, denial and completed deletion (`account.deletion_requested`, `account.deleted` in the audit log). `GET /api/mod/status/:id` carries `deletionDueAt` while a deletion is pending, which the profile card shows staff as "Deleting in Nd".

The audit log is readable with `VIEW_AUDIT_LOG`, whatever the `#logs` channel's view roles say. The message log is readable by whoever can view the chat-log channel (the one set with `/startchatlog`): the manager tier (`MANAGE_ROLES`), or a view role on that channel; while it is off, only owners can read its stored history. Either way, nothing new is stored while its log is off. Entries are kept in `staff_log` from the day this shipped; older history is only in the log channels. Stored audit entries get the same IP/token redaction as the channel post, and `network.*` entries keep no target. Only edits and deletes from the chat log are stored, never sends.

### Device bans

IP bans are gone: a shared network took out bystanders while the target switched to mobile data. An account ban also bans its last device fingerprint only once at least two accounts on it are banned and they are at least half of everyone who used it. A device ban can be timed: manual ones take `days` (0 or omitted is permanent, capped like account bans), and the automatic one takes the account ban's length without ever shortening a longer ban already on the device. An expired ban stops applying at once and is deleted the next time anything looks it up. These routes manage the device side on its own; the preview returns `{ accounts, usernames, crowded, alreadyBanned }` for the user's last device (`usernames` is capped at 8, `crowded` means 10+ accounts) so staff see who a manual device ban would hit. Every route below needs `MANAGE_NETWORK_BANS`.

| Method | Path | Body / Params |
| --- | --- | --- |
| GET | `/api/mod/hw-ban/preview/:userId` | — `MANAGE_NETWORK_BANS`, hierarchy over the user. `{ accounts, usernames, crowded, alreadyBanned, levels }`. The first four are about the user's last fingerprint alone (for older panels; zero/false when there is none). `levels.{browser,device,all}` = `{ keys, otherAccounts, usernames, fleet, alreadyBanned }`: how many keys that level bans, how many other accounts used one of them (device history or last fingerprint, either spelling of a hardware hash) with up to 8 of their usernames, whether it includes a hardware hash failing `hwUsable` or a key on 10+ accounts, and how many of its keys are already banned. Counts only, never a key. `400` when the user has no device key on file. |
| POST | `/api/mod/hw-ban` | `{ userId?, fingerprint?, reason?, days?, level? }`. Without `level`: bans one key (the fingerprint, or the user's last one) — `{ success, fingerprint }`, the key masked below the owner. With `level` (`browser` \| `device` \| `all`, needs `userId`): `browser` = the user's browsers seen in the last 30 days that no other live account used; `device` = that plus their hardware hashes passing `hwUsable` and legacy fingerprints no other live account used, a hardware ban capped at 30 days; `all` = every key they were ever seen with, shared and fleet ones included. Bans are placed by hand (they block, and `/hw-ban/lift` lifts them) and only ever lengthen an existing ban. `days` 0 is permanent. `400` for an unknown level or nothing to ban; `403` if any key is also used by staff the caller cannot moderate (nothing is placed). Audited as `network.hardware_banned` with the level and key count. `{ success, banned, level, keys }`, keys masked below the owner. |
| POST | `/api/mod/hw-ban/lift` | `{ userId }` — lifts every ban on a device key that user was seen with (and their last fingerprint), whoever's ban placed it, plus the device bans their own account ban placed, from their profile (404 if there is none). A key that is also an account's the caller cannot moderate stays banned: `{ success, skipped }`, or that `403` when every key is one. `GET /api/mod/status/:id` carries `deviceBanned` for `MANAGE_NETWORK_BANS`. |
| POST | `/api/mod/hw-ban/exempt` | `{ userId, exempt: boolean }` — excludes that one account from device bans (`users.device_ban_exempt`), or puts it back. The ban stays on the device for every other account on it, and the account's own bans still apply. For someone caught by a ban on a device a classroom shares. Audited as `network.hardware_ban_exempted` / `network.hardware_ban_included`; `GET /api/mod/status/:id` carries `deviceBanExempt` for `MANAGE_NETWORK_BANS`. |
| DELETE | `/api/mod/hw-ban/id/:id` | — lifts one device ban by its row id (the `id` from `/api/mod/bans`). Hierarchy over every account on the device (`403` otherwise), `404` for an unknown id. Audited as `network.hardware_unbanned`. |
| DELETE | `/api/mod/hw-ban/:fingerprint` | — by the raw key; same hierarchy check. |
| GET | `/api/mod/hw-bans` | — (live bans only; each row has `expiresAt`, null for permanent, and `sourceUserId`, the account whose ban placed it or null for one placed by hand). Below the owner `fingerprint` is a masked ref (`dev-…`, `hw-…`, `fp-…`), never the key. |

### Signup IP checks

`server/lib/intelligence.ts` scores the IP behind each registration against proxycheck.io and refuses Tor exits, VPN and proxy addresses on hosting networks, VPNs whose operator proxycheck names, and datacenter addresses on AWS, Google Cloud, Azure and the VPN hosts (Datacamp, M247, Tefincom, 31173). Other cloud and VPS providers are let in, recorded as `datacenter_flagged`, and the sign-up carries the `cloud_hosting` signal (a watch on its own). Off a hosting network a bare vpn or proxy flag only records, and iCloud Private Relay is allowed. proxycheck has no education type, so a school is recognised by its network's name (and school web filters such as iBoss by theirs) and is never treated as hosting. A signup reuses a verdict as proxycheck's caching guidance says: a clean one for an hour, a listed one until its `delist_datetime` (15 minutes without one). What the lookup said about the network (school or not, ASN, home line, place) is kept for `IP_INTELLIGENCE_CACHE_TTL_HOURS` (72) for links, network classes and the dossier, and logins only ever need that. Background lookups stop at 90% of the plan's daily limit. It is off unless `IP_INTELLIGENCE_ENABLED` and `PROXYCHECK_KEY` are set, and it fails open. The assistant refuses on the same verdict (see [The gate](#the-gate)). All five routes need `MANAGE_NETWORK_BANS`.

| Method | Path | Body / Query | Notes |
| --- | --- | --- | --- |
| POST | `/api/mod/ip-allow` | `{ ip, note? }` | Adds an IP, CIDR or ASN (`AS123`) to the allowlist, or updates its note (≤300 chars), and drops any cached verdict for it. Gated like `POST /api/mod/risk/lists`: an IP or CIDR is owner only (a v4 prefix of /8 or longer, v6 /16), an ASN `manager`+; `403` otherwise, `400` for a value that is none of them. `{ success: true, ip }`. Audited as `network.ip_allowed`. |
| DELETE | `/api/mod/ip-allow/:ip` | `?ip=` for a CIDR, whose slash cannot go in the path | Removes the entry, with the same gates as adding. `{ success: true, ip }`. Audited as `network.ip_allow_removed`. |
| GET | `/api/mod/ip-allowlist` | — | Every entry, newest first: `[{ id, ip, note, addedBy, createdAt }]`. Below the owner `ip` is a `net-…` ref (an `AS…` entry is shown as is from the Admin tier up) and addresses in `note` read `[ip]`. |
| GET | `/api/mod/blocked-signups` | `?limit=` (default 100, max 500) | Refused registrations, newest first: `[{ id, ip, username, fingerprint, reasons: string[], score, createdAt }]`. Below the owner `ip` and `fingerprint` are masked refs. |
| GET | `/api/mod/ip-check/:ip` | — | Runs the check for one address: `{ ip, blocked, score, reasons, asn, asnName, source }`, where `source` is `disabled`, `skip`, `allowlist`, `cache`, `live` or `error`. `400` for anything that is not an IP. Below the owner `ip` is null: a ref there would let anyone confirm which address a dossier's ref stands for. |

### Risk

`server/routes/risk.ts`: the risk dossier on a profile and the mod panel's Risk console. What each staff tier reads is decided in one place, `shapeDossier()` / `shapeEvent()` in `server/lib/riskView.ts`. The tier comes from the hierarchy first, then the bits (`riskTier()`):

| Tier | Who | Reads |
| --- | --- | --- |
| `mod` | `BAN_MEMBERS` or `VIEW_ALTS` | Alt detection only: definitive and strong links (label and banned, no reasons) and the link signals as labels, plus the account's ban state and whether it is watched. No score or band, watch reason, probation, trust, network flags, devices, networks, timeline or email; those fields come back null, false or `{ school: false, anonymiser: false }` so older clients keep rendering. |
| `admin` | `VIEW_RISK` (staff level) | The score and every signal, every link with its reasons, each device's kind, age, class (`unique`, `shared N`, `fleet`), ban state, platform, browser and masked ref (`dev-…`, `hw-…`, `fp-…`: 8 characters of an HMAC keyed off `JWT_SECRET`, stable, never reversible; what the dossier's Ban device sends), each network's ASN, type, privacy flags, country and region, the timeline without signals, the email's domain. |
| `manager` | `MANAGE_ROLES` | Everything above, plus each device's first and last seen, account count, `fleet` and `usable`, masked refs for networks (`net-…`), city and time zone, signals on events, and autoban excerpts. |
| `owner` | `ADMINISTRATOR` | Everything, raw: addresses, device ids, hardware hashes, legacy fingerprints, the whole email, event `detail`, and links staff cleared. |

**Closed networks.** When an account under 7 days old is banned (by staff or CherriBot) on an ordinary network that another account banned right now used in the last 30 days, that network (an IPv4 address, or an IPv6 /64) is closed to new accounts: 24 hours with two banned accounts on it, 3 days with three, 7 days with four or more (`closeEvaderNetworks()` in `server/lib/intelligence.ts`). A closed network refuses sign-ups and any post from a probation or watched account (`network_closed`, see [Messages](#messages)); older accounts on it are not touched. It is never a school or shared network, it ends early once the ban that closed it is lifted or the network is allowlisted, and it is an `ip_ban` risk event on the banned account (`enforced` 0 in log mode, when nothing is closed).

Every shaped event carries `ref`, the short code a refused visitor is shown (`riskRef()`: the event id in base 32). All routes are rate-limited 120/minute and answer `{ error }` on failure. `network.*` audit entries carry no target and their `note` is only the list and kind (`allow asn`, `deny did`), never a value.

| Method | Path | Gate | Body / Query | Reply |
| --- | --- | --- | --- | --- |
| GET | `/api/mod/risk/user/:id/check` | owner, hierarchy on the account | | What the [browser check](#browser-check) stored: `{ on, checks: [{ at, firstAt, times, purpose, ok, bot[], devtools, fingerprint, gpu, captcha, captchaAt, device, ip, ua, ms, profile, extensions: [{ id, name, kind: "extension" \| "filter" \| "hidden" }], distinct }], sameProfile: { crowded, users: [{ id, username, banned }] } }`. One row per browser profile, newest first. Audited with the dossier (`account.risk_viewed`). |
| GET | `/api/mod/risk/user/:id` | `mod`+, hierarchy on the account | `?before=<eventId>` pages the timeline | The dossier: `{ tier, user: { id, username, createdAt, banned, bannedUntil, watched, watchedUntil, watch, probation, trust }, score, band, signals, links, devices, networks, networkSummary, events, email }`, shaped for the caller. The 50 most recent devices and networks; `events` is 50 per page, newest first, older than `before`. `probation` is an account under 72 hours old that is not staff and has no trust grant. A "linked to a banned account" signal (in `signals` and `user.watch.signals`) is only returned while a link of the same kind is in `links` for that caller, so a mod, who never gets a possible match, never reads a network signal with no network link under it; the timeline keeps every signal as it was at the time. At the `mod` tier `band`, `user.watchedUntil`, `user.watch` and `user.trust` are null, `user.probation` is false and `networkSummary` is all false. Audited as `account.risk_viewed` once per staff member and account per 30 minutes. |
| GET | `/api/mod/risk/scrapers` | owner | `?hours=` (1–168, default 24) | `{ history, hours, sources: [{ ip, asn, provider, type, country, school, hosting, vpn, proxy, tor, ua, uas, starts, checks, failed, automated, bot[], blocked, fingerprints, last }] }`: up to 100 addresses from the [browser check](#browser-check)'s ClickHouse history whose gate checks failed or carried bot signals, that were refused, or that took 3 or more gate challenges they never answered, worst first. `starts`, `checks` and `failed` are gate challenges, gate checks and failed gate checks; `automated` counts checks of any purpose with a bot signal and `bot` names every signal seen; `blocked` counts refused visits; `uas` and `fingerprints` count distinct user agents and fingerprints; `last` is ms. `history: false` with an empty list when ClickHouse is not set or not answering (logged as a `check-fail` line). |
| GET | `/api/mod/risk/signups` | `admin`+ | `?kind=registered\|blocked&before=<eventId>&limit=` (≤50) | `{ rows: ShapedEvent[], next }`. Each row has `userId`, `username`, `asn` and `linkedBanned: [{ id, username }]`, the banned accounts that sign-up linked to. Pass `next` back as `before`. |
| GET | `/api/mod/watch` | `mod`+ | `?status=active\|expired` | `{ rows: [{ userId, username, watchedUntil, since, reason: { label, signals }, linked, checked, blocked }] }`, up to 100, latest expiry first. `signals` are signal codes (a mod gets the link ones only); `linked: [{ id, username, banned }]` is for `admin`+. `since` is when this watch began (null when nothing recorded it); `checked` counts the account's messages from then until the watch ended or now (up to 200) and `blocked` its refused messages and autobans. |
| POST | `/api/mod/watch` | `BAN_MEMBERS`, hierarchy | `{ userId, days? }` (1–30, default 14) | `{ success, watchedUntil }`. Every message they send is checked before anyone sees it. Holds even on an account exempt from links. Audited as `watch.added`. |
| POST | `/api/mod/watch/:userId/clear` | `BAN_MEMBERS`, hierarchy | `{ exempt? }` | `{ success, exempt }`. Ends the watch. `exempt: true` also sets `users.device_ban_exempt`: never watched or device-banned again. Audited as `watch.cleared`, plus `risk.link_cleared` with `exempt`. |
| GET | `/api/mod/risk/coin-blocks` | `admin`+ | `?before=<eventId>&limit=` (≤50) | `{ rows: [{ eventId, at, userId, username, enforced, code, move, amount, to: [{ id, username }] }], next }`. Coin moves `coinGuard` refused. `code` is `banned`, `linked`, `watched`, `too_new`, `fan_in` or `daily_limit`; `move` is `gift_coins`, `gift_item`, `versus` or `stake`. `enforced` is false in log mode, where the move went through. |
| GET | `/api/mod/risk/chess` | `admin`+ | `?before=<eventId>&limit=` (≤50) | `{ rows: [{ eventId, at, userId, username, enforced, score, games, counted, near, slips, t1, t3, acpl, hardSeen, hardHit, blunders, linked: [{ id, username }] }], next }`. Accounts the chess review scored over the line, newest first, with a row only when their numbers moved. `linked` is accounts on the same machine, whose games count toward the score. `enforced` is always false for now: nothing happens to anyone on this list. |
| GET | `/api/mod/risk/chess/:userId` | `admin`+, hierarchy on the account | — | `{ games: [{ matchId, at, status, white, place, rating, oppRating, counted, near, slips, t1, t3, acpl, hardSeen, hardHit, blunders, moves, spent }] }`, newest 50. `status` is `queued`, `done` or `failed`, and the numbers are null until `done`. Of the `counted` moves, `near` lost 10 centipawns or less, `slips` lost 50 up to 200, and `blunders` lost 200 or more; `acpl` is the average loss, and what each move lost is what decides the score. `moves` is the game's SAN and `spent` the ms each move took, for the whole game; `spent` is null on a game from before it was recorded. |
| GET | `/api/mod/watch/autobans` | `mod`+ | `?before=<eventId>&limit=` (≤50) | `{ rows: [{ eventId, at, userId, username, enforced, kind, reason, root?, excerpt, bans, status, links }], next }`. `kind` is `llm` or `slur` and `root` a slur family id, never the word. `excerpt` is for `manager`+ (null below). `bans` are the device keys the ban placed, masked below the owner. `status` is `active` or `undone`; `enforced: false` is one log mode only wrote down. `links: [{ id, username }]` are the accounts the watch that led to it named. |
| POST | `/api/mod/watch/autobans/:eventId/undo` | `BAN_MEMBERS`, hierarchy | — | `{ success }`. Unbans through the same path as `/api/mod/unban` (which lifts the device bans that ban placed, never one placed by hand), exempts the account, clears the watch, records `autoban_undone` and posts the unban notice. Also ends the watches that ban put on linked accounts (their reason names this account and they began with the ban or after it). Audited as `watch.autoban_undone`. `404` unknown, `409` already undone or only logged, and `409 "A person has banned this account since"` when the ban in force is no longer CherriBot's. Each step can be repeated, so an undo that fails part way is finished by sending it again. |
| GET | `/api/mod/risk/lists` | `admin`+ | — | `{ deviceBans: [{ id, key, kind: "did"\|"hw"\|"fp", reason, bannedBy, createdAt, expiresAt, sourceUserId, sourceUsername }], allow: [{ id, value, kind: "ip"\|"cidr"\|"asn", note, addedBy, createdAt }] }`, live bans and allowlist entries, newest 500 each. Below the owner `key` is a ref, `value` a `net-…` ref (an ASN shown as is) and addresses in `note` read `[ip]`. |
| POST | `/api/mod/risk/lists` | see notes | `{ list: "allow"\|"deny", kind, value, note?, days?, userId? }` | `{ success }`. `allow` takes `ip` or `cidr` (owner only; a v4 prefix of /8 or longer, v6 /16) or `asn` (`AS123`, `manager`+), and drops the cached verdicts. `deny` takes `did` or `hw` and needs `BAN_MEMBERS` and `VIEW_RISK`: `value` is the raw id, or the `dev-…`/`hw-…` ref a dossier showed plus that account's `userId`. `days` 0 or omitted is permanent; otherwise at least 1 and rounded up to whole days (`400` below 1). A hardware hash shared by many machines is a `409`, and so is a device on more than 10 accounts; hierarchy applies to every account on it. `note` ≤300 characters (the ban reason for `deny`). Audited as `network.list_added`. |
| DELETE | `/api/mod/risk/lists/:list/:id` | as for adding | — | `{ success }`. Removes an allowlist entry or a device ban by id; a device ban also needs the hierarchy over every account on it. Audited as `network.list_removed`. |
| GET | `/api/mod/risk/mode` | `mod`+ | — | `{ mode: "log"\|"enforce" }` (`site_settings.risk_mode`). |
| POST | `/api/mod/risk/mode` | owner | `{ mode }` | `{ mode }`. Audited as `risk.mode_changed`. |
| GET | `/api/mod/risk/stats` | `admin`+ | — | `{ signups24h, blocked24h, watched, autobans24h, wouldAutoban24h, autobansUndone7d, textBlocks24h, wouldTextBlock24h, coinBlocks24h, mode, ipQuota }`, cached 60 s. `autobans24h` and `textBlocks24h` count what was enforced; the `would…` pair count what log mode only wrote down. `ipQuota` is proxycheck's `{ limit, today, burstTokens, checkedAt, backoffUntil }` (read every 15 min), or null without `PROXYCHECK_KEY`. |
| POST | `/api/mod/risk/ip-backfill` | owner | `{ days?, max?, unchecked? }` | `{ looked, skipped, watched }`: looks up the addresses accounts used in the last `days` (default 30) that have no fresh cache row, banned accounts first, up to `max` (default 5000), 1,000 per proxycheck request. Each address is one query against the daily limit. With `unchecked: true` the addresses are those of sign-ups in the last `days` whose check got no answer (`ip_unchecked`), and each such sign-up then gets the re-check it missed: a VPN, proxy or Tor address watches the account for 14 days (banned accounts are skipped); `watched` counts them. `409` while one is running, `503` without `PROXYCHECK_KEY`, `502` if proxycheck fails. |

### Word filter

A manager-curated list checked on every channel message send, edit and image caption (`server/lib/wordFilter.ts`) while enforcement is switched on (it is by default; `MANAGE_FILTER` holders can turn it off from Mod Tools without losing the list) and the channel has not opted out (`channels.word_filter`, editable in channel settings). Matching ignores case and accents, reads fullwidth, math-alphabet and Cyrillic/Greek lookalike letters as plain Latin, lets each letter also match its common digit or symbol stand-ins (`a@4`, `e3€`, `i1!|`, `l1|`, `o0`, `s5$`, `t7+`, `b8`, `g9`, `z2`), allows up to two junk characters between letters (`b.a.d`, zero-width spaces) and any number of repeats of a letter. Spaces are never junk, so spaced-out words are not caught. Each entry has a match mode — `auto` (whole words for entries that start and end with a letter or digit, anywhere otherwise), `word` or `anywhere` — and an optional action; entries without one use the site default. Actions: `block` refuses the message with `400 { code: "word_filter" }` and the configured message; `censor` replaces every match with asterisks and sends the rest; `flag` sends it untouched. The strongest action among the words that hit wins (block > censor > flag). Whatever the action, every staff member gets a `filtered_message` event on the notify stream (`{ room, from, content, word, words, action, at }`) so the attempt shows in the channel for them only.

| Method | Path | Body |
| --- | --- | --- |
| GET | `/api/mod/filter` | — · `MANAGE_FILTER` or `MANAGE_REPORTS` (read-only for the latter; every write below stays `MANAGE_FILTER`). `[{ word, action, match, addedBy, createdAt }]`. `action` is `block`/`censor`/`flag` or null (site default). |
| POST | `/api/mod/filter` | `{ word, action?, match? }` · ≤64 chars, lower-cased, ≤500 entries. `action` omitted/`"default"` = site default. |
| PATCH | `/api/mod/filter/:word` | `{ action?, match? }` · Audited as `filter.word_updated`. |
| DELETE | `/api/mod/filter/:word` | — |
| GET | `/api/mod/filter/settings` | — · `MANAGE_FILTER`. `{ enabled, action, message, automod }`; `message` is null when the built-in text is used. |
| POST | `/api/mod/filter/settings` | Any of `{ enabled: boolean, action: "block"\|"censor"\|"flag", message: string, automod: boolean }` (≤200 chars, empty = built-in). Stored in `site_settings.word_filter_*` and `site_settings.automod_enabled`. Audited as `filter.enabled` / `filter.disabled` / `filter.settings_changed` / `automod.enabled` / `automod.disabled`. |
| GET | `/api/mod/filter-hits` | `?status=pending\|past` · `MANAGE_REPORTS`. Every message the filter caught (sends, edits and image captions, whatever the action), newest first; `past` is resolved + dismissed ordered by decision time. `[{ id, room, content, words, action, source, status, resolvedBy, resolvedAt, createdAt, user: { id, username, display } }]`, max 200. `content` is the text as sent, before censoring. |
| POST | `/api/mod/filter-hits/:id/resolve` | — · `MANAGE_REPORTS`. Audited as `filter.hit_resolved`. Returns `{ success, resolvedBy, resolvedAt }`. |
| POST | `/api/mod/filter-hits/:id/dismiss` | — · `MANAGE_REPORTS`. Audited as `filter.hit_dismissed`. |

### DM review (`cherri://mod`)

Regular staff only ever see flag excerpts; whole threads are for managers. Every call below is audited (`dm_flag.list`, `dm_flag.resolve`, `conversation.list`, `conversation.view`), and no audit entry carries message text.

| Method | Path | Body / Query | Notes |
| --- | --- | --- | --- |
| GET | `/api/mod/dm-flags` | `?status=open\|dismissed\|actioned` (default `open`) `&cursor=` · `VIEW_DM_FLAGS`. Newest first, 50 per page. `{ flags: [{ id, conversationId, messageId, source: "auto"\|"report", labels, score, excerpt, context, imageUrl, status, reviewedBy, reviewedAt, createdAt, sender: { id, username }\|null, reporter: { id, username }\|null }], nextCursor }`. |
| POST | `/api/mod/dm-flags/:id/resolve` | `{ status: "dismissed"\|"actioned", note? }` (note ≤500) · `VIEW_DM_FLAGS` + hierarchy over the sender (403 otherwise). Only resolves the flag; warn, mute and ban use the usual moderation endpoints. `409` if already resolved. Returns `{ success, status, reviewedBy, reviewedAt }`. |
| GET | `/api/mod/conversations` | `?all=1&q=<username>&deleted=1&cursor=` · `VIEW_CONVERSATIONS`. Non-deleted conversations with a message in the last 10 days; `all=1` lifts the 10-day limit; `deleted=1` lists closed or declined conversations instead (same filters); `q` matches member usernames (≤40). `lastMessageAt` desc, 50 per page. `{ conversations: [{ id, kind, name, members: [{ id, username }], messageCount, lastMessageAt, openFlags, deleted }], nextCursor }`. |
| GET | `/api/mod/conversations/:id/messages` | `?before=<messageId>&limit=50` (max 100) · `VIEW_CONVERSATIONS`. Read-only, oldest first, same row shape as channel messages plus `reactions`. Works on closed or declined conversations too (`conversation.deleted`). `{ conversation: { id, kind, name, members, deleted }, messages, hasMore }`. Audited as `conversation.view` on every call, with the member usernames and the number of messages returned. |

### Automod

CherriBot acts on its own while `site_settings.automod_enabled` is on (the default; the switch is `automod` above). Anyone holding a moderator permission is exempt. Windows live in memory (`server/lib/automod.ts`, thresholds are constants there), so a restart forgets them.

| Trigger | Action |
| --- | --- |
| 6 posted messages in 8 s, or the same message (ignoring case and spacing) 4 times in 30 s | The first time, a private warning (a `warned` notify, no infraction, no notice). Tripping it again within an hour of the last trip: a 10 min timeout set by CherriBot (`muted_by = "cherribot"`, so trial mods can't lift it), recorded as a `mute` infraction issued by `CherriBot`. Excusing that infraction lifts the timeout. Never shortens a longer timeout. Removes them from any voice call. |
| 6 very short messages (4 characters or fewer, e.g. `a`, `b`, `lol`, `yo`) in 20 s, even though each is different | Same warn-then-timeout path as above, and CherriBot also deletes those messages. |
| A link the link rule refuses (see `allowAnyLink`), or an offer to pass one by DM, counted per member over a day | The 3rd: a `warn` infraction issued by CherriBot. Every one after: a 3 hour timeout (`mute` infraction), set by CherriBot like the 10 minute one. |
| 5 word-filter hits (sends, edits or captions) in 60 s | A permanent, appealable ban by CherriBot, through the same path as `POST /api/mod/ban`. |
| A chat wall in a send or an edit (`isWall` in `server/lib/automod.ts`): 40+ lines averaging under 3 visible characters a line, 8+ combining marks stacked on one letter, or one unit of up to 4 characters repeated into a 500-character run. Code blocks are not exempt. | Refused before it is stored (`400 { error: "That message is too tall for chat.", code: "wall" }`), with no strike. From an account in probation and under a day old (`screenWall` in `server/lib/screening.ts`), the first is also a 60 minute CherriBot timeout and the second a permanent, appealable ban ("Automatic: chat walls from a brand-new account") through the screening autoban, which the kill switch and the breaker hold back. Answers to the automod switch for the timeout and the ban, not for the refusal. |

The timeout and the ban post a CherriBot notice ("… by CherriBot") and are audited with CherriBot as the actor.

### Lockdown

Raid controls, both gated on `LOCKDOWN`. Nothing is broadcast: other clients pick the change up from their next channel list, or from the `403` on their next send.

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/api/mod/lockdown` | — | `{ chatLocked, voiceLocked, signupsPausedUntil, … }`. `signupsPausedUntil` is `null` once it has passed. |
| POST | `/api/mod/lockdown` | `{ chatLocked?, voiceLocked?, signupsPausedMinutes? }` | Returns the new state. `voiceLocked` (`/lockvc`, `/unlockvc`) is separate from `chatLocked`: it shuts every voice channel to anyone without `LOCKDOWN` (`POST /api/voice/token` and `/api/voice/join` answer `403 "Voice is locked right now."`) and removes the non-managers already in a call. `chatLocked` locks every channel at once, on top of each channel's own `locked` flag: only `LOCKDOWN` holders can post or edit, everyone can still read, and `GET /api/chat/channels` reports every text channel as `locked`. `signupsPausedMinutes` makes `POST /api/auth/register` answer `403` for that long (max 1440, so a forgotten pause lapses on its own); `0` resumes. |
| GET | `/api/mod/dm-access` | — | Owner only. `{ access: "off"\|"staff"\|"everyone" }`. The site-wide DM switch; the default is `off`, so DMs stay closed until the owner opens them. |
| POST | `/api/mod/dm-access` | `{ access }` | Owner only. `access` is `off`, `staff` or `everyone`; anything else is `400`. Returns `{ access }` and writes a `dms.access_changed` audit entry (`changes: "off → staff"`). |
| GET | `/api/mod/play-access` | — | Owner only. `{ access: "off"\|"staff"\|"everyone" }`. The site-wide Playables switch; the default is `off`. `staff` lets accounts with moderator permissions in, and no guests. |
| POST | `/api/mod/play/remove-score` | `{ game, board, userId }` | `MANAGE_PROFILES`. Deletes that person's runs on a solo board, or their rating and record on a duel's. `400` for a group game's board, which only counts the last week. Writes a `play.score_removed` audit entry and clears the board caches. |
| POST | `/api/mod/play-access` | `{ access }` | Owner only. As above; anything else is `400`. Returns `{ access }` and writes a `play.access_changed` audit entry. |

### User-attached custom badges (bypasses roles)

All three need `MANAGE_BADGES`.

| Method | Path | Body |
| --- | --- | --- |
| GET | `/api/mod/user-badges/:userId` | — |
| POST | `/api/mod/user-badge` | `{ userId, title, icon?, color }`. `409` when the account already has two custom tags (its own plus its top role's). Also takes off the shop name tags the new tag leaves no room for. |
| DELETE | `/api/mod/user-badge/:badgeId` | `{ userId }` |

### Account actions

Subject to the hierarchy (an admin cannot rename a manager). Renames and avatar resets need `MANAGE_PROFILES`, the Admin tier's bit; deleting an account needs `MANAGE_ACCOUNTS`. Managers hold both.

| Method | Path | Body |
| --- | --- | --- |
| POST | `/api/mod/reset-username` | `{ userId, newUsername }` · `MANAGE_PROFILES`. `newUsername` is stored lower-cased. The target gets a `username_reset` push and every open chat page gets `user_meta`. |
| POST | `/api/mod/reset-display` | `{ userId, newDisplay }` · `MANAGE_PROFILES`. Same limits as the self-service display name (non-empty, 32 chars, control characters stripped). The target gets a `display_reset` push and every open chat page gets `user_meta`. |
| POST | `/api/mod/reset-password` | `{ userId, newPassword }` (8+ chars) · `RESET_PASSWORDS` + hierarchy. Signs the target out everywhere and sends them a `password_reset` push. Audited as `account.password_reset`. |
| POST | `/api/mod/reset-pfp` | `{ userId }` · `MANAGE_PROFILES`. Back to the default avatar, on the account and on every message it sent (messages keep a copy of the avatar). The target gets `pfp_reset`, every open chat page gets `user_meta`. |
| POST | `/api/mod/reset-banner` | `{ userId }` · `MANAGE_PROFILES`. Clears the account's banner (`400` without a `userId`, `404` for an unknown one, the moderation hierarchy applies). The target gets `banner_reset`. Audited as `account.banner_reset`. |
| POST | `/api/mod/reset-bio` | `{ userId }` · `MANAGE_PROFILES`. Clears the account's bio, same checks. The target gets `bio_reset`. Audited as `account.bio_reset`, without the text. |
| POST | `/api/mod/media` | `{ userId, revoked: boolean }` · `MANAGE_PROFILES`. Turns a user's chat images and GIFs off or back on, in every channel: `/upload` and a GIF send then answer `403`. Profile picture and banner are unaffected. The target gets `media_revoked` `{ revoked }`. Audited as `account.media_revoked` / `account.media_restored`. |
| POST | `/api/mod/dms` | `{ userId, disabled: boolean }` · manager tier (`MANAGE_ROLES`) + hierarchy. Turns direct and group messages off or back on for one user (`users.dms_disabled`; what it closes is under `/api/dms/status`). Audited as `account.dms_disabled` / `account.dms_enabled`. |
| POST | `/api/mod/terminate` | `{ userId }` · `MANAGE_ACCOUNTS`. Deletes user + sessions and removes them from voice, at once. `400` on your own account. |
| GET | `/api/mod/deletions` | · `BAN_MEMBERS` or `MANAGE_ACCOUNTS`. Pending self-deletions, soonest first: `{ deletions: [{ userId, username, display, pfp, requestedAt, dueAt, votes, voters, voted }], denyVotesRequired }`. `voters` are the usernames that voted to keep it; `voted` is whether the caller has. |
| POST | `/api/mod/deletions/:userId/approve` | · `MANAGE_ACCOUNTS` + hierarchy. Deletes the account now instead of at `dueAt`. `400` on your own, `404` when nothing is pending. Audited as `account.deletion_approved`. |
| POST | `/api/mod/deletions/:userId/deny-vote` | · `BAN_MEMBERS` + hierarchy. A vote to keep the account. Two votes from different staff cancel the deletion, or one from a manager or above; then the user can sign in again. One vote each (`409` on a second), `400` on your own, `404` when nothing is pending. Returns `{ success, denied }`. Audited as `account.deletion_vote`, plus `account.deletion_denied` when it cancels. |
| GET | `/api/mod/alts/:userId` | · `VIEW_ALTS` or `MANAGE_PROFILES`. `VIEW_ALTS` is a role toggle that anyone holding `BAN_MEMBERS` gets regardless (`withImpliedPermissions`). Other accounts that logged in or registered from any device this one did (`user_devices`, recorded at login/register and seeded from `users.last_fingerprint`). `{ devices, accounts: [{ id, username, display, pfp, createdAt, banned, timedOut, sharedDevices, crowdedDevices, lastSeen }] }`, max 50, strongest match first. A device is crowded when more than 10 accounts share it (identical school laptops shared a fingerprint before it was salted per install, see register), so `crowdedDevices === sharedDevices` is a weak match. Fingerprints are never returned. |
| GET | `/api/mod/activity?user=&before=&after=&until=&cat=&q=` | · `VIEW_ACTIVITY`, any account (no hierarchy check), 120/min. Reading one account's activity through any of the `/api/mod/activity` routes is audited as `account.activity_viewed`, at most once per staff member and account every 30 minutes. The activity log newest first: one account's with `user` (id or username, `404` if unknown), everyone's without. `{ entries: [{ id, userId, action, detail, at, cat, flagged }], users: { [id]: { username, display, pfp } }, next, latest, gap, scannedTo }`. `before` pages back (pass `next`); `after` alone is the live poll (up to 200 newer rows, `gap` when there were more; `latest` is the newest id so the poll advances even when nothing matched); both together bound a range. `until` (a date) starts the page at that moment. `cat` is one of `chat sites media games social shop account safety`; `q` (max 100) is a case-insensitive match on the action and detail. A filtered read looks at 5,000 rows per request; when it runs out first, `next` and `scannedTo` say how far back it searched. `action` is `status` (detail `{ kind, title, subtitle }`, recorded whatever the user's activity scope), `auth.login` / `auth.register`, `presence.offline` (detail `{ since }`: one per visit, written when they leave), or `METHOD /route/:pattern` for any other successful write request (detail is the route params, fingerprints and IPs dropped; bodies are never logged; heartbeats and other timer traffic are skipped). Kept 30 days. `400` on a bad cursor, date, category or search. |
| GET | `/api/mod/activity/visits?user=&before=&until=&cat=&q=` | · `VIEW_ACTIVITY`, `user` required. The same log as visits, newest first, 15 per page: `{ visits: [{ start, end, live, estimated, partial?, firstId, lastId, counts, top, groups }], next }`. A visit is the span between coming online and the `presence.offline` marker; rows no marker covers are split on 30-minute gaps and marked `estimated`. `groups` fold runs of the same kind in the same place (`{ cat, place, firstId, lastId, start, end, n, actions, titles, flagged, match? }`); `top` is the busiest channel and the statuses held longest. With `cat`/`q` it reads 5,000 rows and only matching visits come back, matching groups marked `match`. |
| GET | `/api/mod/activity/summary?user=` | · `VIEW_ACTIVITY`. The last 7 days: `{ user: { id, username, display, pfp, createdAt }, seen, totals, tops: { channels, sites, media, games, profiles }, flagged, visits7d: [[start, end]] }`. Counts for channels and profiles, milliseconds for the rest. |
| GET | `/api/mod/online` | · `VIEW_ACTIVITY`, 120/min, one snapshot per 5 s for every caller. Everyone online with what they are doing now, whatever their scope: `{ count, users: [{ id, username, display, pfp, idle, status: { kind, title, subtitle, at } \| null }] }`, latest status change first. |
| POST | `/api/mod/activity-access` | `{ userId, blocked: boolean }` · Owner only. Takes the activity console (and the last-seen line) from one person whatever their roles grant, or gives it back; their other permissions are untouched, and owners can't be blocked. Stored as `users.activity_blocked`. Audited as `account.activity_blocked` / `account.activity_unblocked`. `400` without both fields, `404` for an unknown user. |
| POST | `/api/mod/view-as` | `{ userId }` · Owner only. Returns `{ token, username, expiresAt }`: a session token for that account that lasts an hour, for the window the profile card's "Sign in as them" opens with their cloud save from every address they used and their settings (`src/lib/viewAs.ts`). Anything done in it is done as them. A token made here is refused (`403 { error: "Not from a view-as window" }`) only on the calls that would act on the owner's browser instead of their account: `/api/auth/device`, `/api/auth/refresh`, `/api/auth/logout`, `/api/auth/delete` and `/api/push/subscribe`, plus `/api/auth/accept-terms`, which only the person can answer (`viewAsRefused()` in `server/lib/auth.ts`). `/api/auth/me` records no IP for it and, once it expires, does not fall back to the refresh cookie (the owner's). It still opens a banned account. Logged in the owners' own sign-in log below (as `signed in`), not the audit log; entries written before that change carry `account.view_as` in the audit channel. `400` without `userId` or for your own account, `404` for an unknown user. |
| GET | `/api/mod/view-as/log` | Query: `user?` (an account id), `before?` (an entry id) · Owner only. `{ entries: [{ id, at, action, status, owner: { id, username }, user: { id, username } }] }`, newest first, 100 a page. `action` is `signed in`, or the method and path of a request a view-as window sent that was not a read, with its status (`POST /api/chat/channels/general/messages`, 200). The chat and audit logs show those requests as the person's own; this is the one record that names the owner (`server/lib/viewAsLog.ts`, table `view_as_log`). The mod panel's Sign-ins tab reads it. |
| POST | `/api/mod/bot/post` | `{ room, messages: string[] }` · Owner only. CherriBot posts each entry in `room` as its own message, live (broadcast, unread dot, @mention pings), up to 100 a call, each at most the normal message length. `{ ids }` in order. One audit entry per call (`chat.bot_posted`, with the count). `400` for a missing room, an empty or over-long entry or too many, `404` for an unknown channel. |

### Coins and ledger

Read-only for `MANAGE_PROFILES` (Admin+); changing a balance is owner-only. The Credits tab in the mod panel uses these.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/mod/coins` | `?q=&page=&limit=` · `MANAGE_PROFILES`. Balances, richest first: `{ items: [{ id, username, display, pfp, coins }], total, page, limit }`. |
| GET | `/api/mod/coins/:userId` | `MANAGE_PROFILES`. `{ id, username, coins, earnedToday, recent }` (last 25 ledger rows). |
| GET | `/api/mod/ledger` | `?q=&userId=&type=&before=` · `MANAGE_PROFILES`. Every coin movement, newest first, 50 per page: `{ rows: [{ cursor, userId, username, delta, reason, label, createdAt }], nextCursor }`; pass `nextCursor` back as `before`. `type` is `all` (everything but per-message earnings and casino rows, the default), `purchases`, `gifts`, `staff` (grants, deductions, refunds), `earnings` (messages and achievements) or `casino` (bets, payouts and refunds). `userId` pins one account; otherwise `q` matches usernames, display names and ids. `label` is the reason in words, with shop item names. |
| POST | `/api/mod/coins/adjust` | `{ userId, amount, note? }` · Owner. Audited as `account.coins_adjusted`. |

### AI usage

Staff have no daily limit on the assistant (see [AI chat](#ai-chat)), so the AI usage tab in the mod panel shows how much each of them uses it. Counts only; nothing that was asked or answered is stored.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/mod/ai-usage` | `MANAGE_PROFILES`. Staff-tier rows of `ai_usage_daily` for the last 30 UTC days that belong to an account (the browser and network rows of [the gate](#the-gate) have none, and staff are not counted on them), busiest first: `{ items: [{ id, username, display, pfp, today, week, month, inputChars, images, lastAt }] }`. `today`, `week` (7 days) and `month` (30 days) are request counts; `inputChars` and `images` cover the 30 days. Someone who has not used the assistant while staff is not listed. |

### Owner-only overrides

| Method | Path | Body |
| --- | --- | --- |
| POST | `/api/mod/bulk/terminate` | `{ userIds }` (1–200). Runs `/api/mod/terminate` for each id. Your own id is skipped rather than refused; accounts the hierarchy protects, or that fail, come back in `failed`. `{ success, terminated, failed: userId[], skippedSelf }`. Audited once as `account.bulk_terminated`. |
| POST | `/api/mod/bulk/coins` | `{ userIds, amount, note? }` (1–200 ids; `amount` a non-zero whole number up to ±1,000,000; `note` ≤120 chars). The same adjustment as `/api/mod/coins/adjust` for each id: a deduction larger than a balance empties it (`clamped`). `{ success, changed, clamped, missing, skippedProtected }`. Audited once as `account.bulk_coins_adjusted`. |

A reset signs the user out everywhere: sessions are deleted and existing access tokens refused.

---

## Chat

### Channels & categories

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/chat/channels` | Public channels visible to the caller, with `postRoleIds`, `viewRoleIds`, `canPost`. A channel's view and post role lists bind everyone below the manager tier: `MANAGE_ROLES` (or `ADMINISTRATOR`) skips them, `MANAGE_CHANNELS` does not. A channel whose `channels.view_tag` holds a shop item id is visible (listed, readable, postable, searchable) only to members who have that item equipped, with the same bypass; the column is set by hand in the DB, and the chat page refetches this list when the caller's own `user_meta` arrives (an equip or unequip). |
| POST | `/api/chat/channels` | Body: `{ name, postRoleIds?, viewRoleIds?, kind? }` (`kind: "text"\|"voice"`). `MANAGE_CHANNELS`. |
| PATCH | `/api/chat/channels/:name` | Body: any of `{ categoryId, position, allowMedia, allowAnyLink, wordFilter, trustedOnly, slowmode, postRoleIds, viewRoleIds }`. `trustedOnly: true` makes the channel read-only for anyone who isn't [trusted](#trusted-members) (staff always are): they can still read it, `canPost` is false and a post is `403`. `wordFilter: false` exempts the channel from the word filter. `allowAnyLink: true` exempts it from the cherri-only link rule (default `false`). Slowmode clamped 0–21600 s; when it changes, CherriBot says so in that channel ("Slowmode is on: one message every 10 seconds." / "Slowmode is off."). `MANAGE_CHANNELS`, except that a body containing only `slowmode` is also allowed with `SET_SLOWMODE` on a channel you can view. `locked: boolean` additionally needs `LOCKDOWN`; while a channel is locked only `LOCKDOWN` holders can post in it or edit their messages there, and everyone can still read. On a voice channel `locked` and `trustedOnly` govern joining instead of posting: a locked voice channel is for `LOCKDOWN` holders only, a trusted-only one for trusted members and staff. Turning either on removes the people already in the call who no longer qualify. A `MANAGE_CHANNELS` holder below the manager tier gets `403` on a channel whose view or post role lists leave them out. |
| DELETE | `/api/chat/channels/:name` | Deletes messages/roles/channel. `#general` cannot be deleted. Below the manager tier, `403` on a channel whose view or post role lists leave the caller out. Messages go in slices of 2,000 with the event loop running in between, so a large channel takes a while to answer and is not removed atomically: the channel row is deleted last, and if the server stops part-way the channel is still there and a second `DELETE` finishes it. |
| POST | `/api/chat/channels/reorder` | Body: `{ items: [{ name, categoryId, position }] }`. |
| GET | `/api/chat/categories` | List categories. |
| POST | `/api/chat/categories` | Body: `{ name }`. |
| PATCH | `/api/chat/categories/:id` | Body: `{ name?, position? }`. |
| DELETE | `/api/chat/categories/:id` | Detaches channels then deletes. |
| POST | `/api/chat/categories/reorder` | Body: `{ items: [{ id, position }] }`. |
| POST | `/api/chat/audit/start` | Owner-only. Body: `{ channelName }`. Enables audit logging or moves the single server-wide destination. Exposed in chat as `/startlog`. |
| POST | `/api/chat/audit/stop` | Owner-only. Stops future audit messages without deleting existing history. Exposed in chat as `/stoplog`. |
| POST | `/api/chat/chat-log/start` | Owner-only. Body: `{ channelName }`. Copies server-channel sends, edits, and deletes to one persistent destination. Exposed in chat as `/startchatlog`. |
| POST | `/api/chat/chat-log/stop` | Owner-only. Stops future chat log messages without deleting existing history. Exposed in chat as `/stopchatlog`. |

Cherribot writes successful permission-gated staff actions into the configured
audit channel. The newest `/startlog` destination wins and persists across
restarts. Audit entries redact IP addresses, device fingerprints, passwords,
tokens, report evidence, and private message content. The active destination
cannot be deleted until logging is moved or stopped; audit delivery failures
are reported server-side but never undo a completed moderation action.

Chat logging uses a separate destination from the staff audit feed. It records
server-channel messages and attachment types, plus text edits and individual
deletions. DMs and messages written in the destination itself are excluded.
The active chat-log destination cannot be deleted until logging is moved or
stopped.

### Messages

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/chat/channels/:name/messages` | Query: `before`, `after`, `limit` (1–100, default 50). Returns messages with `reactions`. A casino card is a Cherribot message with empty `content` and the card in `casinoJson` (see [Casino](#casino)). |
| POST | `/api/chat/channels/:name/messages` | Body: `{ content?, replyToId?, gifId?, gifUrl?, trackShare?, sharedPlaylistId?, partyInvite?, linkCheck?, poll? }` (`gifId` is a Giphy id the server resolves itself; `gifUrl` is the older client's form; `poll` is described under [Polls](#polls)). Max 2000 chars; the admin tier and owners (`MANAGE_PROFILES`) have no cap of their own, so staff can post a guide or announcement (a request over 100,000 characters is still refused with `400 Message too long`, before anything reads it). `#`/`##`/`###` headings are moderator-only: for anyone else the server stores the line with a zero-width space after the hashes so it shows as typed. A GIF, song share or image upload starts a shared 15 s cooldown (`429 Media cooldown: wait …`); moderators are exempt. Enforces the ERP block, the word filter, mute/ban, slowmode (`MANAGE_CHANNELS` and `SET_SLOWMODE` are exempt), the link rule, the screening checks below, the media allow flag (`403 { error, code: "media_not_allowed" }`, which makes the client offer the channel that does allow media), and Giphy URL allowlist. Unless the channel has `allowAnyLink` on, a link (`http(s)://`, `www.`, or a bare domain with a common TLD, also when spaced out like `site . com` or `https : //`; spaces are dropped before the check) passes only if its host is jitsi (contains `jitsi`, or is `jit.si` / `*.jit.si`) or the page is a Cherri or Fern build: the server fetches it (public addresses only, 3 redirects, 5 s, 256 KB) and looks for `__cherriHs` and the title of a build (`cherri`, `fern`, or `Dashboard | Coursera`, which is what a Cherri build has carried since the cloak preset became its default). A page that is not a build gets one more question: the server asks the same host for `GET /api/site/proof?n=<nonce>` and passes the link if the answer is its own signature of the nonce. That is what lets the site's own domains through, since the edge gate shows any visitor without its cookie (this fetch included) a cover page instead of the build. Results are cached per URL (6 h pass, 10 min fail); more than 5 links to fetch is blocked. `403 { error: "Only links to this site are allowed in this channel" }` otherwise; the error never names jitsi. A blocked attempt is logged to the Filter tab and sent to staff as a `filtered_message` with the blocked hosts as `words` (it does not count toward automod). A `/check [filter] <url>` command whose url fails the rule gets `403 { error, code: "private_check" }` instead and is not reported; the client then runs the check for the sender alone. A `linkCheck` card's `url` goes through the same rule. `MANAGE_CHANNELS` is exempt. The same rule applies to edits (`PATCH /api/chat/messages/:id`). The rule also refuses arranging to pass a link by DM (`offersLinkByDm()` in `server/lib/linkAllow.ts`): a message, edit or caption with a DM word (`dm`, `pm`, `inbox`, `message me`) within 40 characters of `link` or `url`, or with a DM word while replying to a message that says `link` or `url` ("can dm it" under "when is the link?"); a negated one ("don't dm links") passes. `403 { error: "Links aren't handed out in DMs. A link to this site can be posted right here." }`, logged to the Filter tab with `words: ["link by DM"]` and counted as a blocked link. Moderators are exempt. A GIF from a user whose media was revoked (`/api/mod/media`) is `403`. Broadcasts + notifies mentions: `@user`, `@everyone`/`@here` (`MENTION_EVERYONE`, online users only) and `@staff` (`PING_STAFF`, every staff member, offline ones by push). `mentionsEveryone` and `mentionsStaff` are stamped on the row from the sender's permissions. |
| POST | `/api/chat/channels/:name/bot` | Body: `{ command, arg?, replyToId? }`, `command` one of `flip`, `roll`, `8ball` (`8ball` needs `arg`, max 300 chars). Rolled server side and posted as Cherribot. Same ban/mute/post-access checks as a message. The `8ball` question goes through the ERP block, the word filter (`400 { error, code: "word_filter" }` on block), the channel's link rule (`403`, same cherri/jitsi exemptions as a message) and the screening checks below. `429` inside a 10 s per-user cooldown (across all channels), channel slowmode (shared with messages), or personal slowmode; `MANAGE_CHANNELS` and `SET_SLOWMODE` are exempt from the first two. Returns the inserted message. 20/min. |
| POST | `/api/chat/channels/:name/upload` | Multipart image upload (≤5 MB). Cherri Plus only. `403` if staff revoked the user's media (`/api/mod/media`). Fields: `caption`, `replyToId`. The caption follows the channel's link rule (`403`, as a message), and gets the ERP block and the screening checks below. Runs content moderation: `422` if flagged, `400` if the image can't be decoded or is too large to, `503` if OpenAI couldn't be reached. A still image over 200 KB is stored re-encoded as WebP, at most 1600 px on its long edge, so the message's `imageUrl` can end in `.webp`. |
| POST | `/api/chat/channels/:name/purge` | Body: `{ count }` (1–100). Deletes N most recent. `PURGE_MESSAGES` (single delete stays `MANAGE_MESSAGES`), and the channel must be one you can view. Messages by staff at or above your level are skipped. Refused in the audit-log and chat-log channels unless you are an `ADMINISTRATOR`. The chat-log entries for one purge are written together and share one timestamp. |
| POST | `/api/chat/messages/:id/react` | Body: `{ emoji }` (≤16 chars). Toggles per-user reaction. In a DM, members of a live conversation only (`404` for anyone else), and the update goes to members as a `dm_reaction` notify frame. `403` while the caller is banned or timed out. |
| PATCH | `/api/chat/messages/:id` | Body: `{ content, linkCheck? }`. Channels only (`404` for a DM message: edit it through `PATCH /api/dms/:id/messages/:messageId`). Author only (`403` otherwise), 30/min. Same length limit, heading rule, ERP block, word filter, link rule and screening checks as a send; `403` while banned, timed out, or in a locked channel without `LOCKDOWN`. `linkCheck` replaces the card on a message that already has one. `400 "Nothing to update"` when nothing changed, `400 "Empty message"` for blank text on a message with no attachment. Returns the updated row and broadcasts `{ type: "edit", messageId, content, editedAt, linkCheckJson? }` to the room. |
| DELETE | `/api/chat/messages/:id` | Author or `MANAGE_MESSAGES`. Someone else's message in the audit-log or chat-log channel needs `ADMINISTRATOR`. A DM message is `404` here unless the caller holds `VIEW_CONVERSATIONS` (plus hierarchy over the author for someone else's); that delete is audited as `conversation.message_deleted`, the row is copied to `dm_deleted_messages` and members get a `dm_message_delete` frame. Authors delete their own DMs through `/api/dms`. |
| GET | `/api/chat/search` | Query: `q` (FTS5 words; a term of 3+ characters is prefix-matched, a shorter one matches the whole word), `in` (a channel or DM id; `all` is every viewable channel and DM except the audit and chat-log channels, which are searched only by name), `cursor` (a message id), `limit` (1–50, default 25). Staff only (any moderation bit, trial mods included; `403` otherwise): `from` and `mentions` (repeatable usernames), `has` (repeatable: `link`, `image`, `gif`, `poll`, `music`; any of), `author` (`user`\|`bot`), `before` / `after` (dates or ISO instants). Needs `q` or a staff filter. Never reaches past view roles or into a DM the caller isn't in (`404`). Returns `{ results: [{ id, fromUserId, username, display, avatarUrl, content, badges, sentAt, room, toUserId, replyToId, imageUrl }], nextCursor }`, newest first. 30/min. |

**Screening.** The text of a channel send, edit, caption or `/8ball` goes through a slur check first and then, for two kinds of account, the model (`WATCH_CHECK_MODEL`, default `dynamic/primary`, waited for up to `WATCH_CHECK_TIMEOUT_MS`, default 10000 ms, since it reasons before it answers). A **probation** account is under 72 hours old and is neither staff nor granted trust (`PROBATION_HOURS`). A **watched** account has an active watch (`watchedUntil` in the future; see [Risk](#risk)).

Every message of a probation account (all 72 hours) or a watched one goes to OpenAI's omni-moderation first, which is free (`OPENAI_MODERATION_URL` is that endpoint; leave it unset outside local test runs). Only a message it scores sexual, involving minors or hateful goes on to the model, which costs tokens: sexual 0.20 or minors 0.10 or more for both kinds, hate 0.40 or more for a new account and 0.30 for a watched one (`ESCALATE_PROBATION`, `ESCALATE_WATCHED` in `server/lib/screening.ts`). Sexual slang and hate slogans or Nazi references (`SLANG_RE`, `HATE_RE`: Hitler, heil, nazi, swastika, KKK, 1488, 14 words, white power and the like, racism) go to the model whatever omni scored, since omni scores them near zero; the model still decides. No answer from omni lets the message through. The model blocks sexual content and hate speech (slurs, also misspelled or run together, hate toward people for who they are, and promoting racism or Nazism with slogans, symbols or coded numbers, but not history or news talk about them); a strike's reason and message name which. Then:

- A model block at 0.85 confidence or more that omni backs on the same thing (sexual 0.5 or minors 0.2 for sexual content, hate 0.7 for hate speech) bans a watched account, and a new account that already has a strike in the last 24 hours (below).
- Any other model block at 0.5 or more refuses the message and is a **strike**. Strikes in the last 24 hours time the account out through CherriBot, longer each time: 15 minutes, 2 hours, 1 day, then 7 days for the fourth and every one after (`STRIKE_TIMEOUT_MINUTES`). The timeout is an ordinary automatic one: an infraction, a notice in the channel and the `muted` push, appealable from Account standing. With automod off the strike is refused as `screened` and nobody is timed out.
- No answer from the model (timeout, error, empty reply): omni decides alone. Sexual 0.85, minors 0.5 or hate 0.9 or more is a strike, sexual 0.6, minors 0.3 or hate 0.7 or more is refused without one, anything less goes through.
- No block, or one under 0.5, goes through.

The slur check holds for all 72 hours of probation and for the whole watch, as do a new account's second plain n-word and its link refusal below. It also holds for every other account that is not staff, for an n-word in any spelling or any disguised slur: the message is refused as `word_filter` and CherriBot times the account out for 1 day (`SLUR_MUTE_MINUTES`, reason "Using a slur"; an ordinary automatic timeout, appealable). With automod off it is refused only. A plain slur of any other family from such an account is left to the word filter. Two or more slurs run together into one word with no space between them (one of them long, or three of any) count as disguised. An account under a day old (`NEW_ACCOUNT_SLUR_MINUTES`) is banned instead, for an n-word or a disguised slur, or for any second slur since it was made. If that ban is held back (automod off, the breaker, an exemption), it falls back to the timeout.

Refusals on a send, and the same on edits, captions and `/8ball`:

- `403 { error: "You are banned from chat", code: "banned", reason, until }` when an automatic ban fires: a disguised slur from a new or watched account, a second plain n-word within 72 hours from a new account, a slur from an account under a day old or its second slur of any kind, or a model block at 0.85 confidence or more that omni-moderation backs on the same thing (above), on a watched account or on a new one already struck in the last 24 hours. It is an ordinary, appealable account ban. Only the n-word has a second strike: every other slur is also a name or an everyday word somewhere. A model block without omni's agreement is a strike instead.
- `400 { error, code: "word_filter" }` for a plain slur that does not ban: a new account's first plain n-word, any other plain slur from a new account, and any from a watched account older than 72 hours. A plain n-word also puts the account on watch for 14 days; a plain slur of any other family is refused only, since each is also a name or an everyday word somewhere. A disguised slur whose ban is held back is refused and watched, whatever its family. A refused n-word or disguised slur also times the account out for 1 day while automod is on. Plain means spelled as itself: case, accents and other combining marks, one visible separator inside the word (`a.b`, `a-b`, `a,b`, `a'b`) and digits after it (`word123`) do not make it disguised. Substitutes, lookalike letters, hidden characters, spelled-out or stretched letters and two or more separators do. A link's path and query, a word led by `$` or `5` (`$name`, `${name}`, `5pics`) and spelled-out notes (only the letters A to G, with or without a number after them) are not read at all; a link's host is, each label as its own word.
- `403 { error: "You've been timed out for 15 minutes: sexual content isn't allowed.", code: "timed_out", reason, until }` on a strike ("hate speech" in place of "sexual content" for one), the same `reason` and `until` as the `403 "You are timed out"` a timed-out account gets.
- `400 { error, code: "screened" }` when a message is refused without a timeout: omni alone with the model unavailable, or a strike while automod is off.
- `403 { error, code: "probation_links" }` for a link the link rule refuses, from a new account that is not watched, whatever the channel's `allowAnyLink` says.
- `403 { error: "New accounts can't sign up or post from this network right now.", code: "network_closed" }` for any message from a new or watched account on a [closed network](#risk).

The ERP block (erotic roleplay and sexual solicitation) answers `400 { error, code }`, with `code` naming the rule that matched. It also covers channel edits, captions and `/8ball`. A session on a banned device (its browser device id) gets the same `403 "You are banned from chat"` as an account ban on sends, edits, captions, reactions and bot commands, unless the account is device-ban exempt (`POST /api/mod/hw-ban/exempt`).

`risk_mode` (`log` by default, `enforce` when the owner sets it with `POST /api/mod/risk/mode`) decides whether the model's answers take effect. In `log` they are only recorded for staff to review, and nothing from the model is refused or banned. In `enforce`, the `screened`, `timed_out`, `probation_links` and `network_closed` refusals, the strike timeouts and the watched-account bans apply; in `log` a would-be strike is a `text_block` row with `enforced` 0 and `wouldTimeout` minutes, and log-mode strikes never count toward the ladder once it enforces. Slur bans ignore `risk_mode`: only the automod switch turns them off, and the message is then refused as `word_filter`. The automatic-ban breaker and a staff exemption hold a slur ban back in the same way. The breaker counts accounts, not messages: it opens at eight accounts autobanned in an hour, and a model ban it holds back is a strike instead. Messages from one account screened together ban it once.

### Polls

A poll is created with the message that carries it: `poll: { question, options }` on a send, which needs `CREATE_POLLS`, a question of up to 200 characters and 2–10 distinct options of up to 80. All routes require auth. A poll view is `{ id, question, options, closed, createdBy, totalVotes, myVote, counts }`; `counts` is `null` until the viewer has voted or the poll is closed, so results cannot be read before voting. A vote or a close sends `{ type: "poll_update", pollId, totalVotes, closed }` to the poll's channel, and a delete sends `{ type: "poll_update", pollId }`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/polls/:id` | The poll as the caller may see it. `404` unknown. |
| POST | `/api/polls/:id/vote` | Body: `{ option }`, the option's index. One vote each; voting again moves it. Returns the view. `409` once closed, `400 "Invalid option"`. 30/min. |
| POST | `/api/polls/:id/close` | The creator, or `MANAGE_POLLS` + hierarchy on the creator (then audited as `poll.closed`). Returns the view. `409` if already closed. |
| DELETE | `/api/polls/:id` | Same gate (audited as `poll.deleted`). Deletes the poll and its votes and detaches it from its message. `{ ok: true }`. |

---

## Voice / LiveKit

Voice rooms live inside "voice" channels. LiveKit config comes from `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and either `LIVEKIT_PUBLIC_URL` or a derived `wss://<host>/livekit`.

| Method | Path | Body | Description |
| --- | --- | --- | --- |
| POST | `/api/voice/token` | `{ room }` (a `kind` sent by older clients is ignored) | Issues a LiveKit access token + `{ url, canScreenShare }`. The token lasts 10 minutes (LiveKit refreshes it for anyone still connected) and carries `iat` in its participant metadata for the webhook. The token can't publish while the caller is server-muted (`users.voice_muted`). `403` while the caller is chat-banned or timed out, when the channel is `locked` and the caller lacks `LOCKDOWN` ("Only managers can join this voice channel."), or when it is `trustedOnly` and the caller isn't [trusted](#trusted-members) (staff always are). `503` if not configured. |
| POST | `/api/voice/join` | `{ room }` | Marks the caller present. `403` while chat-banned or timed out, or when the channel's `locked` / `trustedOnly` keeps the caller out (same messages as `/api/voice/token`). |
| POST | `/api/voice/heartbeat` | `{ room }` | Keeps presence alive. |
| POST | `/api/voice/leave` | `{ room }` | Explicit leave. |
| GET | `/api/voice/rooms` | — | Visible voice channels + their current participants (`{ userId, username, pfp, serverMuted }`). 60/min. Presence watchers get `{ type: "voice_rooms_changed", rooms: [{ name, participants? }] }` at most once a second for the rooms that changed: a room everyone may view (no view roles) carries its roster and clients that list it update without a request; a restricted room is only a name, and only the tabs that list it refetch this route (per-user filter), so its roster is never broadcast. |
| POST | `/api/voice/mod/mute` | `{ userId, muted?, minutes?, reason?, room? }` | `MUTE_MEMBERS` + hierarchy. A **VC mute**: `muted: false` lifts it, otherwise it mutes. `reason` is required to mute; `minutes` blank or 0 is permanent (up to a year otherwise). It takes the microphone and the chat together: a chat timeout of the same length is set too (capped at 28 days, so a permanent VC mute gets 28 days of chat timeout; a longer staff timeout stands), CherriBot says so in chat, and it is recorded as a `mute` infraction whose reason reads `VC mute: …` (one per mute; tightening one in force adds none). Lifting it (here, or by lifting the chat timeout from the profile) lifts both halves; a staff timeout that only overlaps one is left alone. Stored on the account (`users.voice_muted`, `voice_muted_until`), so it holds across rejoins and applies to their next call; live calls lose publish rights at once, and a timed one gives the microphone back by itself within 30 s of ending. Returns `{ ok, muted, inVoice, until }`. Audited as `voice.muted` / `voice.unmuted`. |
| POST | `/api/voice/mod/disconnect` | `{ userId }` | `MUTE_MEMBERS` + hierarchy. Removes them from every voice room they're in (they can rejoin). `404` when they aren't in one. Audited as `voice.disconnected`. |
| POST | `/api/voice/webhook` | LiveKit webhook (`application/webhook+json`) | Called by livekit-server, verified with the API key/secret (`401` otherwise). On `participant_joined` in a `v3-channel-*` room, removes the participant if the account is gone, the token's `iat` is not after `users.tokens_valid_after` (kick, password reset, deletion request), or they are chat-banned, device-banned or timed out, or the voice channel is now `locked` (caller lacks `LOCKDOWN`) or `trustedOnly` (caller isn't trusted). Returns `{ ok, removed }`. Needs a `webhook:` block in livekit.yaml pointing at `http://127.0.0.1:<BACKEND_PORT>/api/voice/webhook`. |

---

## Watch parties

In-memory sync sessions for the music player. All routes require auth.

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/party/create` | Body: `{ music? }` (snapshot). Returns party roster + music. |
| GET | `/api/party/:id` | Roster + music. `404` if ended. |
| POST | `/api/party/:id/join` | Adds caller to roster. |
| POST | `/api/party/:id/leave` | Leaves; host leaving ends the party. |
| POST | `/api/party/:id/open-control` | Body: `{ openControl }`. Host-only toggle. |
| POST | `/api/party/:id/position` | Body: `{ seconds?, playing? }`. Host-only. |
| POST | `/api/party/:id/control` | Body: `{ type, … }` where `type` is a synced music command (`cherri:music:play`, `pause`, `resume`, `seek`). Requires host or open-control. |

---

## Playlists

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/playlists` | Playlists owned or collaborated on. |
| GET | `/api/playlists/:id` | Single playlist (any authed user). |
| POST | `/api/playlists` | Body: `{ name, tracks? }`. |
| PATCH | `/api/playlists/:id` | Body: `{ name?, tracks?, isPublic? }`. Owner or collaborator; `isPublic` owner only. Renaming a public playlist, or making one public, with a link in the name that is not a cherri build gets `400 "Only links to this site are allowed here"` (same rule as a bio). |
| DELETE | `/api/playlists/:id` | Owner only. |
| POST | `/api/playlists/migrate` | Body: `{ playlists: [{ name, tracks }] }`. Bulk-imports as new playlists. |
| POST | `/api/playlists/:id/collaborators` | Body: `{ username }`. Owner only. |
| DELETE | `/api/playlists/:id/collaborators/:userId` | Owner may remove anyone; a user may remove themselves. |
| GET | `/api/users/:username/playlists` | Public. That user's public playlists, newest first: `[{ id, name, trackCount, cover, updatedAt, owner: { id, username, display, pfp } }]`. `404` unknown user. |
| GET | `/api/playlists/search` | Public. Query: `q`. Up to 60 public playlists whose name, owner username or owner display name contains `q`, in the same shape. An empty `q` returns `[]`. |

---

## Music taste

What a listener plays, skips, likes and hides, which autoplay, the "made for you" mixes and the DJ lean on. Signed-in only (`401` otherwise), and served by the chat process: the paths are not under `/api/music/`, which Caddy sends to the media process. Songs are matched across sources by a normalized `title|lead artist` key, so a song heard on Tidal and on YouTube Music is one row. A track is stored as `{ id, source, title, artist, artistId, album, albumId, artwork, duration, isrc }`; other fields are dropped.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/taste` | `{ artists, hidden: { artists, tracks }, recent, mixes, stats: { plays, tracks, liked } }`. `artists`: top 30 by affinity, `[{ key, name, artistId, affinity, plays }]`. `recent`: the last 200 song keys, newest first. `mixes`: `[{ key, kind, title, subtitle, covers, seeds, tracks?, artistId?, discover? }]`, seed sets only (`repeat` and `throwback` carry the `tracks` to play; `discover` and `artist:<key>` are fetched from `POST /api/music/radio`). Hidden artists and disliked songs are in no mix. 60/min. |
| POST | `/api/taste/events` | Body: `{ events: [{ track, listenedS, durationS, ended, auto, at }] }`. At most 50 are read; a bad event is dropped, not refused. Seconds are clamped to 0..7200, `at` (epoch ms) to the last 7 days. A play under 30 s (or under half a short song) that did not end is a skip. `204`. 30/min. |
| POST | `/api/taste/feedback` | Body: `{ track, value }` with `value` `1` (like), `-1` (not interested) or `0` (clear), or `{ artist: { name, artistId? }, value }` with `-1` (hide) or `0` (unhide). `{ ok: true }`. 60/min. |
| POST | `/api/taste/import` | Body: `{ favs: Track[], recent: Track[] }` (first 500 and 30 read). Seeds an empty store from the browser's likes and recents; does nothing once the listener has any rows. `{ imported }`. 3/min. |
| DELETE | `/api/taste` | Clears the listener's whole history, likes and hides. `{ ok: true }`. |

---

## Music

Search and metadata come from Tidal (`api.tidal.com` first, with the HiFi mirrors in `server/config/music-sources.json` as fallback). When `MONOCHROME_TRACKS_URL` is configured, primary audio streaming resolves through that streamer API (optionally fronted by the standalone Node rotating-egress forwarder `server/scripts/music-egress.mjs` with `MUSIC_EGRESS_UPSTREAM` + `MUSIC_EGRESS_IPS`), matching Tidal tracks by ISRC or artist + title + duration and proxying the lossless FLAC stream in bounded 1 MiB ranges through `/api/music/stream`. If unset or if a track isn't found there, Tier 2 falls back to the configured Tidal stream API (`TIDAL_STREAM_BASES` / `tidalStreamBases` in `server/config/music-sources.json`: `GET /track/?id=<id>&quality=HIGH` base64 `application/vnd.tidal.bts` manifest). Legacy YouTube Music and SoundCloud tracks in saved playlists resolve by artist, title and duration; if no match exists for a `ytm` track, Tier 3 checks the local disk cache and R2 store (`ytm/<videoId>`) without contacting Invidious. Invidious (`YTM_INVIDIOUS_INSTANCE`) is disabled by default unless `YTM_INVIDIOUS_ENABLED=1` is set. Sources are configured in `server/config/music-sources.json` and overridable via `MONOCHROME_TRACKS_URL`, `TIDAL_STREAM_BASES`, `MUSIC_API_BASES`, `SC_DLP_BASES`.

### Discovery

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/music/source` | `{ current, latencies, lastPing }`. `current` is the server default (first source that answers a ping); a client picks its own with `source` on search. |
| POST | `/api/music/ping` | Triggers a fresh latency ping across sources. |

### Search & browse

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/music/search` | Query: `q`, `limit=30`, `source?`. Returns `{ items, albums, artists, source }`: when `MONOCHROME_TRACKS_URL` is configured, `items` come from the streamer's playable tracks (native snowflake ids, enriched with Tidal `album`, `albumId`, `artistId`, and cover artwork from a parallel Tidal search) and `albums` are filtered to releases available on the streamer (or backing a matched playable track), with fallback to Tidal only on upstream error; `artists` (up to 12) come from Tidal. Cached 120 s. |
| GET | `/api/music/browse` | `{ rows: { hits, pop, hiphop, indie, rock, rnb, latin, electronic, kpop, chill }, albums }`: each row up to 30 Tidal tracks from an editorial playlist, `albums` up to 20 new releases. A row Tidal fails on is `[]`. Cached 30 min server-side, 10 min in the browser. |
| GET | `/api/music/lookup/album` | Query: `artist`, `title` (max 200 chars each). `{ id }` of the matching Tidal album, for tracks from sources without Tidal ids. 404 when nothing matches. Cached 1 h. |
| GET | `/api/music/lookup/artist` | Query: `name` (max 200). `{ id }` of the Tidal artist with that name, or 404. Cached 1 h. |
| GET | `/api/music/album/:id` | Tidal album id. `{ album, tracks }`, every track (music videos left out). api.tidal.com first, the hifi mirrors as fallback. When `MONOCHROME_TRACKS_URL` is configured, tracks are matched against the streamer release (ISRC then title) so playable tracks carry native snowflake ids and unavailable tracks are omitted. 400 for a non-numeric id. Cached 5 min. |
| GET | `/api/music/artist/:id` | `{ artist, albums, eps, tracks, bio, appearsOn }`: albums and EPs/singles newest first, top tracks, optional TiVo bio, and up to 12 featured/compilation releases. Same sources as the album page. When `MONOCHROME_TRACKS_URL` is configured, `albums`, `eps`, `appearsOn`, and `tracks` are filtered to releases and playable tracks present on the streamer while keeping Tidal metadata, bio, and numeric ids. Cached 5 min. |
| GET | `/api/music/artist/:id/similar` | `{ artists }`: Tidal's similar artists, falling back to distinct artists from the artist's Tidal radio when `/similar` is 404. Cached 10 min. |
| GET | `/api/music/album/:id/similar` | `{ albums }`: Tidal's similar albums, or the artist's other releases when Tidal has none (filtered to streamer-available releases when `MONOCHROME_TRACKS_URL` is configured). Cached 10 min. |
| POST | `/api/music/radio` | Autoplay and mixes. Body: `seeds` (≤5 `{ id, source?, title, artist, artistId?, duration? }`, title/artist ≤200 chars), `artistId?`, `exclude?` (≤500 track keys `title\|artist`), `avoidArtists?` (≤100 artist keys), `favorArtists?` (≤30 `{ key, weight }`, weight clamped to −5..5), `limit=10` (1–25), `discover?`. At least one seed or `artistId`. Returns `{ tracks }`: fuses Tidal track radio, anchor artist radio, Tidal similar-artist and collaborator top tracks (up to 4 peer artists), and (when `YTM_INVIDIOUS_ENABLED=1`) YouTube `RDAMVM` mixes, with seeds, excluded songs, avoided artists and live/remix/sped-up edits left out, and no artist twice within three songs. Anchored on the first seed's radio (Tidal, else YouTube Music, else the next seed's): the anchor seed weighs three times any other, and other seed radios count only when sharing at least three lead artists with the anchor. Mono-artist anchor radios (fewer than 6 lead artists in the top 30) expand 1 hop via up to 3 other artists' radios (both Tidal and YouTube). Ranks by RRF plus popularity-tier matching, BPM half/double-time proximity, personal `favorArtists` weighting (positive boosts and negative skip penalties), and mild per-draw shake (`±10%`). `discover` keeps every seed, pushes favoured artists down and leaves seed/favoured artists out unless short. `focusArtist` gives an artist mix's artist up to a third of the batch, every other song. 60/min, `no-store`, 502 when nothing came back and Tidal failed or a radio ran past its budget. |
| GET | `/api/music/soundcloud/track/:id` | Single SC track. |
| GET | `/api/music/soundcloud/playlist/:id` | Playlist with tracks. |
| GET | `/api/music/soundcloud/user/:username/tracks` | Query: `limit=50`. |

### Playback

Playing needs an account; everything under Search & browse, and the artwork, does not. `/api/music/track`, `/stream`, `/manifest` and `/ytm/audio/:id` answer `401 { error: "Sign in to play music." }` unless the request carries a session in the `Authorization` header or a play ticket in the `k` query parameter. The ticket is for `<audio>` elements, which can send neither a header nor a cookie: it is good for these four routes and nothing else, and a session token is never accepted in its place in a URL.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/music/ticket` | Signed in. `{ ticket, expiresIn }`: a play ticket and the seconds it has left (6 h). Signed with a key of its own derived from `JWT_SECRET`, so every process checks it with no lookup; it stays good until it expires, also after a sign-out or a ban. `no-store`. |
| GET | `/api/music/track` | Sign-in or ticket. Query: `id`, `quality?`, `isrc?`, `source?`, `title?`, `artist?`. Returns `{ url, mimeType, source, isDash?, rawDash? }`. |
| GET | `/api/music/stream` | Sign-in or ticket. Same query. Streams the audio with `Range` support. Tracks the box already holds (YouTube Music) are read from disk; anything remote is proxied one 2 MiB range at a time so a paused player holds one chunk, not one track. `cache-control: no-store`. |
| GET | `/api/music/manifest` | Sign-in or ticket. Same query. Legacy endpoint kept for persisted queues that still carry `isDash` tracks; nothing streams DASH any more, so it resolves through the ordinary race and returns a plain `{ url, mimeType, source }`. |
| GET | `/api/music/art` | Query: `u` (absolute https artwork URL). Fetches once server-side and serves from disk with `cross-origin-resource-policy: cross-origin`. Hosts are allowlisted — this is the only thing standing between it and being an open proxy. |
| GET | `/api/music/ytm/audio/:id` | Sign-in or ticket (the server's own requests to it carry a ticket of its own). Serves a previously cached YouTube Music audio file from local disk or R2 (`ytm/<id>`), with `Range` support, `cache-control: private, max-age=86400`. Returns `404` when not cached (never downloads from Invidious). |

Errors on this family are `401` as above, `400` for missing `id`, `502` with `{ error, detail? }` when all upstreams fail.

---

## Search suggestions

### `GET /api/suggest?q=…`

DuckDuckGo autocomplete. Empty/missing `q` returns `[]`.

---

## Giphy

### `GET /api/giphy`

**Query:** `q` (empty → trending), `offset` (0–4000).

Returns up to 24 rated-PG-13 gifs shaped as `[{ id, title, url, preview, width, height }]`. Requires auth and a configured `GIPHY_KEY`; `503` otherwise.

`isGiphyUrl(url)` is exported and used by chat sends to restrict `gifUrl` bodies to `*.giphy.com`.

---

## Link check

Asks an upstream checker (`lc.nocturne.lol`) which school web filters block a URL (`server/routes/linkcheck.ts`). A result can be posted to chat as a card: the `linkCheck` field of a message. Both routes require auth.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/linkcheck/filters` | `{ filters: [{ key, name, emoji }] }`: the filters the upstream knows, cached for an hour. `502` when it cannot be reached. 20/min. |
| GET | `/api/linkcheck` | Query: `url` (http or https, with a dotted host), `filter?` (a key or name from the list above; all filters when left out). `{ url, results: [{ filter, name, emoji, category, blocked, error }] }`; `blocked` is `null` when that filter itself failed. `400` for an invalid URL or an unknown filter (the reply then lists the valid keys as `filters`), `429` when the upstream is rate limiting, `502` for any other upstream failure. 10/min. |

---

## Direct messages

`server/routes/dms.ts`. All routes need a signed-in user. Errors are `{ error }`. Anything that touches a conversation answers `404` to a non-member (and for a deleted conversation), so ids cannot be probed. With `DMS_ENABLED=0` every route except `/status` answers `403 "Direct messages are turned off right now."`.

Every open and every send re-reads the sender's trust tier (`server/lib/dmGate.ts`): **locked** accounts can do nothing, **limited** ones can only reply where the other person has already written (or a friend), with no links, images or groups, and **trusted** ones can open requests (20 a day), make groups of friends, and send images and links to this site. The channel link rule holds in DMs for everyone below `MANAGE_CHANNELS` (`screenDm()` in `server/lib/dmSafety.ts`): a link that is not a Cherri or Fern build, a disguised one (`site dot com`, `https;//`, `site(.)gg`, a raw IP: `detectBioLink()`), or one cut across two sends is `400 "Only links to this site can be sent in DMs."`. In-app pages (`cherri://games`) pass, and an email address is left to the contact-details rule. An uploaded image goes through the same link scan as a channel upload (`400`, or `503` when the scan could not run). A 1:1 between non-friends starts as a request: the other side sees it under `/requests` once the first message is sent, and until it is accepted the sender may send text only, at most 3 messages (`403 "Wait for them to accept your request."`). Replying to a request accepts it. Declining closes the conversation and records a decline (so does leaving or closing an unaccepted incoming request): the sender cannot open to that person again for `DM_DECLINE_COOLDOWN_DAYS` (default 3). A block in either direction refuses open and send in a 1:1 and hides it from both lists. Send rate: `DM_SEND_PER_MINUTE_TRUSTED` / `DM_SEND_PER_MINUTE_LIMITED`, `429 { error, retryAfterMs }` with `Retry-After`.

Text is screened (`server/lib/dmSafety.ts`) on every send and edit, before anything is stored. A block answers `400 { error: <reason> }` and stores nothing (it also blocks when the remote check is down: an unreadable, empty or refused answer counts as down). Every DM, from both trust tiers, is read by the model with the last ~12 messages of the thread (both sides, plus whether the two are friends and how old the conversation is), after a local pass over the text as typed, de-obfuscated, and joined with the sender's recent messages so split words are caught. It looks for sexual content, requests for body pictures, sextortion, grooming patterns, self-harm encouragement and slurs; the call goes to the Cloudflare gateway only (`DM_CHECK_MODEL`, `DM_CHECK_TIMEOUT_MS`). A phone number, email or app handle is refused from limited accounts and flagged from trusted ones, unless the two are friends. A flag stores and sends the message, then adds an `auto` row to `dm_flags` for review under [DM review](#dm-review-cherrimod). Images (trusted only) use a stricter moderation threshold (0.3), always refuse when the check is down whatever `IMAGE_MODERATION_FAIL_OPEN` says, and an image scoring above 0.15 is sent but flagged with its `imageUrl`.

`Conversation` is `{ id, kind: "dm"\|"group", name, ownerId, members: [{ id, username, displayName, avatarUrl, badges }], lastMessageAt, lastMessage: { text, fromUserId, createdAt }\|null, unread, request: "incoming"\|"outgoing"\|null }`. `Message` is the channel message row plus `reactions`, as `/api/chat` sends it.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/dms/status` | `{ enabled, disabled, access: "off"\|"staff"\|"everyone", tier: "trusted"\|"limited"\|"locked", trusted, progress, hint }`. `access` is the owner's switch (below); `enabled` is whether you may use DMs under it (`DMS_ENABLED=false` still forces everything off). In `off` every other `/api/dms` endpoint answers `403 "Direct messages are turned off right now."`; in `staff` they answer `403 "Direct messages are only open to staff right now."` to non-staff, and opening, adding or sending also needs every other member to be staff. Staff review endpoints are unaffected. `disabled` is staff's switch on this one account (`POST /api/mod/dms`): `enabled` is then false, every other `/api/dms` endpoint answers them `403 "Staff turned off direct messages for you."`, and anyone opening a DM with them, adding them to a group or sending into a 1:1 with them gets `403 "You can't message this user."` |
| GET | `/api/dms` | `{ conversations }`: accepted ones and your outgoing requests, newest activity first (max 200). Each row carries `safetyNotice` (below) |
| GET | `/api/dms/requests` | `{ conversations }`: incoming requests only |
| POST | `/api/dms/open` | `{ userId }` → `{ conversation }` (the existing 1:1 if there is one). `403` when the gate refuses (same wording for a block, a decline and a missing user). 20/min |
| POST | `/api/dms/group` | `{ userIds, name? }` (name ≤64, at most `DM_GROUP_MAX_MEMBERS` including you, 16 unless set, friends only) → `{ conversation }`. 5/min |
| PATCH | `/api/dms/:id` | `{ name }`, group owner → `{ conversation }` |
| POST | `/api/dms/:id/members` | `{ userId }`, group owner, friends only → `{ ok }` |
| POST | `/api/dms/:id/members/remove` | `{ userId }`, group owner → `{ ok }` |
| POST | `/api/dms/:id/close` | `{ ok }`. Hides the conversation for you only (`conversation_members.hidden_at`); `GET /api/dms` omits it until a newer message arrives. On an unaccepted incoming request it is a decline |
| POST | `/api/dms/:id/leave` | `{ ok }`. On a 1:1 it behaves like `close` (the other side keeps their history); a group passes ownership on and closes when fewer than two remain |
| POST | `/api/dms/:id/accept`, `/decline` | Incoming requests only → `{ ok }` |
| GET | `/api/dms/:id/messages` | `?before=<messageId>&limit=50` (max 100) → `{ messages, hasMore, safetyNotice }`, oldest first. In a group, only messages from after you joined |
| POST | `/api/dms/:id/messages` | `{ text, replyToId? }` (≤`DM_MESSAGE_MAX`) → `{ message }`. 60/min |
| PATCH | `/api/dms/:id/messages/:messageId` | `{ text }`, own messages, re-screened, counts toward the send rate, 60/min → `{ message }` |
| DELETE | `/api/dms/:id/messages/:messageId` | Own messages → `{ ok }`; an uploaded image file is deleted too. The row is copied to `dm_deleted_messages` first (text, sender, times, who deleted it); no route reads that table and nothing goes to the staff log |
| POST | `/api/dms/:id/upload` | Multipart `file` (JPEG/PNG/GIF/WebP, 5 MB) plus optional `text` and `replyToId` fields → `{ message }`. Trusted only. 10/min |
| POST | `/api/dms/:id/read` | `{ ok }` |
| POST | `/api/dms/:id/typing` | `{ ok }`. At most one frame per 3 s per user per conversation. `/read` and `/typing` pass the same gate as a send and send no frames to members in a block relationship with you |
| POST | `/api/dms/:id/report` | `{ messageId, reason }` (reason ≤500, not your own message) → `{ ok }`; adds a `report` row to `dm_flags` |

Live frames go to every member over the notify socket (`subscribeNotify`):

| `type` | Fields |
| --- | --- |
| `dm_message` | `conversationId`, `message` |
| `dm_message_edit` | `conversationId`, `message` |
| `dm_message_delete` | `conversationId`, `messageId` |
| `dm_conversation` | `conversation` (that recipient's view; new, renamed, request arrived or accepted, members changed) |
| `dm_removed` | `conversationId` (left, removed, declined, closed) |
| `dm_typing` | `conversationId`, `userId`, `username` |
| `dm_read` | `conversationId`, `userId`, `at` |
| `dm_safety_notice` | `conversationId`, `kind` (`grooming`, `off_platform`, `age_gap`, `personal_info`, `sextortion`). Sent to the other side, never the sender, when a flag with that label is raised in a conversation with a non-friend; at most once per conversation, recipient and kind per 24 hours |

`safetyNotice` on a conversation row and on `GET /api/dms/:id/messages` is `null` or `{ kind, at }`: the caller's latest notice from the last 7 days (table `dm_safety_notices`, pruned by the 6-hour job), so it survives a reload.

Slower checks run after a send is stored and never delay it. Account patterns (`server/lib/dmPatterns.ts`): over the sender's DMs from the last 7 days, asking age/grade/school in 3 or more conversations with non-friends, sharing or asking for contact details in 3 or more, or starting 8 or more new requests, adds one `dm_flags` row with `source: "pattern"` (not repeated for the same sender within 24 hours while one is open). Thread review: in a conversation with a non-friend, or any group, after every 20th message or the first message after 24 hours of silence, the last 60 messages go to the classifier once; a flag or block verdict adds a `source: "thread"` row (nothing is deleted). An unavailable classifier is retried once after a minute, then dropped.

On boot and every 6 hours the server deletes `dm_flags` past `DM_FLAG_RETENTION_DAYS` and `dm_declines` older than the cooldown.

## AI chat

Answered by Cloudflare's OpenAI-compatible chat completions endpoint first (`CLOUDFLARE_AI_URL` / `CLOUDFLARE_AI_API_KEY`), then api.navy when `NAVY_API_KEY` is set (`NAVY_MODEL`), then Freeway when `FREEWAY_API_KEY` is set. Everyone gets `dynamic/primary` (`AI_CHAT_MODEL`, shown as GPT-6 Luna); staff may also pick `custom-navy/gpt-6.1-sol`, `custom-navy/claude-sonnet-5.5` and `custom-navy/gemini-4-argon` (`AI_STAFF_MODELS`, custom providers on the same gateway; the assistant's picker lists them from `src/lib/aiModels.ts`). Chat titles come from `dynamic/title` (`AI_TITLE_MODEL`), which no client may request. The api.navy and Freeway fallbacks always answer with their own model, whatever was picked. Every signed-in account gets `AI_FREE_DAILY_REQUEST_LIMIT` requests per UTC day (see `server/config/constants.ts`), except staff (any moderator permission), who have no daily limit. Usage is tracked in `ai_usage_daily` per user id (`user:<id>`). Only request, input character and image counts are stored, never message content. Staff requests are counted like anyone's, under `tier = 'staff'`.

### The gate

Every route that spends a model call (`/api/ai/chat`, `/api/ai/title`, `/api/ai/music/playlist`, `/api/ai/music/dj`) starts with `aiGate()` in `server/routes/ai.ts`. The page and its saved conversations (kept in the browser) stay open to visitors; asking anything takes an account. In order:

| Check | Refusal | Staff |
| --- | --- | --- |
| Signed in | `401 { error: "Sign in to use the assistant." }` | checked |
| Not chat-banned, and not on a banned device unless the account is device-ban exempt | `403 { error: "Your account can't use the assistant right now." }` | checked |
| Account at least `AI_MIN_ACCOUNT_AGE_MS` old (3 minutes) | `403 { error: "Your account is brand new…" }` | exempt |
| At most `AI_BURST_PER_MINUTE` (8) requests a minute per account, over the four routes together | `429 { error: "You're asking too fast…" }` | exempt |
| Not on a VPN, proxy or hosting address | `403 { error: "The assistant doesn't work over a VPN, proxy or hosting network…" }` | exempt |
| The day's limit, for the account, its browser and its network (not for `/api/ai/title`, which is not counted) | `429 { error: "Daily AI limit reached…", usage }` with `usage.remaining` 0 | exempt, and counted on their own row only |

- **Browser and network ceilings.** A counted request also adds to the browser's row (`did:<device id>`) and the network's (`ip:<hash>` of the address, or of its /64 for IPv6), and is refused once either holds `AI_DEVICE_CEILING_FACTOR` (3) or `AI_NETWORK_CEILING_FACTOR` (20) times one account's limit, so accounts made on one machine or one network share a ceiling. A school or other shared network (`networkClass()`) is counted but never refused by its address: it is hundreds of real people. Those rows carry no `user_id`. The device id is the signed `did` in the body of any of the four routes, else the `cherri_dev` cookie, else the one the session signed in on (see [Device ids](#device-ids-and-the-d-payload)); a request with none is held by the network's ceiling alone. The music DJ counts in rows of its own (`dj:user:`, `dj:did:`, `dj:ip:`) against `MUSIC_DJ_DAILY_LIMIT` and the same factors.
- **VPNs.** The verdict is signup's ([Signup IP checks](#signup-ip-checks): proxycheck.io, off unless `IP_INTELLIGENCE_ENABLED` and `PROXYCHECK_KEY` are set), so allowlisted addresses and school networks pass, and so does any address the provider could not answer for. Whatever is cached for the address is used (`IP_INTELLIGENCE_CACHE_TTL_HOURS`), an address never seen costs one metered background lookup, and a cached listing past its freshness is asked about again before it refuses anyone.
- **Per-minute limit.** Kept in the memory of the process that serves the request. `/api/ai/*` is served by the chat process only (`ROLE=api` does not register it), so it is one budget per account; a restart clears it.

### `GET /api/ai/usage`

Signed-in only (`401 { error: "Sign in to use the assistant." }` otherwise). `{ tier, day, requests, limit, remaining, inputChars, images, resetAt }` for the caller's account. `tier` is `free` or `staff`; for `staff`, `limit` and `remaining` are still sent but not enforced.

### `POST /api/ai/chat`

**Body:**

```json
{
  "model": "dynamic/primary",
  "messages": [
    { "role": "user", "content": "Hello!" },
    { "role": "assistant", "content": "Hi, how can I help?" },
    {
      "role": "user",
      "content": [
        { "type": "text", "text": "What's in this image?" },
        { "type": "image_url", "image_url": { "url": "https://example.com/cat.png" } }
      ]
    }
  ]
}
```

- `model` optional; defaults to `AI_CHAT_MODEL`. Anything else must be one of `AI_STAFF_MODELS`, and only staff may send those. Client `system` messages are stripped; the server injects its own system prompt.
- Only the most recent `AI_MAX_CONTEXT_MESSAGES` messages are kept. Each message capped at `AI_MAX_MESSAGE_LENGTH` chars.
- `did` optional: the signed device id from [Device ids](#device-ids-and-the-d-payload), for the browser's ceiling (see [The gate](#the-gate)). Without it the `cherri_dev` cookie is read, then the session's own device id.

**Response:** `{ model, content, reasoning, usage }`. `reasoning` is the model's thinking when the provider sends it (`reasoning_content` or `reasoning` on the message, or a leading `<think>` block, which is then cut from `content`), else `""`.

**Errors:**

| Status | Body |
| --- | --- |
| `400` | `{ error: "Invalid AI request body." }` |
| `400` | `{ error: "Messages must be less than or equal to N characters." }` |
| `400` | `{ error: "Unsupported model.", allowedModels }` (any id that is neither the default nor a staff model; `allowedModels` lists only the default) |
| `401`, `403`, `429` | The refusals of [the gate](#the-gate), which runs first. |
| `403` | `{ error: "That model is for staff." }` (a staff model from a member) |
| `502` | `{ error, usage }` |

### `POST /api/ai/title`

Names a chat from its opening exchange using `AI_TITLE_MODEL`. Signed-in only. Not counted against the daily quota, but it passes [the gate](#the-gate) (sign-in, bans, new accounts, the per-minute limit, VPNs); rate-limited to 20/min per IP as well.

**Body:** `{ message: string, reply?: string }` — the first user message and the assistant's answer. Each is truncated to `AI_TITLE_INPUT_MAX_LENGTH` (1500) chars before it is sent upstream.

**Response:** `{ title }` — a single line of at most `AI_TITLE_MAX_LENGTH` (60) chars, quotes and trailing punctuation stripped.

**Errors:**

| Status | Body |
| --- | --- |
| `401`, `403`, `429` | The refusals of [the gate](#the-gate), which runs first. |
| `400` | `{ error: "Invalid AI request body." }` |
| `502` | `{ error: "Could not generate a title." }` |

### `POST /api/ai/music/playlist`

Signed-in only. Makes a private playlist owned by the caller from a description (written like [`POST /api/playlists`](#playlists)), in two model calls (`AI_CHAT_MODEL`):

1. **What it names.** The model lists the artists (up to 4) and songs (up to 6) the request names and its vibe, as JSON, temperature 0, within 10 s. Each artist counts only when Tidal's artist search has one of exactly that name (`artistKey`: case, accents and punctuation aside) or YouTube Music has songs credited to it first; a near miss ("Jiinzo's Graveyard" for Jiinzo) is someone else. Named songs are looked up like added songs (below). When this call fails, Tidal's artist search for the whole request stands in, keeping only artists whose names the request spells out as whole words.
2. **Named something:** the model picks 25 to 30 songs, in play order, from a numbered list of up to 60 real songs: the named songs and the named artists' own (Tidal's top tracks, then their YouTube Music songs, together at most 30), then the songs of each artist's mix as [`POST /api/music/radio`](#music) ranks them (seeded with their top 3, `focusArtist` set, the listener's taste left out). It may add up to 8 songs from memory. When it named artists, at least a third of the playlist is their songs (any credit): the pool's next songs by them replace the last songs by others, spread through the list. The caller's top artists are not passed.
   **Named nothing:** the model names 35 songs from memory, with the caller's top 10 artists by listening taste as soft context for vague requests, and the first 25 found are kept.

A song the model names is looked up on Tidal (2.5 s), else as a YouTube Music upload of the same title credited to the same artist (4 s). Costs one request from the caller's daily AI quota (the one `/api/ai/chat` uses; never refused for staff), counted once the second call has answered, including when too few songs were found. Rate-limited to 6/min per IP. A request usually takes 15 to 45 s, and never more than ~58 s: the lookups have their own timeouts, the second call gets what is left (at most 40 s) less 8 s for the lookups after it.

**Body:** `{ prompt: string }` — 1 to `AI_PLAYLIST_PROMPT_MAX` (300) characters.

**Response:** `{ playlistId, name, description, tracks }`. `tracks` are the saved `ClientTrack`s in the model's order; `description` is not stored.

**Errors:**

| Status | Body |
| --- | --- |
| `401`, `403`, `429` | The refusals of [the gate](#the-gate), which runs first. |
| `400` | `{ error: "Describe the playlist in 1 to 300 characters." }` |
| `502` | `{ error: "Couldn't find enough of those songs. Try describing it differently." }` (fewer than 8 matched; still counted) |
| `502` | `{ error }` (the second model call failed, timed out or sent nothing usable; not counted) |

### `POST /api/ai/music/dj`

Signed-in only. One line from a radio-host persona, shown as a caption at the start of each set: 1 to 2 sentences, no emoji or markdown, no invented facts about the songs. It is counted apart from chat, under `dj:user:<id>` in `ai_usage_daily`, against `MUSIC_DJ_DAILY_LIMIT` (default 80 a UTC day; staff have none), and only when a line was produced. Rate-limited to 20/min per IP. The client shows a template line whenever this does not answer 200.

**Body:**

```json
{
  "segment": { "kind": "spotlight", "artist": "Lorde" },
  "tracks": [{ "title": "Royals", "artist": "Lorde" }],
  "prev": { "title": "Ribs", "artist": "Lorde" },
  "localHour": 21,
  "first": true
}
```

- `segment.kind` is `rotation` (songs on repeat), `discover` (something new), `throwback` (old likes) or `spotlight` (a set around `segment.artist`).
- `tracks` is 1 to 5 songs coming up; `prev` is optional. Every title, artist and name is at most `AI_DJ_FIELD_MAX` (200) characters.
- `localHour` is the listener's hour, 0 to 23; the line fits the time of day.
- `first: true` makes the host greet the listener by username; send it once per session.

**Response:** `{ text }` — at most `AI_DJ_LINE_MAX` (260) characters, cut at a sentence end.

**Errors:**

| Status | Body |
| --- | --- |
| `401`, `403`, `429` | The refusals of [the gate](#the-gate), which runs first. The daily one reads `"Daily DJ limit reached…"`, and its `usage.limit` is the DJ limit. |
| `400` | `{ error: "Invalid DJ request." }` |
| `502` | `{ error: "The DJ is off air." }` |

---

## Emulator

### User ROM library

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/emulator/roms` | Caller's uploaded ROMs. |
| POST | `/api/emulator/roms/upload` | Multipart file (≤64 MB). Extension must map to a known EmulatorJS core (see `SYSTEM_BY_EXT`). Optional `name` field. |
| GET | `/api/emulator/roms/:id` | ROM metadata. |
| DELETE | `/api/emulator/roms/:id` | Deletes DB row + on-disk file. |
| GET | `/api/emulator/roms/:id/file` | Query: `token` (access token). Streams the ROM bytes for EmulatorJS. |

### Arcade catalog

Merged from Homebrew Hub, retrobrews, and a hand-curated N64 list. Cached in memory for 1 hour.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/emulator/arcade/games` | Query: `q?`, `page=1`, `system="all"`. Returns `{ games, page, pageTotal, total, counts }`. |
| GET | `/api/emulator/arcade/rom/:slug` | Query: `token`. Streams the upstream ROM; slug must resolve within our index (no open proxy). |

---

## Game library (gmshelf)

The default source on the Games page. The catalog and the game files live in a bucket (`GMSHELF_ORIGIN`, laid out as `/ckv /ugs /truffled /seraph /gmshelf`); the backend fetches them itself so browsers never contact that host, which is blocked on many school networks.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/gmshelf/catalog` | `{ games: [{ id, title, cover, path }] }`. `cover` and `path` are relative to `/api/gmshelf/files/`. Cached in memory for 10 minutes; a stale copy is served if the origin is down, else `503`. |
| GET | `/api/gmshelf/files/*` | Streams one file from the bucket in bounded range chunks. First path segment must be one of the five repo folders, no `..`, query ignored (else `404`). A missing file is a real `404`. `503` while the origin is parked after repeated failures or when too many requests are queued. `Cache-Control: public, max-age=86400`. Exempt from the per-IP rate limit, because one game load is hundreds of requests. |

---

## Games library

The default source of the Games page: a clone of [x8rr/games](https://github.com/x8rr/games) at `vendor/games` (`FRUIT_DIR`), kept current by `scripts/fruit-sync.sh`, which `bun run update` runs. Its list ships with the app as `public/assets/json/fruit.json` (`bun scripts/build-fruit.ts`, or `sh scripts/fruit-sync.sh --list`), with covers in `public/assets/img/fruit/`. The old catalogs (GMShelf and the cherrigames ones) only show with **Display legacy games** on in Settings.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/fruit/*` | One file of the library. No `..`, no dot-folders, nothing outside it (`404`). Single byte ranges (`206`). HTML is `no-cache`, everything else `public, max-age=86400`. Exempt from the per-IP rate limit, because one game load is hundreds of requests. Not served by `ROLE=chat`. |

---

## Cloud saves

One row per (user, origin) — the browser frame syncs its own `localStorage` + IndexedDB into your account: download after sign-in, upload on an interval and when the tab goes away, but only when the data changed. Accounts still on the legacy one-blob-per-user table are split into per-origin rows the first time their saves are touched.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/saves` | Query: `origin?`, `meta?`. Returns `{ ls, idb, updatedAt }` for that origin, or the whole map keyed by origin, oldest copy first (a view-as window lays them over each other in that order). With `origin` and `meta=1` it returns only `{ updatedAt, hash }` for the stored copy (both `null` when there is none; `hash` is `null` for a copy uploaded without one), so a client can tell whether it already has it without downloading the blob. `meta=1` without `origin` is `400`. |
| PUT | `/api/saves` | Body: `{ origin, ls?, idb?, hash? }`. Overwrites that origin's row and returns `{ success, updatedAt }`. When `hash` equals the stored one the reply is `{ success, unchanged: true, updatedAt }` (the stored copy's date) and nothing is written. Each blob ≤4 MB (`413` otherwise). 10/min. |
| GET | `/api/cloud-saves/:userId` | The removed v2 route. Always `410 { error }`, so browsers still running a cached v2 bundle stop polling it. |

---

## Billing

Cherri Plus subscriptions through Stripe (`server/routes/billing.ts`, `server/lib/stripe.ts`). Needs `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and, for the webhook, `STRIPE_WEBHOOK_SECRET`.

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/billing/checkout` | Auth required (`401 "Log in to subscribe."`), 10/min. Body: `{ returnTo? }`. Returns `{ url }`, a Stripe Checkout page. `409` with a live subscription, `503` when billing is not configured, `502` when Stripe returns no URL. |
| GET | `/api/billing/verify` | Auth required. Query: `session_id`. Called by the success page so Plus lands without waiting for the webhook. `{ active: true, status, currentPeriodEnd }`. `404` unknown session, `403` someone else's, `409 { error, status }` while payment is not complete. |
| GET | `/api/billing/status` | Auth required. `{ active, status, currentPeriodEnd, hasBillingAccount }`. |
| POST | `/api/billing/portal` | Auth required, 10/min. Body: `{ returnTo? }`. Returns `{ url }`, the Stripe customer portal. `404 "No billing account"`, `503` when billing is not configured. |
| POST | `/api/billing/webhook` | Called by Stripe and verified against the raw body with `STRIPE_WEBHOOK_SECRET` (`400` on a bad signature, `503` when the secret is unset). Syncs the subscription on `checkout.session.completed` and `customer.subscription.created` / `updated` / `deleted`. `{ received: true }`. Not rate limited. |

---

## Inbound mail relay

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/malq-inbound` | Registered only when `MALQ_INBOUND_SECRET` is set. Called by the Cloudflare Email Worker with the secret in the `x-malq-secret` header (`401` otherwise). Body: `{ from, to, subject?, body }`, relayed to malq on loopback (`127.0.0.1:4400`), which is never exposed itself. `{ ok: true }`; `400` missing fields, `502` when malq does not answer. |

---

## Chrome Extensions marketplace

Scrapes chromewebstore.google.com; fragile by nature.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/extensions/catalog` | Featured picks from `extension-catalog.ts`, enriched with live metadata (24 h cache). |
| GET | `/api/extensions/search` | Query: `q` (≥2 chars). Live store search (10 min cache). `502` on store failure. |
| GET | `/api/extensions/crx/:id` | Downloads the CRX for a Web Store id (validated). Only ever returns Chrome extensions. Cached `public, max-age=86400`. |

---

## Push notifications

Browser push for pings while no tab is open (`server/lib/webPush.ts`, RFC 8291/8188/8292 on `node:crypto`, no library). Needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` in `.env`; without them every route below reports push as off and nothing else changes. The client subscribes through the proxy service worker (`public/sw.js` handles `push` and `notificationclick`), so push is unavailable on the CDN builds, which have no worker. A mention reaches a user over the notify socket when they are online and by push when they are not; the page itself raises a browser notification for socket pings unless the room is on screen and focused.

| Method | Path | Body |
| --- | --- | --- |
| GET | `/api/push/config` | `{ publicKey }`, `null` when push is off. |
| POST | `/api/push/subscribe` | The `PushSubscription` JSON: `{ endpoint, keys: { p256dh, auth } }`. Upserts by endpoint. |
| DELETE | `/api/push/subscribe` | `{ endpoint }`. |

---

## WebSocket streams

All use `?token=<access token>` query auth. Servers push channel events (messages, deletes, reactions, typing pings, etc).

| Path | Purpose |
| --- | --- |
| `/api/chat/channels/:name/stream` | Live channel feed; client may send `"typing"` string (one every 2.5 s while typing). A casino card change arrives as `{ type: "casino", messageId, casinoJson }`: replace that message's `casinoJson`, and leave `editedAt` alone. Typers come back batched as `{ type: "typing", users: [{ userId, username }], userId, username }` (the top-level pair repeats one of `users`, a different one each frame, for builds published before the batching, which read only that): at most one frame per room per second, sent at once when the room was quiet, listing everyone who pinged in the last 3 s (the receiver included, so the client skips itself) minus anyone whose message has since landed. A client keeps a name for 3 s after the last frame that carried it. |
| `/api/notify/stream` | Per-user notification firehose (mentions, moderation, friend requests, wallet and gift events, playlist shares). Drives presence broadcasts. A client sends `{"idle":true}` / `{"idle":false}` after 10 minutes without input and on its return (and on every open); a user is idle only when every socket that has reported says idle. A mention is `{ type: "mention", room, from, preview, everyone?, staff? }`; staff also receive `{ type: "filtered_message", room, from: { id, username }, content, word, at }` for messages the word filter refused. A page that stops showing the member list sends `{"unsub":"presence"}`: the socket stays open for everything else and stops receiving presence deltas and the two frames below; deltas sent meanwhile are not replayed, so after subscribing again the client refetches `/api/presence`. Two frames go only to sockets that opted in with `{"sub":"presence"}` (the chat page): `user_meta` (a user's avatar, name, badges or equipped items changed) and `channel_activity` (`{ type, room }`, the unread dot; sent at most once per room per 1.5 s, so it can trail the message by that long). |
| `/api/party/:id/stream` | Party sync events (`roster`, `position`, `sync`, `ended`). |
| `/api/play/:id/stream` | A match, server to client only. `?token=` is a session token or a guest's device id; `?c=` is the code for someone watching a code room. Every open sends `{ type: "play_view", match }`, then again on every change, shaped for that seat. `{ type: "play_say", seat, phrase }` is a quick chat line. `{ type: "play_end", reason }` means stop retrying: `kicked`, `gone`, `closed`, `unauthorized`, or `busy` (past 4 sockets for a person or 300 for an address, so keep polling). |
| `/api/cloud/signal/:uuid` | WebRTC signaling for Stratus. |

---

## Not found

Unmatched routes respond `404`:

```json
{ "error": "<url> was not found on this server. Check the spelling and try again." }
```
