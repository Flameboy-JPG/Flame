# Claude
## IMPORTANT INSTRUCTIONS
- Do not add yourself as a co-author
- Do not make new branches for changes unless asked to
- Do not create pull requests for changes unless asked to

## Git workflow (do this after every change)
0. Before the first commit of a session run `git config user.name` and `git config user.email`. If either is empty, or the email is not a `<id>+<login>@users.noreply.github.com` address, stop and ask the user. With no identity set git silently commits as `user@machine-hostname`, which publishes the laptop name. After committing, confirm with `git log -1 --format='%an <%ae>'`.
1. Commit as soon as a change is complete and checked. One logical change per commit, on the current branch.
2. Stage by path: `git add src/pages/Chat.tsx server/routes/chat.ts`. Never `git add -A` or `git add .`.
3. Message is Conventional Commits: `<type>(<scope>): <subject>`
   - type: `feat` `fix` `refactor` `perf` `docs` `test` `build` `chore` `style`
   - scope: the area touched: `chat` `music` `profile` `settings` `shop` `games` `proxy` `server` `db` `malq` `build` `claude` `fern` `shell`
   - subject: imperative, lowercase, no trailing period, max 72 chars. Add a body only when the *why* is not obvious from the subject.
   - No `Co-Authored-By` or "Generated with" trailers.
   - Examples: `fix(chat): stop avatar swallowing the message row`, `feat(server): add poll close endpoint`, `docs(claude): add ui recipes`
4. Never `--no-verify`. Never `--amend` a pushed commit or force-push unless the user explicitly tells you to in this session; then use `git push --force-with-lease`, never on `main`.
5. After committing, call the `AskUserQuestion` tool: question "Push this commit to origin?", options `Push` and `Don't push`. Do not push without that answer, and do not ask in plain text instead of using the tool. On `Push`: `git push` (or `git push -u origin <current-branch>` if there is no upstream).

## Project
Browser-style web shell + music player. React 19 + TypeScript + Tailwind 4 frontend (`src/`), Bun backend (`server/`), SQLite via Drizzle. Bun only, never npm/yarn/pnpm. README.md is the API reference, BUILD.md explains the two build targets.

## Before you write anything
- Search for an existing helper first: `src/lib/`, `src/components/`, `src/hooks/`, `server/lib/`.
- No new dependencies without asking. These were removed on purpose, do not re-add: `tailwind-scrollbar`, any monitoring SDK. Google Fonts is the one allowed font CDN and is preferred over bundling a font it carries, because it keeps font bytes off our bandwidth; no other font CDN. `gtag` (loaded at idle from `src/lib/externals.ts`) is intentional and stays.
- Do not split, reformat or reorder `Chat.tsx`, `Music.tsx`, `App.tsx`, `Profile.tsx`, `Settings.tsx` as a side effect. Touch only the lines the task needs.
- Comments explain *why* (the trap being avoided), never *what*. Do not delete an existing comment unless the code it describes is gone.
- Do not edit unless the task names them: `services/malq/src/providers/removed/`, `src/index.css`, `public/riptide-sw-router.js`, `public/sapphire-sw-router.js`, `public/elements/pfpdeco-still/`.
- Where a line differs by brand, the Cherri side stays byte for byte. `cherri_*` keys, `cherri:*` events and `__cherri*` globals are contracts with the server and saved data: never renamed, even in Fern code.

## Design: one file per site
Cherri and Fern are two looks over one codebase. What each site looks like, with its copy-these-exactly class strings, is in one file per site, and the rules that hold on both are in the sections after this one.
- Cherri: @docs/design-cherri.md
- Fern (the same tree built with `BRAND=fern`): @docs/design-fern.md

Read the file for the site you are changing before writing UI. Shared files are written to Cherri's file; Fern reaches them through its tokens, its radius remap and its recipes, so they are never restyled by hand for Fern. A change to one site's look goes in that site's file and its half of `src/lib/ui.ts`, and nowhere else: this file carries no recipe table, and `src/lib/ui.test.ts` fails if one comes back or if a design file and `ui.ts` disagree.

