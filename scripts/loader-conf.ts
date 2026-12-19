// The `loader` block of a backends.json profile, checked and filled in. Shared
// by the pack and sign steps so they cannot disagree about what a copy is told.
import { readFileSync } from "node:fs";

export type Sources = {
  /** `fresh` are the ones of `https` that follow the branch within minutes; a manifest check asks those first. */
  heads: { https: string[]; http: string[]; fresh: string[] };
  bases: { https: string[]; http: string[] };
  /** Where a page with no worker of its own can show the app from: hosts that hold the page and the worker. */
  homes: string[];
  wisp: string[];
};
export type LoaderConf = Sources & { worker: string; keys: string[] };

type Block = Partial<Omit<Sources, "heads">> & {
  heads?: { https: string[]; http: string[]; fresh?: string[] };
  worker?: string;
  keys?: string[];
  repo?: string;
  branch?: string;
  /** False leaves our own API out of the manifest sources (`releaseHeads`). */
  releaseApi?: boolean;
};
type Profile = { loader?: Block; api?: string; wisp?: string; pool?: { api?: string; wisp?: string }[] };

/**
 * Our own API's copy of the manifest (server/routes/release.ts), one per API
 * host of the profile. Asked first: it has a publish within seconds, where
 * every mirror lags by minutes to hours, and a copy reaches it wherever chat
 * works. What it hands out is checked like any other source's.
 */
export function releaseHeads(backend: Profile, repo: string): string[] {
  const apis = [backend.api, ...(backend.pool ?? []).map((p) => p.api)].filter((a): a is string => !!a && /^https:\/\//.test(a));
  return [...new Set(apis.map((a) => `${a.replace(/\/?$/, "/")}api/release/${repo}/`))];
}

const fail = (msg: string): never => {
  throw new Error(`loader: ${msg}`);
};

/**
 * Where a GitHub repo can be read from. Heads follow the branch and are asked
 * for the manifest; bases take a commit and are asked for files, so a file is
 * never a different build than the manifest that named it.
 *
 * jsDelivr's own hosts and the mirrors of them serve a commit's files well and
 * a branch badly: each of its servers keeps its own idea of where the branch
 * is for up to 12 hours, and a purge only changes which server's old tree is
 * handed out. That is so for `@main` and for the address with no version in
 * it alike; the second looked better for an hour and then went back two
 * builds. GitHub's own raw host and githack follow the branch within minutes,
 * so those two are `fresh`. githack is also the only one that answers plain
 * HTTP, which is all a wisp stream can carry without a TLS client:
 * raw.githack follows the branch, rawcdn.githack keeps a URL for good.
 *
 * The China mirrors are third parties and only ever a way to fetch bytes that
 * are checked against the signed manifest. They are not `homes`: a home's page
 * and worker are run as they come.
 */
function fromRepo(repo: string, branch: string): Omit<Sources, "wisp"> {
  const [official, ...spare] = ["cdn", "fastly", "gcore", "testingcf", "quantil", "originfastly"].map((h) => `https://${h}.jsdelivr.net/gh/${repo}@`);
  const mirrors = ["cdn.jsdmirror.com", "jsd.onmicrosoft.cn", "jsd.liiiu.cn"].map((h) => `https://${h}/gh/${repo}@`);
  const github = `https://raw.githubusercontent.com/${repo}/`;
  const fresh = [`${github}${branch}/`, `https://raw.githack.com/${repo}/${branch}/`];
  const lagging = [official, ...spare, ...mirrors].map((b) => `${b}${branch}/`);
  return {
    // Workers from before `fresh` existed ask every one of these at once.
    heads: { https: [...lagging, ...fresh], http: [`http://raw.githack.com/${repo}/${branch}/`], fresh },
    // Three unrelated providers first, so a network that has lost one of them
    // is not made to wait through its whole family.
    bases: {
      https: [`${official}{ref}/`, `https://rawcdn.githack.com/${repo}/{ref}/`, `${github}{ref}/`, ...[...spare, ...mirrors].map((b) => `${b}{ref}/`)],
      http: [`http://rawcdn.githack.com/${repo}/{ref}/`],
    },
    // The official link first (the one origin the API lets sign in), then
    // another provider before the rest of jsDelivr's family.
    homes: [`${official}${branch}/`, `https://raw.githack.com/${repo}/${branch}/`, ...spare.map((b) => `${b}${branch}/`)],
  };
}

export function loaderConf(configPath: string, profile: string): LoaderConf {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { backends?: Record<string, Profile> };
  const backend = config.backends?.[profile] ?? fail(`no profile "${profile}" in ${configPath}`);
  const block = backend.loader ?? fail(`profile "${profile}" has no loader block`);
  if (!/^[a-z0-9]+\.js$/.test(block.worker ?? "")) fail(`"worker" must be a plain lowercase file name ending in .js`);
  if (!Array.isArray(block.keys) || !block.keys.length) fail(`"keys" needs at least one public key (bun scripts/loader-key.ts makes one)`);
  if (block.repo && !/^[\w.-]+\/[\w.-]+$/.test(block.repo)) fail(`"repo" must be owner/name`);
  const derived = block.repo ? fromRepo(block.repo, block.branch ?? "main") : null;
  const given = block.heads ?? derived?.heads ?? fail(`give "repo", or "heads" and "bases"`);
  const ours = block.repo && block.releaseApi !== false ? releaseHeads(backend, block.repo) : [];
  const heads = {
    ...given,
    https: [...new Set([...given.https, ...ours])],
    fresh: [...new Set([...ours, ...(given.fresh ?? [])])],
  };
  const bases = block.bases ?? derived?.bases ?? fail(`give "repo", or "heads" and "bases"`);
  const homes = block.homes ?? derived?.homes ?? [];
  // The profile's own wisp servers are the ones the app will use anyway.
  const pooled = [backend.wisp, ...(backend.pool ?? []).map((p) => p.wisp)].filter((w): w is string => !!w);
  const wisp = [...new Set([...(block.wisp ?? []), ...pooled])];

  const local = (u: URL) => u.hostname === "localhost" || u.hostname === "127.0.0.1";
  const check = (name: string, list: string[], protocols: string[], needsRef: boolean) => {
    if (!Array.isArray(list)) fail(`"${name}" must be a list`);
    for (const entry of list) {
      if (/REPLACE-ME/.test(entry)) fail(`"${name}" still has a REPLACE-ME placeholder`);
      const u = new URL(entry.replace("{ref}", "x"));
      // Plain http and ws to this machine are what the simulator serves.
      if (!protocols.includes(u.protocol) && !local(u)) fail(`"${name}": ${entry} must be ${protocols.join(" or ")}`);
      if (!entry.endsWith("/")) fail(`"${name}": ${entry} must end with /`);
      if (needsRef !== entry.includes("{ref}")) fail(`"${name}": ${entry} ${needsRef ? "needs" : "must not have"} {ref}`);
    }
  };
  check("heads.https", heads.https, ["https:"], false);
  check("heads.http", heads.http, ["http:"], false);
  check("heads.fresh", heads.fresh, ["https:"], false);
  check("homes", homes, ["https:"], false);
  for (const head of heads.fresh) if (!heads.https.includes(head)) fail(`"heads.fresh": ${head} is not one of "heads.https"`);
  check("bases.https", bases.https, ["https:"], true);
  check("bases.http", bases.http, ["http:"], true);
  check("wisp", wisp, ["wss:"], false);
  if (!heads.https.length) fail(`"heads.https" is empty: there would be no official link`);
  return { worker: block.worker!, keys: block.keys!, heads, bases, homes, wisp };
}

export function arg(name: string, fallback = ""): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
