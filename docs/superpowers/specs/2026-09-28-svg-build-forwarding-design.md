# SVG build forwarding

## Problem

The SVG build is published to public repos and served through jsDelivr and
similar hosts. When a host gets blocked, a new repo or mirror is created and
deploys move there. The old links keep serving whatever build they last got,
and those repos are usually out of the owner's hands (taken down, blocked,
someone else's), so nobody can push a fix to them. Users only get updates by
finding the newest link themselves.

## Goal

Every SVG build published from now on moves its users to the newest build on
its own, even from a link that is never deployed to again. When that happens,
the user is told they were updated. Updates are forced, not offered: a user who
can reach a newer build is always moved to it.

Out of scope:
- Links already in the wild. They were built without this and cannot be changed.
- Keeping the login across a move to a different origin (for example
  `cdn.jsdelivr.net` to `rawcdn.githack.com`). The session token lives in that
  origin's `localStorage`; moves between repos on the same host keep it.
- The normal (`dist/`) build, which is served from its own domain and is
  always current.

## Why forwarding, not loading the new build in place

Loading the newer bundle into the old page would keep the URL and the login, but
the proxy's service worker must be served from the page's own path to control
it, and every relative asset (`./assets`, `elements/`, the proxy runtime) would
resolve against the old host. Forwarding keeps each build self-contained.

## Source of truth: the backend

Every build already knows its backend (baked into `backends.json` profiles, with
the pool probe in `src/lib/api-origin.ts` following it if it moves), and must
reach it to work at all. So the backend says what the latest build is.

### Storage

A nullable `latest_build` TEXT column on the `site_settings` singleton, holding
JSON:

```json
{ "stamp": "93ac904ed4247672", "builtAt": "2026-09-28T12:00:00.000Z",
  "links": ["https://cdn.jsdelivr.net/gh/cherriunblocked/svg@main/index.svg"] }
```

Schema change is the usual three edits (schema.ts, `ensureDatabaseSchema()`,
`runMigrations()`), `ALTER TABLE site_settings ADD COLUMN latest_build TEXT`.

### Endpoints (new `server/routes/build.ts`)

- `GET /api/build/latest` → `200` with the JSON above, or `204` when nothing has
  been published yet. No auth. `Cache-Control: public, max-age=60`.
- `POST /api/build/latest` → sets it. Auth is `Authorization: Bearer
  $SVG_DEPLOY_TOKEN` (new env var, compared in constant time; the route answers
  `404` when the variable is unset so it does not exist on servers that don't
  deploy). Validation: `stamp` is 16 hex chars, `builtAt` parses as a date,
  `links` is 1 to `MAX_BUILD_LINKS` (20) `https:` URLs ending in `.svg` or
  `.html`, each at most `MAX_BUILD_LINK_LENGTH` (500). `400 { error }` otherwise.
  Writes an audit event `build.publish`.

Both documented in README.md; `SVG_DEPLOY_TOKEN` added to `.env.example`.

## Deploy side

- `build-svg.ts` writes `svg/build.json` = `{ stamp, builtAt }` next to the
  existing `build.txt` (`builtAt` = the `__BUILD_TIME__` value vite baked in).
  `build.txt` stays a bare stamp, since the S3 loader compares it as-is.
- A tracked `svg-links.json` at the repo root lists the links to forward to,
  best first. Public URLs only. The owner edits it when adding or retiring a host.
- `deploy-svg.sh`, after a successful push and purge, POSTs `{ stamp, builtAt,
  links }` to the api of the build's profile (read back from `svg/build.json`
  and `svg-links.json`). It purges each link's `build.txt` on jsDelivr first so
  the probe below sees the new stamp. A missing `SVG_DEPLOY_TOKEN` or a failed
  POST prints a warning and does not fail the deploy (the push already
  happened); the command to retry is printed.

## Client side (`src/lib/buildForward.ts`)

Runs once at startup, SVG build only (`VITE_HASH_ROUTER` set), after
`resolveApiBase()` so it asks the right backend. Never blocks rendering.

1. `GET /api/build/latest`. On error, `204`, or a `builtAt` not later than this
   build's `__BUILD_TIME__`, stop.
2. Probe every link's `build.txt` (same directory as the link) in parallel with
   `cache: "no-store"`, one 2.5 s budget overall. A link counts only if it
   answers `200` with exactly `latest.stamp`. That check is also what prevents
   loops and never sends anyone backwards.
3. The first matching link in list order wins. If none match (all blocked on
   this network, or not purged yet), stay put; the next visit tries again.
4. Forward with `location.replace(target + "?updated=1" + location.hash)`, so the
   current `#/route` survives and the old link does not stay in history.

The decision logic (steps 1 to 3, given fetch results) is a pure function with a
colocated `buildForward.test.ts`.

### The notice

On startup, if the URL has `updated=1`, remove it with
`history.replaceState` (keeping the hash) and show
`confirmDialog({ title: "Cherri updated", message: "You were moved to the latest version of Cherri. Save this link, the old one won't get updates.", cancelText: null })`.
When the move crossed origins, the message also says they may need to log in again
(detected by `document.referrer`'s origin differing, best effort).

## Failure modes

| Situation | Result |
|-----------|--------|
| Backend unreachable | No forward, app runs as-is |
| Every newer link blocked | No forward, retried next visit |
| jsDelivr still caching an old `build.txt` | That link doesn't match, the next one may |
| POST forgotten or failed | `latest` names an older build, `builtAt` check means nobody moves backwards |
| A link in the list was never deployed to | Its stamp never matches, it is skipped |

## Testing

- `bun test src/lib/buildForward.test.ts`: not newer, newer but nothing
  matches, first match wins over a later one, wrong stamp skipped.
- Route test for the POST validation and token check.
- Manual: build twice into two local directories served on two ports, publish
  the second's stamp to a local backend, open the first, confirm it forwards,
  keeps the hash route, and shows the notice once.