## UI rules (both sites)
There is no component library. Consistency comes from using each site's recipe strings verbatim. They are exported from `src/lib/ui.ts` (`BTN_PRIMARY`, `BTN_SECONDARY`, `INPUT`, `ERROR_BANNER` and so on, plus `btnDense()` and `btnCta()` for the other two button heights), which resolves to the right site's strings at build time: new code imports them instead of retyping.

Modals: backdrop `onClick` closes, panel `onClick={(e) => e.stopPropagation()}`, Escape closes, wrapped in `<AnimatePresence>` with `motion.div` `initial={{ opacity: 0, scale: 0.96 }}` `animate={{ opacity: 1, scale: 1 }}` `exit={{ opacity: 0, scale: 0.96 }}`. Use `z-[100]` only for a modal that opens on top of another modal.

Colors
- Only these tokens exist (defined in `src/App.css`): `--bg` `--bg-1` `--bg-2` `--bg-3` `--bg-4` `--text` `--text-muted` `--bright-text` `--border` `--border-2` `--border-3` `--border-4` `--accent` `--accent-2` `--accent-glow`. `--text-2` appears in `Assistant.tsx` but is undefined. Do not use it.
- Write them as `bg-(--bg-2)`. Never `bg-[var(--bg-2)]`, never a hex value, never `zinc-*` `gray-*` `slate-*` `neutral-*` `stone-*`.
- Surface ladder: page `--bg`, pane/modal `--bg-1`, card/input `--bg-2`, hover or nested `--bg-3`, pressed or nested hover `--bg-4`.
- Text ladder: headings and values `--bright-text`, body `--text`, labels/hints/timestamps `--text-muted`.
- Default border is `border-(--border-4)`. `--border-2` for a focused or selected outline. `--border` and `--border-3` are rare, do not reach for them.
- Text on a `bg-(--accent)` fill is `text-black`, always. `text-white` is invisible on the `mono` theme (accent `#e5e5e5`).
- Status colors are the only non-token colors: danger `rose-400` text / `rose-500` fill, success `emerald-400` / `emerald-500`, warning `amber-400` / `amber-500`. Never `red-*` `green-*` `yellow-*`.
- Adding a theme: a `[data-theme="x"]` block in `src/App.css` that sets `--bg-base` `--bg-1-base` .. `--bg-4-base` (the `-base` names, glass mode depends on it) plus the text/border/accent tokens, then add `x` to `ThemeId` and `THEMES` in `src/lib/settings.ts`.

Type, icons, motion
- Radius and text sizes are per site: see the design files.
- Font weights: `font-normal` `font-medium` `font-semibold` `font-bold` only. `font-light` `font-thin` `font-black` have no font file and render faux.
- Icons: `lucide-react` only, sized with the `size` prop, not `h-*`/`w-*`: `size={12}` beside `text-[10px]`/`text-[11px]`, `size={14}` beside `text-xs`, `size={16}` beside `text-sm` and in icon-only buttons.
- Icon-only buttons need both `aria-label="..."` and `title="..."`.
- Hover color changes use `transition-colors` with no duration class. Anything else that animates uses `motion/react`. Do not import `framer-motion` or `gsap`: neither is a dependency.
- Disabled is `disabled:opacity-50 disabled:pointer-events-none`. Not `opacity-30/40/60`.

