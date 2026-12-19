import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The latest signed loader manifest (m.json) of each mirror repo, served from
 * our own API so a copy learns about a publish in seconds.
 *
 * Every other place a copy can read m.json lags: jsDelivr follows a branch
 * hours late whatever is purged, GitHub's raw host caches for 5 minutes, and
 * githack's first answer after a publish can be the old one. Our API is
 * reachable wherever chat is, and only we decide its caching.
 *
 * Nothing here is trusted on its way in. A manifest is taken only when one of
 * the repo's release keys signed it and its sequence is higher than the one
 * held, so the endpoint that accepts one needs no secret: the deploy script
 * hands each publish over, and anyone else can only hand over a real, newer
 * publish. GitHub is also polled, for a deploy whose hand-over failed.
 */

export type ReleaseRepo = { repo: string; branch: string; keys: string[] };
type Held = { text: string; seq: number };

const KEY = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIG = { name: "ECDSA", hash: "SHA-256" } as const;
/** m.json is about 45 KB; anything near this is not one. */
export const RELEASE_MAX_BYTES = 512 * 1024;
const POLL_TOKEN_MS = 30_000;
const POLL_ANON_MS = 5 * 60_000;

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** The same check the loader worker makes (build/loader/manifest.mjs `verify`). */
async function signedBy(bytes: Uint8Array<ArrayBuffer>, signature: string, keys: string[]): Promise<boolean> {
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = fromBase64(signature.trim());
  } catch {
    return false;
  }
  for (const k of keys) {
    try {
      const key = await crypto.subtle.importKey("raw", fromBase64(k), KEY, false, ["verify"]);
      if (await crypto.subtle.verify(SIG, key, sig, bytes)) return true;
    } catch {
      // one unreadable key does not void the others
    }
  }
  return false;
}

/** The sequence of a genuine m.json for these keys, or null. */
export async function verifiedSeq(text: string, keys: string[]): Promise<number | null> {
  if (typeof text !== "string" || text.length > RELEASE_MAX_BYTES) return null;
  let outer: { s?: unknown; m?: unknown };
  try {
    outer = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof outer?.s !== "string" || typeof outer?.m !== "string") return null;
  if (!(await signedBy(new TextEncoder().encode(outer.m), outer.s, keys))) return null;
  try {
    const seq = (JSON.parse(outer.m) as { seq?: unknown }).seq;
    return Number.isSafeInteger(seq) && (seq as number) > 0 ? (seq as number) : null;
  } catch {
    return null;
  }
}

/** Every loader repo in backends.json, with the keys its copies trust. */
export function releaseReposFrom(configPath: string): ReleaseRepo[] {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      backends?: Record<string, { loader?: { repo?: string; branch?: string; keys?: string[] } }>;
    };
    const out = new Map<string, ReleaseRepo>();
    for (const p of Object.values(config.backends ?? {})) {
      const l = p.loader;
      if (!l?.repo || !/^[\w.-]+\/[\w.-]+$/.test(l.repo) || !Array.isArray(l.keys) || !l.keys.length) continue;
      const prev = out.get(l.repo);
      out.set(l.repo, { repo: l.repo, branch: l.branch ?? "main", keys: [...new Set([...(prev?.keys ?? []), ...l.keys])] });
    }
    return [...out.values()];
  } catch {
    return [];
  }
}

export function createReleaseStore(opts: {
  repos: ReleaseRepo[];
  dir?: string;
  onNew?: (repo: string, seq: number) => void;
}) {
  const held = new Map<string, Held>();
  const byName = new Map(opts.repos.map((r) => [r.repo, r]));
  const fileOf = (repo: string) => (opts.dir ? join(opts.dir, `release-${repo.replace("/", "__")}.json`) : null);

  for (const r of opts.repos) {
    const file = fileOf(r.repo);
    if (!file) continue;
    try {
      const text = readFileSync(file, "utf8");
      // Checked again: the file is only a cache of what was verified.
      void verifiedSeq(text, r.keys).then((seq) => {
        if (seq && seq > (held.get(r.repo)?.seq ?? 0)) held.set(r.repo, { text, seq });
      });
    } catch {
      // nothing saved yet
    }
  }

  return {
    has: (repo: string) => byName.has(repo),
    get: (repo: string): Held | null => held.get(repo) ?? null,
    /** "new" when taken, "old" when not newer than what is held, "bad" when not genuine. */
    async offer(repo: string, text: string): Promise<"new" | "old" | "bad"> {
      const r = byName.get(repo);
      if (!r) return "bad";
      const seq = await verifiedSeq(text, r.keys);
      if (!seq) return "bad";
      if (seq <= (held.get(repo)?.seq ?? 0)) return "old";
      held.set(repo, { text, seq });
      const file = fileOf(repo);
      if (file) {
        try {
          mkdirSync(opts.dir!, { recursive: true });
          writeFileSync(file, text);
        } catch {
          // serving from memory still works
        }
      }
      opts.onNew?.(repo, seq);
      return "new";
    },
  };
}

export type ReleaseStore = ReturnType<typeof createReleaseStore>;

/**
 * Reads each repo's m.json from GitHub's API, which unlike the raw host is not
 * cached. Without a token GitHub allows 60 calls an hour per IP, so the
 * interval stretches to keep well under that.
 */
export function pollGithub(store: ReleaseStore, repos: ReleaseRepo[], token = process.env.GITHUB_TOKEN?.trim()) {
  const every = token ? POLL_TOKEN_MS : POLL_ANON_MS;
  const once = async () => {
    for (const r of repos) {
      try {
        const res = await fetch(`https://api.github.com/repos/${r.repo}/contents/m.json?ref=${encodeURIComponent(r.branch)}`, {
          headers: { accept: "application/vnd.github.raw", "user-agent": "release-watch", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) await store.offer(r.repo, await res.text());
      } catch {
        // the next round tries again
      }
    }
  };
  void once();
  const timer = setInterval(once, every);
  timer.unref?.();
  return () => clearInterval(timer);
}
