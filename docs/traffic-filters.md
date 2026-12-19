# Traffic filters and the flag gate

A school or network content filter can block the site by reading what it serves: the HTML with its inline scripts, file names, the service worker, plain JavaScript and URL query keys. The flag gate keeps the tokens that have caused a block, or that the review named, out of those bytes. It does not decide what a filter does; it stops a known token coming back.

The rules live in `build/flag-guard.mjs`. The tests are in `build/flag-guard.test.ts`.

## Where it runs

- At the end of `build/postbuild.mjs`, on the directory it processed: `dist`, `dist-fern`, and the SVG build's chunks before the rebundle.
- At the end of `scripts/build-svg.ts`, on the tree that ships, after `index.svg` and the S3 `index.html` are written.
- At the end of `scripts/loader-pack.ts`, on the packed loader tree, when that tree is inside the repo.
- By hand: `bun run check:flags <dir>`. It exits 1 on any hit.

A hit fails the build. Each line names the file, the rule, the token and a little of the text around it.

## Rules

**DENY.** A token found, in any case, in the text of an `.html` `.js` `.mjs` `.css` `.json` `.svg` `.txt` or `.xml` file.

| Token | Why |
| --- | --- |
| `scramjet` | The proxy engine's name. Its mixed-case identifiers (`injectScramjet`, `ScramjetClient`) survive in unobfuscated vendor chunks unless `FINGERPRINT_LITERALS` scrubs them. |
| `luminsdk` | The Lumin games SDK's org and host. It was plain in `sw.js` and the SVG bundle until the SDK was removed. |
| `libcurl` | The proxy transport's name, which was also a picker label in the plain builds. |
| `r9x.in` | The rev.iq ad script's old host. The script is self-hosted now (`public/rq.js`), which names it only inside its base64 payload, and has to stay that way. |
| `rev.iq` | The Fern ad tag's vendor host, named in the review. |
| `fern-theme` | A Fern pattern named in the review. |
| `discord.gg/fern` | A Fern invite pattern named in the review. |
| `/cloaks/` | A tab-cloak path pattern named in the review. |
| `fern.best` | Fern's own domain. The wisp defaults in `src/lib/settings.ts` carried it in plain text until they were encoded. |

**ALLOWLIST.** A DENY hit that lies inside the allowlisted text is not reported. Every entry has a reason.

| Token | Text | Why |
| --- | --- | --- |
| `fern.best` | `admin@fern.best` | The contact address on Fern's Legal page. The portable build shows it to the user, so it is in the DOM either way, and it is not an endpoint. |

**NAME_RULES.** Any file or folder name matching `/setup|proxy|transport/i`. Chunk names come from file names and `manualChunks` names in `vite.config.ts`; rename the chunk, do not weaken the rule.

**PAIR_RULE.** `pushState` or `replaceState` within 300 characters of `__cherriHs` in any text file, and `History.prototype` anywhere in an `.html` or `.svg` document. The `<meta name="cherri-hs" content="__cherriHs">` marker in `index.html` is what `server/lib/linkAllow.ts` looks for, so it stays, and nothing that patches history may sit next to it.

## Adding a token

1. Add `{ token, reason }` to `DENY` in `build/flag-guard.mjs`.
2. Run the three builds: `bun run build`, `bun run build:fern`, and `bun run build:svg -- --profile same-origin`. The gate runs inside each one.
3. Fix each hit at its source. Delete the code, add the literal to `FINGERPRINT_LITERALS` in `build/runtime-manifest.mjs` if postbuild can rewrite it, encode it the way the wisp defaults are, or rename the chunk. Add to `ALLOWLIST` only for text the user sees anyway, with a reason.
4. Add a row to the table above.

Waiting for phase 2: `epoxy`, `riptide` and `sapphire`. Their chunk names are the library names, and renaming them couples to `SKIP_CHUNKS` in `build/postbuild.mjs`.

## What the gate does not cover

- **SNI, DNS or IP blocks.** A filter that blocks the host name or the address never reads the bytes, and no string change helps. The fix for that is a different domain or a bridge.
- **Runtime DOM writes.** Anything the page puts into the DOM after it starts (a script `src`, a link, text) is not in the files. The Fern ad script URL is one: it carries `fern.best` in its path, but only in the live page.
- **Obfuscated strings.** In the normal builds, app strings sit base64-encoded in the obfuscator's string array. The gate cannot see them, and neither can a filter that reads plain bytes. The SVG and S3 builds are not obfuscated, which is why they are the strictest target.
- **Ad hosts.** These are deliberately left as they are: no new obfuscation, and the reversed-base64 ad literal stays as written. The gate only makes sure their hosts never become plain text.
- **Files it does not read.** Binary files (`.wasm`, fonts, images), `.md` files and `_redirects`. Postbuild scrubs the proxy's wasm separately.

## Deliberately not in the gate

These came up in the sweep as false positives: `data-theme`, `?u=` inside minified third-party code, `sapphire` and `pokemon` in the JSON game lists, and `controller` in browser API names. The test in `build/flag-guard.test.ts` instead checks that no app code under `src/` builds a `/?u=` or `/embed?u=` link.