Shared pieces
- Confirm / prompt / pick-one / several fields at once: `confirmDialog({ message, danger: true })`, `promptDialog(...)`, `choiceDialog(...)`, `formDialog(...)` from `src/lib/dialog.tsx`. Never `window.alert`, `window.confirm`, `window.prompt`, and never a hand-rolled confirm modal. Staff actions ask through `askAction` / `askBan` / `askTimeout` / `askRename` in `src/lib/modPrompts.ts`.
- Who is signed in: `getMe()` / `getModAccess()` / `getMyPermissions()` from `src/lib/me.ts` (one shared fetch per session for every open tab). Never fetch `/api/auth/me`, `/api/mod/access` or `/api/me/permissions` directly. Call `refreshMe()` after anything that changes what they return.
- Session token: `getSessionToken()` / `setSessionToken()` / `clearSessionToken()` / `authHeaders(json?)` from `src/lib/session.ts`. Never read or write the `session_token` key yourself. Dispatch the `cherri:session` window event after signing in or out; the shell listens for it.
- The notify socket: `subscribeNotify(...)` from `src/lib/notifyBus.ts`. One socket per tab is shared by the shell and every chat tab; never open `/api/notify/stream` yourself.
- A new internal page (`cherri://x`) is one entry in `src/lib/internalPages.ts` plus its component line in `App.tsx`. The sidebar, the Home drawer, the address-bar suggestions and the standalone route all come from that entry.
- A click-to-edit row with Save and Cancel is `InlineEditRow` (`src/components/InlineEditRow.tsx`). The finished profile card is `ProfileCardFace` (built on `src/components/ProfileCard.tsx`); banner, gradient and name-style CSS come from `bannerStyle()` / `cardBannerStyle()` / `parseCardGradient()` in `src/lib/cardSurface.ts` and `usernameStyleCss()` in `src/lib/equipped.ts`.
- Panels drawn on a profile card: `cardSurface(hasGradient)` / `cardSurfaceSunken(hasGradient)` from `src/lib/cardSurface.ts`, with `useCardHasGradient()`.
- Settings: `readSettings()` / `patchSettings({...})` / `onSettingsChange(fn)` from `src/lib/settings.ts`. Never `localStorage.getItem("cherri...")` directly.
- Permission gates in UI: `can(bits, PERMISSIONS.X)` from `src/lib/permissions.ts`. A new permission is added to both that file and `server/lib/permissions.ts` with the same bit.
- New CSS goes in `src/tailwind.src.css` (`@utility`, keyframes) or `src/App.css` (tokens, globals). No per-component `.css` files, no `style={{ color: ... }}` for anything a class can do.
- After adding or changing classes in any `.tsx`, run `bun run tw` and commit the regenerated `src/index.css` with the change. Never hand-edit it.

## Phones and touch
Desktop markup is the base; a phone is the same markup with additions. Checked at 375px with `test/perf-bench/phonesweep.ts` (clipped and invisible-but-tappable controls on every page) and `phonereach.ts` (tap-through flows). Both are local and gitignored, like the rest of that folder.
- Tailwind 4 emits every `hover:` and `group-hover:` rule inside `@media (hover: hover)`. A control that is only revealed on hover never shows on a phone, and an `opacity-0` one still takes taps. Give each one `touch:opacity-100` (or `touch:flex` beside `hidden group-hover:flex`). `touch:` is `@media (hover: none)`, defined in `src/tailwind.src.css`. Tooltips stay hidden.
- An action that exists only in `onContextMenu` also needs a visible button: iOS Safari sends no `contextmenu` on a long-press. Use a `hidden touch:flex` "more" button that opens the same `ContextMenu` at the button's `getBoundingClientRect()`.
- Phone layout is additive `max-sm:` classes. Do not rewrite a component mobile-first or drop a desktop class token: the harness selects on them (`div.w-10`, `div.w-96`, `div.inset-0.z-30`). Below `sm` the shell's sidebar is a bottom bar and the toolbar loses Forward, Split, Pop-out and Fullscreen.
- A fixed-width panel (`w-96`, `w-[360px]`) also carries `max-w-full`, or `max-w-[calc(100%-2rem)]` when its parent has no padding.
- Text fields are forced to 16px on coarse pointers by one rule in `src/App.css`, because iOS zooms the page on focus for anything smaller. Size the row around that; do not override it per field.
- Behaviour that has to differ on touch tests `window.matchMedia("(hover: none)").matches` inline: Enter sends on desktop and is the newline on touch (the send button sends), and a picker's search field does not `autoFocus` on touch.

