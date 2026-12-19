# Building Cherri

Cherri builds two different frontend artifacts from the same source:

| Target | Command | Output | Served from | Router |
|--------|---------|--------|-------------|--------|
| **Normal** | `bun run build` | `dist/` | the app's own origin (behind Caddy) | BrowserRouter |
| **SVG / CDN / S3** | `bun run build:svg` | `svg/` (`index.svg` + `index.html` + assets) | a CDN at a deep path (jsDelivr), or an S3 bucket | HashRouter |

The backend (`server/`) is the same for both and is configured entirely through
environment variables — it is never "built", it runs under Bun.

---

## Prerequisites

- **[Bun](https://bun.sh) 1.3+** — runs the app, the dev servers, and both build scripts.
- **Node.js 18+** — only for the anti-evasion post-build pass (`build/postbuild.mjs`
  runs under `node`, and `javascript-obfuscator` is a Node module). Installed
  automatically as a dev dependency; you just need a `node` on PATH.
- **git** — the build id is read from the checkout, and `deploy-svg.sh` uses git.

Optional, server-side only (not needed to build): `yt-dlp` for YouTube/SoundCloud,
a LiveKit instance for voice, etc. See `.env.example`.

```bash
bun install
```

`server/` has its own `package.json` and lockfile. The root `postinstall` runs
its install too, so this one command (and `bun run update`) covers both, and a
package added to the server cannot be missed on the next deploy.

---

## Local development

No build step; Vite serves the frontend and proxies the API.

```bash
bun run dev:fullstack        # Vite frontend + Bun backend together
```

| Script | What it runs |
|--------|--------------|
| `bun run dev:frontend` | Vite dev server only (port **2000**) |
| `bun run dev:backend` | Bun/Fastify server with `--watch` (port **2001**) |
| `bun run dev:fullstack` | both, via `concurrently` |
| `bun run dev:fullstack:host` | same, but binds Vite to `0.0.0.0` (for tunnels/LAN) |

The Vite dev server proxies `/api` → `http://localhost:2001`, so there is **no
CORS** in development and no backend URL to configure. Tunnel hosts
(`*.ply.gg`, `*.playit.gg`, `*.trycloudflare.com`) are pre-allowed.

For a public dev instance the server needs `JWT_SECRET` and `COOKIE_SECRET`
(see [Server configuration](#server-configuration)); in `MODE=DEV` it falls back
to a well-known placeholder so `dev:fullstack` works out of the box locally.

---

## Normal build (`dist/`)

This is the standard deploy: the app is served from its own domain, so the
frontend and the API share an origin.

```bash
bun run build
```

What happens:

1. `vite build` → `dist/` (BrowserRouter, `base: "/"`).
2. `postbuild` runs automatically (Bun's `post` lifecycle hook): the
   **anti-evasion pass** (`build/postbuild.mjs`) rewrites the output —
   see [Anti-evasion post-build](#anti-evasion-post-build) — then
   `chmod -R o+rX dist`.

### The second engine (STomp)

The Engine setting can open tabs on STomp (`@sysce/stomp`, GPL-3.0), which
has a service worker of its own. `vite build` (the `stomp-files` plugin in
`vite.config.ts`) copies the package's `dist/` into `dist/e2/` and the epoxy
build it pins (`third_party/stomp-epoxy/`, AGPL-3.0) into `dist/e2x/`, about
17 MB, and writes `dist/e2/err.html`, the page it answers a failed document
with. `transportWorker.js` is served as `tw.js`: a file name with that word in
it fails `check:flags`. The folder names are fixed (`src/lib/stompPaths.ts`),
because a service worker's scope has to be the same on every visit, so serve
both as plain static files. The SVG, S3 and loader builds do not carry the
engine, and the setting is hidden there. Move `third_party/stomp-epoxy` to the
commit in its `source.json` whenever `@sysce/stomp` moves.

`vite build` does **not** type-check. To type-check separately:

```bash
bunx tsc --noEmit -p tsconfig.app.json
```

### Serving `dist/`

Caddy (or any static server) serves `dist/` as the web root and reverse-proxies
the dynamic paths to the Bun backend on `BACKEND_PORT`:

- `/api/*` → backend (REST + SSE)
- `/fruit/*` → backend (the games library, `server/routes/fruit.ts`)
- `/socket/*` → backend (Wisp/WebSocket for the proxy)
- `/livekit` → backend (voice, if enabled)

Caddy should also compress and cache. The backend serves no static files and
does not compress its JSON, so without these two directives a chat page open
ships the member list uncompressed and every browser revalidates every chunk
on every visit. Chunk names carry a content hash plus a per-deploy salt, so
`immutable` can never serve a stale file:

```caddyfile
encode zstd gzip
@hashed path_regexp hashed ^/assets/[^/]+$
header @hashed Cache-Control "public, max-age=31536000, immutable"
```

The matcher takes direct children of `/assets/` only. The catalogs under
`/assets/json/` keep the same name when their contents change, so a rule on
`/assets/*` would pin a stale catalog in every browser for a year.

Only add `immutable` where a missing file under `/assets/` is answered with a
404 that is not cached. If the static handler falls back to `index.html`
there, a chunk requested before a deploy has put it in place comes back as
HTML with a 200, and this rule would pin that HTML under the chunk's URL for
a year.

Put both inside the site block (before the `handle` directives), then
`caddy validate --config /etc/caddy/Caddyfile` and `systemctl reload caddy`.

Run the backend with pm2:

```bash
pm2 start ecosystem.config.cjs      # first run
pm2 reload v3 v3-media v3-api v3-api-2   # after each deploy
```

The one-shot deploy loop on the server is:

```bash
bun run update      # git pull && bun install && sh scripts/deploy-build.sh && pm2 restart v3 v3-media v3-api v3-api-2
```

`v3-media` is the same server with `ROLE=media` on port 7002. It serves only
`/api/music/*` and `/api/suggest`, so slow upstream fetches there cannot
starve chat's event loop. Caddy routes those two paths to it, ahead of the
general `/api/*` block:

```caddy
handle /api/music/* {
	reverse_proxy 127.0.0.1:7002
}
handle /api/suggest {
	reverse_proxy 127.0.0.1:7002
}
```

`v3-api` is the same server with `ROLE=api` on port 7003. It takes the busy
routes that keep nothing in the process, so they do not queue behind chat's
thread: `/api/ping`, `/api/geo`, `/api/device/hello`, `POST /api/users/equipped`
and every CORS preflight under `/api/*`. Chat serves them too, so Caddy falls
back to it while the worker is down or restarting. A route moves here only if
it needs neither chat's sockets nor its memory. Each one is a `handle` of its
own because Caddy sorts single-path blocks ahead of named matchers, so a
`@worker path ...` block would lose to `/api/*`:

```caddy
(api_worker) {
	reverse_proxy 127.0.0.1:7003 127.0.0.1:7001 {
		lb_policy first
		lb_try_duration 2s
		fail_duration 10s
		transport http {
			dial_timeout 1s
		}
	}
}

handle /api/ping {
	import api_worker
}
# the same for /api/geo, /api/device/hello, /api/users/equipped and /api/saves
handle /api/* {
	@preflight method OPTIONS
	handle @preflight {
		import api_worker
	}
	handle {
		reverse_proxy 127.0.0.1:7001
	}
}
```

The browser check (`/api/check/start`, `/api/check/finish`, `/api/check/list`,
`/api/check/page` and `/api/check/a/*`) is built to live here too: its tokens
are signed and its results go to its own database, `server/data/db/ahki.db`.
Give each a `handle` importing `api_worker` when its load shows up on chat;
until then chat serves them. The package itself is a clone under `vendor/ahki`
(`scripts/ahki-sync.sh`, run by `bun run update`, needs `AHKI_REPO` in `.env`),
and a process that cannot load it runs with the check off.

`v3-api-2` is a second worker on port 7004, there because the first neared its
own ceiling once it took cloud saves. It gets the presence heartbeat, which was
72% of chat's requests at the 2026-11-13 peak. A worker answers the heartbeat
itself and posts the ids it saw to chat every 2 s (`server/lib/presenceRelay.ts`,
`POST /api/internal/presence` on chat, opened by a key derived from
`JWT_SECRET`), so who is online still lives only in chat. `CHAT_URL` tells a
worker where chat is. Each worker falls back to the other and then to chat:

```caddy
(api_worker_2) {
	reverse_proxy 127.0.0.1:7004 127.0.0.1:7003 127.0.0.1:7001 {
		lb_policy first
		lb_try_duration 2s
		fail_duration 10s
		transport http {
			dial_timeout 1s
		}
	}
}

handle /api/presence/heartbeat {
	import api_worker_2
}
```

and `api_worker` gains `127.0.0.1:7004` between its two upstreams. Start
`v3-api-2` (`pm2 start ecosystem.config.cjs --only v3-api-2 && pm2 save`) and
check `curl 127.0.0.1:7004/api/ping` before sending Caddy there.

`update` builds into `dist-next/` and swaps it in with two renames, so Caddy
never serves a half-written `dist/`. Chunk names change on every build, so it
also carries over the previous build's chunks from the last 14 days: tabs that
were open before the deploy can still lazy-load their pages instead of 404ing.
The old `dist/` stays as `dist-prev/`; to roll back:

```bash
mv dist dist-bad && mv dist-prev dist
```

---

## SVG / CDN build (`svg/`)

Packs the entire app into a single `index.svg` (an XHTML document inside a
`<foreignObject>`) plus its assets, so it can be published to a public CDN and
loaded from a deep path like `https://cdn.jsdelivr.net/gh/<user>/<repo>@<ref>/index.svg`.
It uses a **HashRouter** and talks to a **separate** backend origin.

```bash
bun run build:svg -- --profile prod
```

> The `--` is required so the flags reach the script instead of Bun.

### Backends are config, not flags: `backends.json`

The API and Wisp URLs the bundle points at are baked in at build time. They live
in [`backends.json`](backends.json) as named profiles — passing `--api`/`--wisp`
on the command line is rejected.

```jsonc
{
  "default": "prod",              // used when --profile is omitted
  "backends": {
    "prod": {
      // Pool shape: N failover candidates. Entry [0] is also the static base;
      // at runtime the bundle probes each /api/ping and settles on the first
      // host that answers (see src/lib/api-origin.ts).
      "pool": [
        { "api": "https://a.example.com",  "wisp": "wss://a.example.com/socket/" },
        { "api": "https://b.example.com",  "wisp": "wss://b.example.com/socket/" }
      ]
    },
    "same-origin": { "api": "", "wisp": "" }   // empty = talk to the serving origin
  }
}
```

- `api` — where `/api/*` calls (and `/uploads`, `/stores`, `/covers`, `/fruit` media) are
  sent. Empty means "same origin as the page". In the pool shape, entry `[0]` is
  the baked default and the whole list is passed as `VITE_API_POOL`.
- `wisp` — the proxy's Wisp WebSocket. Empty means the page's own origin + `/socket/`.
  In the pool shape each entry's `wisp` goes with its `api`: the proxy uses the
  one beside whichever api the probe settled on, so a filter that blocks one
  entry's domain does not take the proxy down with it. An address typed into
  Settings is never replaced.
- `cdn` — optional, where `deploy-svg.sh` publishes this build (trailing slash).
  Only the S3 `index.html` uses it; see [S3 buckets](#s3-buckets).
- `adZone` + `adLib` — inline `build/ad-boot.js` into `index.svg` and into the
  S3 `index.html` (cut from the `index.html` a mirror gets). It fetches Adcash's
  anti-adblock library from `adLib` (an https URL answering with CORS `*`,
  e.g. photon's `/v1/m.js`, which re-downloads it every 5 minutes because the
  ad hosts baked into it expire within days) from a SharedWorker, so the
  request never appears in the page's network panel, runs it as a `blob:`
  script and calls `aclib.runPop({ zoneId: adZone })`. Leave both out for no ads.
- `brand` — `"fern"` for a profile that belongs to the second site; see
  [Two brands](#two-brands). Leave it out for Cherri.
- A profile must use one shape: flat `api`/`wisp`, or `pool` — not both.
- Everything here ships in a **public** bundle, so put only public URLs in it.

Commands:

```bash
bun run build:svg -- --list                 # show configured profiles
bun run build:svg -- --profile prod         # build with the "prod" profile
bun run build:svg -- --config other.json    # use a different config file
bun run build:svg                           # uses the "default" profile
```

The build **fails fast** if the chosen profile still has a placeholder
(`REPLACE-ME`, `*.example`), a non-absolute URL, or the wrong protocol — so a
misconfigured bundle can't be published. **Edit `backends.json` and replace the
placeholder `prod` URLs before your first real build.**

### What it produces & guarantees

- One `svg/index.svg` + a single content-hashed `svg/assets/bundle-<hash>.js`
  (esbuild re-bundles the whole graph into one IIFE and prunes the ~7 MB of
  split chunks Vite emits).
- A second entry point, `svg/index.html`, for S3 buckets, plus `build.txt` (the
  build stamp its loader checks the cdn mirror against) — see [S3 buckets](#s3-buckets).
- An **absolute-path audit** runs at the end and **fails the build** if any
  root-absolute reference (`/elements/…`, `/sw.js`, a proxy path, …) survives —
  those resolve to the CDN root and 404. This is why nothing "just happens to
  work locally but breaks on the CDN".

### Publishing

```bash
bash scripts/deploy-svg.sh
```

Pushes `svg/` to the public mirror repo as a single orphan commit (no history —
the tree is ~90 MB). It refuses to push if user uploads or source maps are
present. Override the target with `SVG_REPO=…` / `SVG_BRANCH=…`.

### Out-of-date copies

`build:svg` also writes `svg/version.json` (`{"id": "<build id>"}`), and a
build with no bucket `cdn` asks the official mirror
(`cdn.jsdelivr.net/gh/cherriunblocked/svg@main/version.json`) for it once per
tab (`src/lib/updateCheck.ts`). On the official host a newer id offers a reload;
anywhere else (a fork, a copy on another host) it offers the official link.
This can only reach builds shipped after it landed, and S3 builds skip it (their
loader does the equivalent). `deploy-svg.sh` purges jsDelivr's cached
`index.svg`, `index.html`, `build.txt` and `version.json` after pushing, because
jsDelivr otherwise keeps serving the previous `index.svg` for up to 12 hours.

### Required on the API host

Because the CDN build calls the API cross-origin, the backend must allow it:

```
CORS_ORIGINS=https://cdn.jsdelivr.net
```

Auth is a Bearer token (stored in `localStorage`, not a cookie), so no
credentialed-CORS/cookie work is needed — `CORS_ORIGINS` is the only requirement.
Without it, every request from the published build is blocked.

---

## Loader mirror

A profile with a `loader` block (Cherri's `prod` and Fern's `fern`) is
published as a loader mirror. What a link points at is no longer the build but a small page
and a worker that fetch the current build, so a copy of the mirror never goes
stale and does not need the build's files itself:

```
index.svg, index.html   the static page (build/loader/page.js), about 14 KB
<worker>.js             the loader worker (build/loader/sw.js) and the wisp prober
                        (build/loader/shared.js) in one file, about 24 KB; v7m.js on both sites
version.json            the build's id, for copies from before the mirror was a loader
m.json                  the signed manifest
b/                      the build, exactly as build:svg wrote it
```

A copy is the first two lines, or the first one alone. Everything else it
fetches.

`bash scripts/loader-copy-s3.sh [--profile NAME] bucket ...` puts the page (as
`index.svg` and `index.html`) and the worker into S3 buckets that already exist,
from the published mirror, and deletes nothing. A bucket that held another site
moves its returning visitors over by itself: that site's worker hands out its
cached page until it refreshes it, then the copy's page registers its own worker
in the old one's place and waits for it (`ours()` in `build/loader/page.js`)
before asking it for the app.

| | Page and worker | Page alone |
|---|---|---|
| Upload | two objects (`image/svg+xml`, `text/javascript`) | one |
| Where the app runs | at the copy's own address | in a frame filling the page, from a host that holds both files |
| Host requests, new visitor | 2 | 2 (the page, and one miss for the worker) |
| Host requests, returning | 0, bar the browser's daily look at the worker | 1 (the page) |
| With the copy's host gone | still opens | does not |
| With every mirror blocked | loads through a wisp server | cannot load |
| Signing in | only on an origin in `CORS_ORIGINS` | yes when the frame is `cdn.jsdelivr.net`, which is listed |

The page alone is the lesser copy, and no amount of fetching changes why: a
browser takes a service worker only from a JavaScript file at the page's own
address. Not from another origin, not from a blob, not from bytes that came
over a socket. Without a worker the page cannot answer the app's requests or
run its proxy, so it shows the app from somewhere that can: the mirror's own
hosts (`homes` in the profile, jsDelivr's hosts and githack by default), the
first that answers. Should none of the hosts it was made with answer, it reads
the signed manifest, over a wisp server first, and tries the homes listed
there. A browser that gives a framed page no worker either (a private window)
makes the framed page say so, and the copy sends the visitor to that host
instead.

Only hosts whose page and worker we would run unchecked belong in `homes`: a
home is not verified the way a file is. That is why the third-party mirrors
are file sources and not homes.

### How a copy loads

1. The static page registers the worker, waits for it to have a build, and
   reloads. A returning visitor never sees it: the worker answers the same
   address with the build's own `index.svg` or `index.html`.
2. The worker reads `m.json`: through a wisp server first (one socket, and
   what it reaches follows the branch within a minute or two); failing that,
   from the hosts that follow the branch promptly (`heads.fresh`: GitHub's raw
   host and githack); failing those, from the rest (jsDelivr's hosts and the
   mirrors of them), every one asked and the newest taken; failing that, from
   the copy itself. It checks the signature, refuses a manifest older than the
   build it already runs, and refuses a format it does not know.
3. Each file is fetched at the commit the manifest names: from the mirror's
   hosts, then through wisp over plain HTTP, then from the copy's own `b/`,
   with the SHA-256 checked by hand each time. The hosts are tried in order,
   but the next is started as soon as one fails or has said nothing for a
   second and a half, so a network that drops one provider's packets is not
   made to sit through a timeout per host. Files are kept in Cache Storage by
   hash. A host that fails is left alone for 6 hours.
4. Every request inside the worker's scope is answered from that build's file
   list, so the bundle runs unchanged. The build's own worker script is run as
   a payload and handed the fetch, message and push events; that is what keeps
   the proxy working, and why two builds can be open in two tabs.
5. Every visit also looks for a newer manifest (a minute apart at least). A
   new build is downloaded in the background and used from the next visit;
   tabs already open are offered a reload. A signed-in tab also hears of a
   publish over chat's socket and asks the worker to check then (`ld: "check"`,
   at most every 10 s), so it is offered the reload within half a minute.
6. After a first load the rest of what the app needs to work is fetched in the
   background (the proxy's files, fonts, catalogs; about 4 MB), so a copy goes
   on working with its own files deleted and every mirror gone. The picture
   folders, most of a build's size, are fetched as they are looked at.

`fetch(url, { integrity })` is not used for the files, although it does the
same check: it holds the response back until the whole body has arrived, so a
timeout meant for a host that never answers also cut off the 6 MB bundle on a
slow line, on every mirror in turn, and everything then went through wisp.

The wisp path is first for the manifest because the wisp servers are ours, the
app needs one anyway, and it is the cheapest way to an answer that is current.
It is last for files because the mirrors cost us nothing and a file fetched by
commit is never stale. jsDelivr and GitHub answer plain HTTP with a
redirect to HTTPS, and a wisp stream cannot do TLS without megabytes of WASM, so
that path reads from githack, the one free mirror that serves plain HTTP
(`raw.githack.com` for the manifest, `rawcdn.githack.com` for files). Nothing on
it is trusted: the signature and the hashes are what make it safe.

### The wisp prober

A wisp server that works on one network is black-holed on the next, so the
order of the profile's list (`loader.wisp`, then the pool's) is only a guess.
The worker file is also started as a SharedWorker (`new SharedWorker("v7m.js",
{ name: "ld" })`): `loader-pack.ts` wraps both bundles in one file and picks
by global scope, so a copy is still two files. The prober asks each server in
turn to carry a plain-HTTP GET for `heads.http[0]` + `m.json`, and any HTTP
answer counts, a 404 included: the tunnel is what is tested. It reports after
every server (`{ ld: "wisps", ok, done }`), so the first working one is used
while the rest are still being asked, and an answer stands for 10 minutes.

- The static page starts it on a first visit and hands each answer to the
  loader worker (`{ ld: "wisps", ok }`), which tries those servers first and
  forgets that they failed before.
- The app (`src/lib/loaderWisp.ts`, builds with `VITE_LOADER` only) gives the
  proxy the first working server instead of the pool's pairing, unless
  Settings holds an address the user typed, and passes the answer on too.

A SharedWorker is only shared between pages of its own origin, so it serves
the tabs of one copy. It does not show in a page's own DevTools, but it does
in `chrome://inspect/#workers`.

### The manifest and the release key

`m.json` is `{ "s": signature, "m": manifest }`. The manifest lists the build
id, a sequence number (the time of publishing), the commit the files are at,
the two documents, the build's worker, the files a first visit needs, every
file's SHA-256 and size, and the current lists of mirror hosts, homes and wisp
servers. A copy that reaches any valid manifest learns those lists, so hosts
can be changed without touching copies. Wisp addresses are written reversed
and base64'd there and in the worker, as the bundle keeps its own.

```bash
bun scripts/loader-key.ts                # once: writes build/.release-key.json (Cherri), prints the public key
BRAND=fern bun scripts/loader-key.ts     # Fern's: build/.release-key-fern.json
```

The public key goes in the profile's `loader.keys`. The private file is
gitignored and must be backed up: a copy only takes a build signed by a key it
was built with, so without it no existing copy can be updated again. `keys` is
a list so a key can be replaced: add the new public key, publish (signed with
the old one), and sign with the new one from then on.

### Building and publishing

```bash
bun run build:svg              # Cherri: the build, then scripts/loader-pack.ts moves it under b/
bun run deploy:svg             # to github.com/cherriunblocked/svg, signed
bun run build:svg:fern         # Fern, the same
bun run deploy:svg:fern        # to github.com/frnlol/frn, signed
```

`deploy-svg.sh` pushes two commits: the build, then `m.json` naming that commit.
History is still replaced on every push, so the outgoing tip is first pushed to
a `main-prev` branch: the previous build stays fetchable for a visitor who is
halfway through loading it, and nothing older is kept. Ads are as on any
mirror: `b/index.svg` carries the profile's ad script, and the bucket-only one
in `b/index.html` is cut (by the pack step here, since a file cannot change
once the manifest has its hash). Both sites' bundles load the rev.iq tag
themselves in every build (`src/lib/externals.ts`), from the build's own copy,
`public/rq.js`.

jsDelivr cannot be made to follow a publish. Each of its servers keeps its own
idea of where a branch is for up to 12 hours (`s-maxage=43200` on every branch
file), and a purge clears the edge without clearing that: the next answer is
whichever server's old tree the request lands on. Measured on 2026-10-13, over
nine publishes in two and a half hours:

- `…/gh/<repo>@main/m.json` stayed on the first two publishes, on every
  jsDelivr host and every mirror of them. Each purge answered `finished` and
  was followed by one or the other of those old manifests.
- `…/gh/<repo>/m.json`, with no version, looked better for an hour (it had
  never been asked for, so the first servers to answer looked the branch up
  afresh) and then went back two builds after one more purge.
- A file by its commit was right every time, on every host.

So there is nothing to clear by hand. `deploy-svg.sh` still purges the
manifest, the two pages and the worker, which costs nothing and sometimes
helps; do not wait on it.

Nothing that has to be current is asked of a jsDelivr branch. The worker gets
the manifest from our own API first (`/api/release/<repo>/m.json`, every API
host of the profile, put at the front of `heads.fresh` by
`scripts/loader-conf.ts`), which has a publish within seconds: `deploy-svg.sh`
hands it over and the server polls GitHub besides. It asks those at the same
time as wisp, and also GitHub's raw host and githack, which follow
the branch within minutes (githack's first answer after a publish can still be
the old one), and fetches files by commit. What cannot be routed around is the
official link's own page and worker: a change to either reaches a new visitor
there when jsDelivr next looks, up to 12 hours later. The build that worker
then runs is current all the same, as long as the worker is one that reads the
manifest over the socket. A build never depends on a new worker for that
reason.

Only one previous build is kept. Publishing twice within the hours jsDelivr
takes to follow the branch leaves the build it is still handing out with no
branch on it. GitHub went on serving such a commit by its id when this was
tried (four publishes in an hour), but nothing promises that: leave a few
hours between publishes when you can.

Changing the `worker` name strands every copy made before: a copy registers
its worker by that name, and the official link is a copy too.

### What it does not do

- **No service worker, no app at that address.** On plain http, or where the
  worker file cannot be registered, the static page shows the app from one of
  the mirror's hosts instead (see the table above), and says so when none
  answers.
- **A one-file copy behind a filter that blocks every home.** It has no worker
  to fetch through wisp with. A host of ours that holds the two files (the
  wisp servers' own hosts are reachable wherever the socket is) would close
  that; none is set up.
- **Accounts on a copy outside jsDelivr and S3.** The API only answers page
  origins listed in `CORS_ORIGINS`. Such a copy loads and proxies; signing in
  needs its origin added.
- **A repo that is gone.** A copy that can reach neither the mirror nor githack
  keeps the build it has.

### Rehearsing it

`bun run preview:loader` (scripts/loader-sim.ts) stands in for all of it on this
machine: a copy host, a mirror, a plain-HTTP source and a wisp server, with
controls to take each one down, make it hang or crawl, alter its files or its
manifest, strip the copy down to its page, and publish another build. Pack and sign a build against a config whose
`loader` block names those ports (`heads` and `bases` given outright instead of
`repo`); the script's header lists the addresses.

## S3 buckets

The same `svg/` tree is also an S3 site. `build:svg` writes an `index.html` next
to `index.svg` (S3 serves HTML properly, so a bucket gets a real document and
none of the SVG shim), and everything in it is document-relative, so it works
from **every URL shape S3 has** without knowing which one it is on:

| Shape | Example |
|-------|---------|
| virtual-hosted | `https://BUCKET.s3.amazonaws.com/index.html`, `https://BUCKET.s3.REGION.amazonaws.com/…`, `…s3-REGION…`, `…s3.dualstack.REGION…` |
| path-style | `https://s3.amazonaws.com/BUCKET/index.html`, `https://s3.REGION.amazonaws.com/BUCKET/…` |
| website endpoint | `http://BUCKET.s3-website-REGION.amazonaws.com/` (plain http: no service worker, so no proxy) |
| key prefix | any of the above under `some/prefix/` |

The REST shapes have no index document, so the link has to name `index.html`.
Routes are hash routes (`…/index.html#/chat`), so nothing needs an error document.

```bash
bun run build:s3                   # = build:svg --profile s3
bun run deploy:s3 -- --init        # first time per bucket (creates it if missing); afterwards just deploy:s3
```

Buckets use their own `backends.json` profile, `s3`, because the S3 build is not
the same bundle as the jsDelivr one: its `cdn` is the `@s3` branch of the mirror
repo, so `deploy:svg` on an S3 build pushes to that branch, never to `main` (the
production jsDelivr build).

A release is, in this order:

```bash
bun run build:s3
bun run deploy:svg      # pushes svg/ to cherriunblocked/svg@s3 and records the commit
bun run deploy:s3       # uploads, with index.html and the worker pinned to that commit
```

The `@s3` branch has never been pushed as of 2026-09-23. Until the first
`deploy:svg` of an S3 build creates it, every visitor finds the mirror missing
and falls back to the bucket (the first-visit numbers below with the mirror
down), and the worker remembers that for 6 hours. Nothing breaks, it only costs.

`deploy:s3` reads `buckets.json` (gitignored — copy `buckets.example.json`),
which maps an AWS CLI profile to its buckets, each optionally `bucket/key/prefix`.
Pass group names to deploy only those, `--dry-run` to print the `aws` calls.

It never wipes a bucket. The previous build is always kept, however old, plus
every build retired less than `--keep-days` (default 3) ago: the worker serves
its cached `index.html` for up to a day before asking the bucket, and open tabs
keep loading from the build they started on. S3 cannot tell which build a file
belongs to, so each bucket records it in `deploy-history.json` (written last,
`no-store`, publicly readable like every other object; it only lists names the
builds' own files already name). A bucket deployed before that file existed
gets nothing pruned on its next deploy, which starts the record.

### Where the bytes come from

S3 bills every GET (a `304` included) and every byte, and never compresses.
Bytes are most of the bill (for September 2026, 5.5 TB out = 91% of it), so:

- **`index.html` loads the stylesheet, the proxy scripts, the bundle and the
  fonts from a free mirror** — the `cdn` in `backends.json`, which
  `deploy:svg` publishes — each with an integrity hash, so no mirror can ever
  serve anything but the exact bytes this build produced. Images
  (`assetUrl()`) follow. School filters often block `cdn.jsdelivr.net`, and
  every visitor they turn away used to cost the bucket ~2.4 MB, so
  `build/s3-loader.js` falls back through other free hosts that serve the same
  pushed commit before it touches the bucket: `fastly.jsdelivr.net`,
  `gcore.jsdelivr.net`, `rawcdn.githack.com`, `cdn.statically.io` (derived
  from a jsDelivr `gh` cdn; a profile can list its own as `mirrors`, with
  `{ref}` for the commit). They are probed in parallel through their
  `build.txt` with one 2.5 s budget, the first in that order that answers
  wins, and one that fails (blocked, hanging, 404, a file failing its hash) is
  skipped for 6 hours, a verdict the service worker shares. A mirror
  answering with another build's stamp still counts: files are checked one by
  one and a missing one fails over to the next mirror. None of them needs a
  push of its own, they all read the GitHub commit `deploy:svg` makes.
  Publishing the tree to npm as well (for `unpkg.com` and jsDelivr's `/npm`)
  would add a host, but needs an npm account and token and is not set up.
- `deploy:s3` rewrites that `cdn` to the exact commit `deploy:svg` just pushed,
  which jsDelivr serves immediately. Without a matching push on record it keeps
  the `@s3` branch URL, which can lag a deploy by hours (visitors use the bucket
  meanwhile). **Run `deploy:svg` before `deploy:s3`.**
- The service worker (`build/s3-sw.js`, appended to it by `build:svg`) does the
  same for what proxied frames and the controller ask the page's own origin
  for: the scramjet wasm, `scramjet.js`, the inject script and the game
  catalogs (`assets/json/`) come from the same mirrors in the same order,
  integrity-checked, with the bucket last.
- The worker keeps `index.html` in Cache Storage and serves it from there. It
  asks the mirror's `build.txt` on the branch (free) whether a newer build
  exists and refetches from the bucket only then, at most every 10 minutes.
  With no mirror answering it refreshes at most hourly, and never serves a copy
  it has not confirmed for a day without trying the bucket first. Chrome's
  auto preload would still send each return visit's navigation to the network
  while the stopped worker boots; a static route naming the fetch handler for
  `index.html` turns that off.
- Nothing under the proxy prefix ever reaches the bucket. A worker the browser
  stopped for idling restarts with no proxy controller attached; it waits up
  to 5s for the page to reattach, then routes the request, and a proxied URL
  with no cherri page behind it (opened in its own tab) gets a small page from
  the worker, as does that tab's `favicon.ico`. The page itself creates no
  proxy frame until the worker controls it (`src/lib/serviceWorker.ts`).
- The worker's own `importScripts()` are inlined at build time, so installing
  it is one GET, not three.
- What always stays on the bucket: `index.html` and the service worker (both
  must be same-origin), and everything else when the mirror is unusable.
- Everything with a per-build or hashed name is `immutable`; stable `public/`
  names get a day or a month (`scripts/s3-meta.ts`). `index.html` gets
  `max-age=300` for pages the worker does not control (the website endpoint,
  a blocked worker): a return within 5 minutes costs nothing. Once the
  mirror's branch `build.txt` names a newer build, the loader refetches the
  document with `cache: "reload"` (at most every 10 minutes) so the next visit
  runs it. Safe only because a deploy keeps the previous build's files.
  Text, wasm, `.ttf` and `.ico` are stored gzipped (`Content-Encoding: gzip`;
  gzip because the website endpoint is plain http, where browsers refuse br).
  The tab icon is inlined into `index.html` (percent-encoded, not base64, so
  it gzips) and the worker is minified: both are renamed every deploy, so each
  returning visitor downloads them from the bucket again, ~9.7 KB in all.
  Fonts are woff2, and SF Compact, which every page uses, has Latin cuts of a
  quarter the size (`scripts/compress-fonts.py`, output committed). A `robots.txt` (`Disallow: /`,
  kept a month) answers crawlers that would otherwise retry a billed 403; there
  is no `favicon.ico`, since browsers never ask for it with the inlined icon.

Measured against `bun run preview:s3` with Chrome 153 (playwright, since the
in-app browser pane cannot register service workers there); bucket requests,
every status counted:

| Scenario | Any mirror up | Every mirror blocked / no `cdn` |
|----------|---------------|---------------------------------|
| first visit | **2** (`index.html`, worker), 9.7 KB | 16, 2.05 MB |
| reload, return visit, hash-route navigation | **0** | 0 (≤1 an hour in the background) |
| first proxied page | **0** | 2 (wasm, inject script), 211 KB |
| first visits after a deploy | 2 (`index.html` in the background, the new worker), 9.7 KB | 2 + the new build's files |
| once a day | 1 (the browser re-checks the worker script past 24h; unavoidable) | 1 |

With `cdn.jsdelivr.net` blocked (or hanging) and any other mirror reachable,
the numbers are those of the first column.

The first visit after a deploy still runs the previous build (served from the
worker's cache; its files stay on the bucket until at least the deploy after
next, and on its pinned mirror commit), and the next one runs the new build. Every
deploy renames every file, so it costs each returning visitor those 2 GETs and
a full download from the mirror — don't redeploy for nothing.
The website endpoint is plain http, where there is no service worker: a
visit more than 5 minutes after the last costs 1 GET (`index.html`), a reload
1 (browsers revalidate the document on reload whatever its max-age), and the
first proxied page nothing, since the proxy needs the worker.

### Rehearsing it

```bash
bun run preview:s3      # after a build whose cdn is "http://localhost:4701/"
```

serves `svg/` the way S3 would, under every URL shape above, next to a fake
mirror you can break (`/__sim/mode?m=down|hang|stale|tamper`, plus `&sw=0`
to refuse the service worker) and a request
counter with a full log of every bucket request (`/__sim/stats`). Build for it
with a copy of `backends.json` whose `s3` profile has `"cdn":
"http://localhost:4701/"`, passed as `--config`. The header of `scripts/s3-sim.ts` lists the URLs.

### Security notes

- `--init` blocks ACL-based access and sets a bucket policy granting
  `s3:GetObject` only — no listing. Give the deploy identity Put/Delete/List on
  these buckets and nothing else; use `aws sso login`, not long-lived keys.
- **Prefer virtual-hosted links.** Path-style URLs share the origin
  `s3.amazonaws.com` with every other bucket on AWS, and the session token lives
  in `localStorage`, which any page on that origin can read. (The jsDelivr SVG
  build has the same property.) Bucket names must not contain dots.
- **Never delete a bucket that has been live.** Anyone can re-register the name
  and inherits the origin: returning visitors' storage and service-worker scope.
- S3 cannot send security headers, so there is no CSP or `frame-ancestors` here.
- The API host needs `CORS_ORIGINS=@s3` (every S3 URL shape; or list patterns
  such as `https://*.s3.amazonaws.com` — see `server/lib/corsOrigins.ts`).

---

## Two brands

The same source builds a second site, Fern. `BRAND=fern` in the environment of
a build command selects it. With `BRAND` unset, every command on this page
builds Cherri exactly as described above. `build/runtime-manifest.mjs` reads
the variable once and Vite, postbuild and the scripts import it from there; any
other value stops the build.

A Fern build sets the `__FERN__` global (Fern's shell and defaults, see
`docs/fern-v2-brief.md`), gives `index.html` Fern's title, description and icon
(`build/fern/favicon.svg`), and writes every output
under its own name, so the two sites' builds sit side by side:

| | Cherri | Fern |
|---|--------|------|
| Normal build | `bun run build` → `dist/` | `bun run build:fern` → `dist-fern/` |
| Build on the server | `sh scripts/deploy-build.sh` → `dist/` (through `dist-next/`, old one in `dist-prev/`) | `BRAND=fern sh scripts/deploy-build.sh` → `dist-fern/` (`dist-fern-next/`, `dist-fern-prev/`) |
| SVG / CDN build | `bun run build:svg` → `svg/` | `bun run build:svg:fern` → `svg-fern/` |
| S3 build | `bun run build:s3` → `svg/` | `bun run build:s3:fern` → `svg-fern/` |
| Publish to the mirror | `bun run deploy:svg`, records `build/.cdn-ref.json` | `bun run deploy:svg:fern`, records `build/.cdn-ref-fern.json` |
| Rehearse S3 | `bun run preview:s3` | `bun run preview:s3:fern` |
| Upload to S3 | `bun run deploy:s3`, buckets from `buckets.json` | `bun run deploy:s3:fern`, buckets from `buckets-fern.json` |
| Per-build manifest | `build/.runtime-manifest-<target>.json` | `build/.runtime-manifest-<target>-fern.json` |

The `*:fern` scripts take the same flags, e.g.
`bun run build:svg:fern -- --profile same-origin`.

`bun run update` builds both on the server: Cherri into `dist/`, then Fern into
`dist-fern/`, each built aside and swapped in. If the Fern build fails it says
so, leaves the `dist-fern/` that was there, and the deploy carries on: Fern must
never be able to stop a Cherri deploy.

### Serving Fern

One backend serves both sites. Fern's own machines keep its hostnames and
certificates and forward to this server over the private network. Here Fern is
a plain-HTTP Caddy site on a port that only those machines may reach (a ufw rule
per machine), serving `dist-fern/` with the same rules as `dist/` and importing
the same shared routes, so `/api`, the sockets, uploads and voice reach the same
processes:

```
{
	servers {
		trusted_proxies static <front machine> <front machine>
	}
}

http://:7080 {
	import cherri_shared

	handle_errors {
		header Cache-Control "no-store"
		respond "{err.status_code} {err.status_text}" {err.status_code}
	}

	handle {
		root * /home/hvtrs/cherri-v3/dist-fern
		@static path /assets/* /elements/* *.js *.css *.wasm *.map *.png *.svg *.ico *.woff *.woff2 *.ttf *.json *.txt
		handle @static {
			file_server
		}
		handle {
			header Cache-Control "no-cache"
			try_files {path} /index.html
			file_server
		}
	}
}
```

It is a port and not a named site because Fern's hostnames cannot be listed
(people bring their own), and any hostname pointed straight at this server falls
through to the `:443` catch-all and is served Cherri. Without `trusted_proxies`
Caddy rewrites `X-Forwarded-Proto` to `http` and the voice and cloud-save socket
addresses the backend hands out become `ws://`, which an https page cannot open.

A front machine's catch-all sends proxied browsing straight to the wisp nodes
and everything else here:

```
handle /socket* {
	import wisp_pool
}
handle {
	reverse_proxy <this server>:7080 {
		header_up X-Real-IP {client_ip}
		header_up X-Forwarded-For {client_ip}
		header_up -CF-Connecting-IP
	}
}
```

The front machine is where the visitor's address is decided: the backend
believes `X-Real-IP` from it (`realClientIp()` in `server/lib/request-ip.ts`),
so it is always set there and `CF-Connecting-IP` is always dropped. Behind
Cloudflare, `{client_ip}` needs `trusted_proxies static <Cloudflare ranges>` and
`client_ip_headers CF-Connecting-IP` in that machine's global options; with
nothing in front, use `{remote_host}`. A Cloudflare zone that caches every GET
also needs `header @api ?Cache-Control "no-store"` (`@api path /api/*`) on the
front machine, or API answers without a token are stored and shared.

A change to a Caddyfile is applied by stopping Caddy and starting it, never
`reload`, which waits on open sockets for hours; validate first with
`caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile`.

What the backend needs for Fern is already its default: the chat link rule
knows a Fern build by its page, and a password reset asked for on Fern links to
`https://fern.best` and is sent from the same mailbox under Fern's name. Set
`FERN_APP_URL` only for a Fern that lives somewhere else.

### Keeping the two apart

Neither site's build can be published onto the other's mirror or buckets:

- Each `backends.json` profile belongs to one site: `"brand": "fern"`, or no
  `brand` for Cherri. `build:svg` refuses a profile of the other site. A
  profile that names no host and no ad zone (`same-origin`) builds for both.
  With `BRAND=fern` and no `--profile`, the profile named `fern` is used, not
  `default`.
- `fern-s3`'s `cdn` is a `REPLACE-ME` placeholder until Fern has a mirror repo.
  `build:svg` refuses it, and so do both deploy scripts. To rehearse Fern's S3
  build, use a copy of `backends.json` as in [Rehearsing it](#rehearsing-it).
- `deploy:svg:fern` has no default repo. Name it on every run, as
  `FERN_SVG_REPO=<git url>` or `bun run deploy:svg:fern -- <git url>`; it
  refuses Cherri's. Cherri's deploy reads `SVG_REPO` and Fern's does not, so a
  variable left exported in a shell cannot redirect the other site's deploy.
- `deploy:s3` and `deploy:s3:fern` refuse a bucket (or a prefix inside one)
  that the other site's bucket file also lists.
- A Fern SVG build skips the [out-of-date check](#out-of-date-copies) until
  its mirror exists (`OFFICIAL_BASE` in `scripts/build-svg.ts`); asking
  Cherri's mirror would offer every Fern visitor Cherri's link.
- Postbuild fails when a file under `assets/` has `cherri` or `fern` in its
  name. Fern-only modules live in `src/v2/` under neutral names.

### Fern in development

The `fern` entry in `.claude/launch.json` runs Fern's Vite dev server on port
**2002** (`BRAND=fern FRONTEND_PORT=2002 bunx vite --strictPort`). Run it
beside `fullstack`: it has no backend of its own and proxies `/api` to the one
`fullstack` started.

---

## Configuration reference

### Frontend build-time variables

Set automatically by the build scripts; you normally don't touch these directly.

| Variable | Set by | Effect |
|----------|--------|--------|
| `VITE_BASE` | build script | `"/"` normal, `"./"` for SVG (portable base) |
| `VITE_OUT_DIR` | build script | `dist` or `svg` |
| `CHERRI_BUILD_TARGET` | build script | `svg` selects the single-file pipeline in Vite + postbuild |
| `VITE_HASH_ROUTER` | `build:svg` | `1` → HashRouter (needed on a CDN path) |
| `VITE_API_BASE` | `backends.json` | backend origin the bundle calls |
| `VITE_WISP_URL` | `backends.json` | Wisp WebSocket URL, baked encoded as `__WISP_URL__` so the host isn't greppable in the bundle |
| `VITE_WISP_POOL` | `backends.json` | Pool builds only: each entry's Wisp URL, in the pool's order, baked encoded as `__WISP_POOL__` so the proxy can follow the api to the entry that answered |
| `VITE_API_POOL` | optional env | comma-separated fallback API origins (portable builds) |
| `BUILD_ID` | optional env | overrides the git-derived build id (set in CI / tarball deploys) |
| `BRAND` | optional env, the `*:fern` scripts | `fern` builds the second site into its own output directories; unset (or `cherri`) builds Cherri. See [Two brands](#two-brands) |
| `STABLE_VENDOR_CHUNKS` | optional env, off by default | `1` → third-party chunks that are identical across builds keep their name across deploys; the runtime chunk is left unobfuscated and third-party chunks skip the id rename. Normal build only. See [Keeping vendor chunk names](#keeping-vendor-chunk-names-across-deploys-stable_vendor_chunks) |

### `backends.json`

See [SVG / CDN build](#backends-are-config-not-flags-backendsjson) above. Only
consumed by `build:svg`.

### Server configuration

The backend is configured through the environment — copy `.env.example` to
`.env` and fill it in. The essentials:

| Variable | Required | Notes |
|----------|----------|-------|
| `MODE` | yes | `PROD` or `DEV`. `PROD` binds to `127.0.0.1` and refuses to boot without the secrets below. |
| `JWT_SECRET`, `COOKIE_SECRET` | in `PROD` | `openssl rand -hex 32` each. Changing them logs everyone out once. |
| `BACKEND_PORT` | yes | port Caddy proxies to (pm2 sets `7001`, `7002` for `v3-media`, `7003` for `v3-api` and `7004` for `v3-api-2`). |
| `CHAT_URL` | no | where a `ROLE=api` worker posts the heartbeats it took. Defaults to `http://127.0.0.1:7001`. |
| `ROLE` | no | `chat` drops the music/suggest routes and the cache sweeps; `media` skips schema setup and the account/session sweeps; `api` serves only the stateless routes and runs no sweeps. Unset serves everything (dev). pm2 sets all three. |
| `HOST` | no | defaults to `127.0.0.1` in `PROD`; set `0.0.0.0` only if the proxy is off-box. |
| `CORS_ORIGINS` | for CDN / S3 builds | comma-separated origins allowed to call `/api`. `*` matches within one host label; `@s3` = every S3 URL shape. Empty = same-origin only. |
| `APP_URL` | prod | canonical public URL (emails, billing return). |
| `ALERT_WEBHOOK_URL` | no | Discord/Slack webhook for crashes and 500s. |
| `RSS_LIMIT_MB` | no | RSS at which the server exits for pm2 to restart it (default `2048`; pm2 sets `10240`). `0` disables. |
| `SC_AUDIO_DIR` | no | the `sc` app's finished-download directory, so audio is streamed from disk rather than proxied over loopback (pm2 sets it). |
| `YTM_MAX_CONCURRENT_DOWNLOADS` | no | cap on simultaneous yt-dlp processes (default `3`, ~75MB each). |

Everything else in `.env.example` (music sources, LiveKit, Stripe, moderation,
IP intelligence, chat gateway…) is feature-specific and optional — each block is
documented inline there. Secrets are **not** committed; `ecosystem.config.cjs`
only sets non-secret values.

---

## Anti-evasion post-build

`build/postbuild.mjs` (with `build/runtime-manifest.mjs`) hardens both builds
against signature/selector-based blocking. Per build it:

- renames the proxy vendor dirs (`scramjet/`, `controller/`), `sw.js`, and the
  SW router files to **per-build nonces**;
- scrubs ~48 Scramjet/Riptide fingerprint string literals across the JS **and**
  inside `scramjet.wasm`, and renames the `$scramjet*` globals;
- rotates DOM ids and class names, and mounts the React app into a
  **closed shadow root**;
- (normal build only) obfuscates the app chunks with `javascript-obfuscator`.

The salt/nonces are regenerated every build, so paths and identifiers differ
between deploys.

> **Obfuscation is intentionally skipped for the SVG build.** `build:svg`
> re-bundles every chunk into one IIFE afterward; obfuscating first breaks
> esbuild's static resolution of the lazy `import()`s, and the single merged
> bundle can't be selectively obfuscated the way the normal build's chunks are
> (React/Scramjet get inlined into it). SVG relies on the rename/scrub/rotation
> layers, which survive the rebundle.

### Keeping vendor chunk names across deploys (`STABLE_VENDOR_CHUNKS`)

Postbuild appends the per-build stamp to every `.js` and `.css` in
`dist/assets`, so every file gets a new URL on every deploy. That includes
third-party chunks whose bytes did not change, and a returning visitor
downloads those again after each deploy.

`STABLE_VENDOR_CHUNKS=1` is an opt-in switch for the normal build. **It is off
by default** and the SVG build ignores it. With it off, the build is exactly
what it was before the switch existed.

With it on, postbuild treats two things differently, and both change file
contents, not only names:

1. **The `rolldown-runtime` chunk is not obfuscated.** It is a few generic
   rolldown helpers that nearly every vendor chunk imports. The obfuscator's
   output is different on every run, so obfuscating it gave it a new name every
   build, and with it every chunk that imports it.
2. **Third-party chunks skip the DOM id rename.** The rename matches any string
   that starts with one of our ids, so it wrote the per-build id over a `root`
   string inside `motion`, which `react`, `react-router` and `vendor-lucide`
   import. Third-party code cannot refer to our ids, so nothing is lost.

"Third-party" here is the `SKIP_CHUNKS` prefixes plus the runtime chunk, minus
`urlcodec` and `fingerprint`. Those two prefixes cover app code (the URL
codec, and `src/lib/fingerprint.ts`, whose chunk has the same name as the
library's), so they get the id rename and the stamp as before.

A third-party chunk then keeps the name Vite gave it (which already ends in
Vite's content hash) when both of these hold. Everything else, including every
app chunk, the entry and the stylesheet, is stamped as before.

- No pass wrote a per-build value into it. This is measured against the bytes
  Vite emitted, not assumed from the name, and the build fails if a kept chunk
  turns out to have changed.
- It names no stamped file. A stamped name is new every build, so a chunk that
  imports one changes with it, and that cascades through the import graph.

So a kept name always has the same bytes behind it: the `immutable` cache
header and the 14-day carry-over in `scripts/deploy-build.sh` stay correct.
The build logs the names it kept.

```bash
STABLE_VENDOR_CHUNKS=1 bun run build      # or: STABLE_VENDOR_CHUNKS=1 bun run update
```

It has to be in the environment of the build command. A line in `.env` does
not reach postbuild.

**What it saves (measured 2026-10-10):** 10 chunks, 1.08 MB gzip, that a
returning visitor no longer downloads again after a deploy.

| Loaded | Chunks | gzip |
|--------|--------|------|
| on every page load | `rolldown-runtime`, `react`, `motion`, `react-router`, `vendor-lucide` | 130.5 kB |
| when the proxy starts (default transport) | `vendor-net-2` (epoxy) | 753.9 kB |
| on use | `livekit` 130.4 kB, `vendor-lyrics` 31.6 kB, `vendor-jszip` 28.2 kB, `vendor-fuse` 9.1 kB | 199.3 kB |

Still stamped: `vendor-net-core` (the proxy runtime) and `vendor-net-1` (the
libcurl transport), because the fingerprint scrub and the global rename write
per-build values into them; `vendor-sapphire` (it imports `vendor-net-core`);
and the two excluded prefixes above. The `fingerprint` library chunk (15.2 kB
gzip) would qualify on its own; only the login and ban screens load it.

**The trade-off:** the stamp is part of the filter evasion. With the switch on,
the URLs of the kept chunks stop changing from deploy to deploy (they change
only when the chunk's own code does), so a filter that blocks by URL keeps
matching them. The runtime chunk ships as plain rolldown output instead of
obfuscated, and third-party chunks keep the strings the id rename used to
overwrite. App chunks, the entry, the stylesheet and the proxy runtime paths
still get new names every build.

---

## Environments at a glance

| Environment | Build | Backend URL | CORS | Notes |
|-------------|-------|-------------|------|-------|
| **Local dev** | none (`dev:fullstack`) | Vite proxy → `:2001` | n/a | placeholder secrets OK |
| **Self-hosted (same origin)** | `bun run build` → `dist/` | same origin | none | Caddy serves `dist/`, proxies `/api`, `/socket/`, `/livekit` |
| **CDN (jsDelivr, etc.)** | `bun run build:svg -- --profile <p>` → `svg/` | separate origin (from `backends.json`) | `CORS_ORIGINS` on the API host | HashRouter; `deploy-svg.sh` publishes |
| **S3 bucket** | same build → `svg/index.html` | separate origin (from `backends.json`) | `CORS_ORIGINS=@s3` on the API host | `deploy:svg` then `deploy:s3`; scripts come from the cdn mirror |

---

## Load testing

`scripts/loadtest.ts` simulates signed-in browsers (notify + channel sockets,
the client's polling pattern, a share of message posts, cloud saves and art
requests) against a running server and samples `/api/system/memory` while it
runs. It needs the server's `JWT_SECRET`, a **copy** of the database for the
account ids, and an explicit target; it refuses the live database path:

```bash
bun run scripts/backup-db.ts --out /tmp/lt            # a copy to borrow accounts from
JWT_SECRET=... bun run scripts/loadtest.ts --base http://127.0.0.1:2001 \
  --db /tmp/lt/<copy>.db --users 3000 --ramp 60 --duration 600
```

It prints per-route p50/p99, status and close-code counts, and passes when
the event-loop p99 stays under 50 ms, anonymous memory grows under 2 MB/min
after warm-up, and there are no 5xx responses or 1006 closes. Run it against
a dev instance only: it posts messages as the borrowed accounts.

## Troubleshooting

- **`build:svg` exits with "still has a placeholder api"** — edit `backends.json`
  and replace the `REPLACE-ME.example` URLs in the profile you're building.
- **`REFUSING TO SHIP: N root-absolute reference(s)`** — a `/…` path leaked into
  the SVG output. Fix it at the source: `assetUrl()` for files in `public/`,
  `mediaUrl()` for backend-served media, `appUrl()` for the app's own routes
  (`src/lib/assetUrl.ts`). The build prints the offending files.
- **CDN build loads but every API call fails** — the API host is missing
  `CORS_ORIGINS=https://cdn.jsdelivr.net` (or your CDN's origin).
- **"The page looks blank when I inspect it"** — the app mounts into a **closed
  shadow root** (anti-evasion), so `document.getElementById("root").children`,
  `querySelectorAll`, and `innerText` all show nothing even when it's rendering
  fine. Judge by what's actually painted on screen, not by DOM queries.
- **`deploy-svg.sh` refuses to push** — user uploads or source maps are present
  in `svg/`. Rebuild; don't hand-edit the output.