## Shadow root and SVG build traps
The app mounts inside a closed shadow root (`src/main.tsx`) and is also shipped as a single SVG on a CDN at a deep path with a HashRouter.
- `createPortal(node, appRoot())` from `src/lib/app-root.ts`. Never `document.body` (outside the shadow root, unstyled).
- `deepActiveElement()` instead of `document.activeElement`. Refs instead of `document.querySelector` / `getElementById` (they cannot see app DOM).
- No ancestor-qualified CSS like `[data-theme="x"] .foo` or `[data-glass] .foo`: the attribute lives outside the shadow root and never matches. Drive it from an inherited custom property instead.
- No `backdrop-blur-*` on an element that contains a `fixed inset-0` modal: it re-anchors the modal to that element. Only top-level panes get blur, via the `.glass-pane` class.
- Files in `public/`: `assetUrl("elements/x.png")` from `src/lib/assetUrl.ts`. Never `"/elements/x.png"`.
- URL handed to another document (iframe `src`, `window.open`, about:blank cloak): `appUrl("/embed?" + launchQuery(url))` for routes (the launch key is `w`, built and read only through `launchQuery()` / `readLaunch()`), `absoluteAssetUrl(...)` for assets.
- Fonts and images referenced from CSS live in `src/assets/` so Vite hashes and rewrites them.
- API calls are `fetch("/api/...")` with a relative path. `src/main.tsx` rewrites the origin. Never hardcode a host or port. Uploaded media goes through `mediaUrl()`.
- In-app navigation is `<Link to>` / `navigate()`. Never `location.href = "/x"`.

## Performance traps (Chromebooks are the target)
See `docs/performance-2026-09-29.md` for the measurements behind these.
- Hidden shell tabs are `display:none` React roots on the same main thread, and keep running. State that changes several times a second (playback progress, timers) goes in a small store read by the leaf that draws it (`useSyncExternalStore`), never in App or page state.
- Chat message rows are `MessageRow` (`memo`). Anything a row shows must be one of its props (or a dep of the `messageRows` memo); handlers go through the stable `messageActions`. Reading Chat state straight inside row JSX renders stale. The member list is `MembersSidebar` / `MemberRow`, same rule.
- A setter fed from a socket or poll returns `prev` when nothing changed. A fresh array or object per event re-renders every reader.
- A poll or timer in a page stops while its tab is hidden: `useVisiblePoll` (`src/hooks/useVisiblePoll.ts`) or `pollWhileShown` (`src/lib/chatShownPoll.ts`). Chat holds stream frames while hidden and applies them on return (`src/lib/chatFrames.ts`).
- A broadcast that makes every client refetch is a stampede. Put what clients need in the frame (see `poll_update`), and when a refetch is unavoidable delay it by a random amount and keep one pending.
- The normal build runs every string and property name in app chunks through the obfuscator's decoder. Keep `splitStrings`, `stringArrayCallsTransform` and `stringArrayWrappersCount` off in `build/postbuild.mjs`. Put third-party code in its own `manualChunks` chunk whose name starts with a `SKIP_CHUNKS` prefix (`vendor-`).
- Every obfuscated chunk carries its own copy of the string decoder, so a small `src/lib` helper the entry imports costs a request and more boilerplate than code if it becomes its own chunk. Add it to the `app-shared` list in `vite.config.ts`, but only if everything it imports is on that list too. A `manualChunks` name must not contain a word from `FINGERPRINT_LITERALS` in `build/runtime-manifest.mjs`: postbuild scrubs it out of import paths without renaming the file (the build now stops on this).
- A change to `vite.config.ts` or `build/` is checked against every target, not only `bun run build`: also `bun run build:svg -- --profile same-origin`.
- A `backdrop-blur-*` (or a filter) on something drawn once per card or row is one compositor layer each, even at `opacity-0`, and anything that animates layout elsewhere (the sidebar, a tab opening, Fern's media pill) then rebuilds them all every frame. Apply it only while the thing shows: `group-hover:backdrop-blur-sm touch:backdrop-blur-sm`.
- A control whose `onChange` makes a page redraw a lot (a view switch over a big grid) shows its own new state at once and hands the change over in `startTransition`, as `ElasticSlider` does. Otherwise its own animation freezes for the length of the redraw.
- Third-party scripts and stylesheets load where they are used (`loadAssistantLibs()`), never in `index.html`.
- A layout or `import()` chosen by brand tests the build-time global `__FERN__` in that file, both sides lazy: `__FERN__ ? lazy(() => import("./v2/Shell")) : null`. A branch on a constant imported from `src/lib/brand.ts` is not folded away and ships both brands to both sites.
- Fern-only modules live in `src/v2/` under neutral file names (`Shell.tsx`, `TopBar.tsx`). Chunk names come from file names, and the build fails on an asset named after either site.

## Shipped bytes
A content filter reads the plain bytes the site serves. `build/flag-guard.mjs` fails every build (normal, Fern, SVG and the loader pack) on a denied token, a file or chunk name containing `setup`, `proxy` or `transport`, or a history call next to the `__cherriHs` marker. `bun run check:flags <dir>` runs it by hand. The token list, the reason for each, how to add one, and what it cannot see are in `docs/traffic-filters.md`. Fix a hit at its source; do not weaken a rule or allowlist without a reason in the file.

## Backend
- The live server is Fastify: `server/index.ts` + `server/routes/*.ts`. New endpoints go in `server/routes/<area>.ts` as `fastify.get("/api/...", async (req, reply) => {...})` inside the exported `<area>Routes(fastify)` function; a new file is registered with `fastify.register(<area>Routes)` in `server/index.ts`.
- The Hono port is parked on the `hono-port` branch (2026-10-10) and is not on `main`. Nothing mirrors it any more. Do not bring pieces of it back unless the task is the port.
- Handler skeleton, in this order:
  1. and 2. sign-in and permission: `const me = await requireActor(req, reply, { perm: PERMISSIONS.X }); if (!me) return;` from `server/lib/requireActor.ts` (`{ owner: true }` for owner-only, no options for any signed-in user). It sends `401 Unauthorized`, `403 Missing permission` or `403 Owner only` itself. Write the two checks by hand (`getUserFromAccessToken`, then `getEffectivePermissions` and `can`) only when the 403 needs its own wording or the handler uses the permission bits afterwards.
  3. acting on another user: `const access = await canModerateUser(me, targetId); if (!access.allowed) return reply.status(access.status).send({ error: access.error });`
  4. validate input: `String(x ?? "").trim()`, explicit max length constant exported from the file, reject with `400 { error: "..." }`
  5. do the work, then for any staff action `await writeAuditEvent({ type: "area.verb", actor: { id: me.id, username: me.username }, target: { label }, at: new Date().toISOString() })`, and `broadcast(...)` if clients need to see it live
  - `server/routes/polls.ts` is the reference implementation of all five steps (it writes steps 1 and 2 by hand).
- bun:sqlite is synchronous, so anything slow blocks every socket and timer in the process. Bulk writes over `messages` go in slices through `server/lib/messageBatches.ts`. `hashPassword()` and `verifyPassword()` are async: always `await` them (an un-awaited `verifyPassword()` is a truthy Promise and accepts any password; `server/routes/auth.test.ts` guards this). `LruCache` is user-keyed by default and is emptied by `invalidateUser()` / `invalidateAll()`; pass `keyedByUser = false` (fifth argument) for a cache that is not about a user.
- Every error body is `{ error: string }`. Never send a stack or a raw exception message. 5xx logging and alerting is already handled by `server/lib/errors.ts`.
- Schema change = two edits in one commit: the table in `server/data/schema.ts`; an idempotent statement in `runMigrations()` in `server/db/migrate.ts`. Pattern: check `PRAGMA table_info`, then `ALTER TABLE t ADD COLUMN c TYPE` inside a `try` that ignores `duplicate column`. `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` for new tables. It runs on every boot. No drizzle-kit migrations.
- Endpoint added or changed: update its section in `README.md` in the same commit. Env var added: add it to `.env.example` with a comment.
- Nothing secret in `backends.json` or any `VITE_*` variable. Both are baked into a public bundle.

## Check your work (before the commit)
- `bunx tsc --noEmit -p tsconfig.app.json` — `vite build` does not type-check. Unused locals and parameters are errors.
- `bun run lint`
- `bun test <path>` for the area touched. Tests are `bun:test`, colocated as `foo.test.ts` next to `foo.ts`. New or changed logic in `server/lib/` or `src/lib/` gets a test.
- UI change: start the `fullstack` launch config, open the page, and check it in the default `cherri` theme, in `light`, and in `mono`.
- If a check cannot run (for example no `node_modules`), say so in the final message. Do not claim it passed.
