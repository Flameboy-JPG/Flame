import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { gunzipSync } from "node:zlib";
import { siteProof } from "./auth";
import { can, getEffectivePermissions, PERMISSIONS } from "./permissions";
import { ipMatchesRule } from "./request-ip";
import { readBodyAtMost } from "./readBodyAtMost";

/** Deliberately silent about jitsi: telling members which hosts slip through
 * the rule is how a no-links channel fills with lookalike hosts. */
export const LINKS_BLOCKED_ERROR = "Only links to this site are allowed in this channel";
export const LINKS_BLOCKED_HERE_ERROR = "Only links to this site are allowed here";
/** More distinct links than this in one message is blocked without fetching,
 * so one send can't fan out into dozens of outbound requests. */
export const MAX_FETCHED_LINKS = 5;

const FETCH_TIMEOUT_MS = 5_000;
// Every build's root document is ~10 KB; the app itself loads afterwards.
const MAX_DOC_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const PASS_TTL_MS = 6 * 60 * 60_000;
const FAIL_TTL_MS = 10 * 60_000;
const MAX_CACHE = 1000;

// Bare domains only count with a known TLD, so "node.js" and "e.g." stay text.
// The lookbehind keeps email addresses and the middle of a path out.
// The second line is hosts people actually slipped past the first (vtx.chat,
// bolt.new, *.cfd) plus cheap-domain TLDs; English words like "is", "in",
// "so", "it" stay out because "lol.so" is how some people type.
const TLDS =
  "com|net|org|io|app|dev|xyz|me|co|gg|lol|rip|site|online|top|us|uk|ca|info|link|live|sh|cc|tv|ly|to|ai|club|fun|store|shop|tech|space|cloud|pro|biz|ru|de|" +
  "chat|new|baby|cfd|cyou|gq|tk|ml|cf|ga|pw|vip|icu|sbs|click|lat|quest|monster|buzz|rest|bar|page|win|bid|wtf|world|today|network|digital|games|email|blog|host|website|works|run|uno|mobi|asia|social|tools|codes|fyi|tips|moe|zip|mov|ninja|rocks|wiki|studio|news|zone|land|cafe|sex|porn|xxx|tube|best|one|ink|pics|cam|nl|fr|eu|es|pl|br|jp|kr|se|fi|ch|cz|gr|hu|ie|pt|ro|nz|za|mx|ar|cl|ph|sg|vn|tw|hk|tr|ua|su|ws|nu|fm|gl|gd|vc|li|gs|sx|sk|lt|lv|ee|hr|rs|bg|kz|by|dk";
// "site . com" and "site. com" were the main way round the rule. Only TLDs
// that never start a sentence count when spaced, or "gg. me too" would block.
const SPACED_TLDS = "com|net|org|xyz|dev|io|cfd|cyou|ru";
const LINK_RE = new RegExp(
  [
    // Scheme with spaces wedged in: "htt ps ://", "https : //".
    `h\\s*t\\s*t\\s*p\\s*s?\\s*:\\s*\\/\\s*\\/\\s*\\S+`,
    `www\\.\\S+`,
    `(?<![@\\w./-])(?:[a-z0-9-]+\\.)+(?:${TLDS})\\b(?:\\/\\S*)?`,
    `(?<![@\\w./-])(?:[a-z0-9-]+\\s*\\.\\s*)+(?:${SPACED_TLDS})\\b(?:\\s*\\/\\S*)?`,
  ].join("|"),
  "gi",
);

const BLOCKED_RANGES = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/3",
  "::/128",
  "::1/128",
  // new URL() writes [::ffff:127.0.0.1] as [::ffff:7f00:1], which the v4
  // ranges above never see.
  "::ffff:0:0/96",
  "64:ff9b::/96",
  "fc00::/7",
  "fe80::/10",
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export function asLink(target: string): string {
  return /^https?:\/\//i.test(target) ? target : `https://${target}`;
}

/** `text` with every link extractLinks() would return taken out. */
export function stripLinks(text: string): string {
  return text.replace(LINK_RE, " ");
}

export function extractLinks(text: string): string[] {
  // Spaces are dropped so a spaced-out cherri link still fetches and passes.
  return (text.match(LINK_RE) ?? []).map((raw) =>
    asLink(raw.replace(/\s+/g, "").replace(/[).,!?'"]+$/, "")),
  );
}

/** The URL a `/check [filter] <url>` command names, or null for any other
 * text. Made into a link so a bare target with a TLD the bare-domain match
 * doesn't know ("foo.gq") is still tested. Mirrors the client's parsing. */
export function checkCommandLink(content: string): string | null {
  const m = /^\/check\s+(?:\S+\s+)?(\S+\.\S+)$/i.exec(content.trim());
  return m ? asLink(m[1]) : null;
}

export function isJitsiHost(host: string): boolean {
  const h = host.toLowerCase();
  return h.includes("jitsi") || h === "jit.si" || h.endsWith(".jit.si");
}

// ponytail: public fingerprint, so anyone can paste these two strings into a
// page to get it through. Upgrade to a per-build HMAC'd <meta name="generator">
// if that starts happening.
// Fern's build keeps the __cherriHs marker and only changes the <title>.
export function isCherriDocument(text: string): boolean {
  // "Dashboard | Coursera" is what a Cherri build is titled since the cloak
  // preset became its default; older builds and mirrors still say cherri.
  return (
    text.includes("__cherriHs") &&
    /<title>\s*(?:cherri|fern|Dashboard \| Coursera)\s*<\/title>/i.test(text)
  );
}

export function isBlockedIp(ip: string): boolean {
  return isIP(ip) === 0 || BLOCKED_RANGES.some((range) => ipMatchesRule(ip, range));
}

/** Hosts of the links in `text` that are neither jitsi nor a cherri build;
 * empty when the text may be posted. Jitsi hosts never appear here, so staff
 * notices built from it can't leak the exemption either. */
export async function blockedLinkHosts(text: string): Promise<string[]> {
  const toFetch = new Map<string, string>();
  const bad = new Set<string>();
  for (const link of extractLinks(text)) {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      bad.add(link);
      continue;
    }
    if (isJitsiHost(url.hostname)) continue;
    url.hash = "";
    toFetch.set(url.href, url.hostname);
  }
  if (toFetch.size > MAX_FETCHED_LINKS) return [...new Set([...bad, ...toFetch.values()])];
  const hrefs = [...toFetch.keys()];
  const results = await Promise.all(hrefs.map(cachedIsCherri));
  hrefs.forEach((href, i) => {
    if (!results[i]) bad.add(toFetch.get(href)!);
  });
  return [...bad];
}

/** The channel rule for text that has no channel but is read by everyone: a
 * bio, a display name, a public playlist's name. Without it those are where
 * a link refused in chat gets posted instead. Whoever can lift the rule on a
 * channel is exempt, as they are when posting; that lookup only runs on a hit. */
export async function linkBlockedOutsideChat(user: { id: string }, text: string): Promise<boolean> {
  if (!(await blockedLinkHosts(text)).length) return false;
  return !can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS);
}

export const LINKS_BY_DM_ERROR =
  "Links aren't handed out in DMs. A link to this site can be posted right here.";
/** How far from the DM word a link word still counts as the same thought. */
export const DM_LINK_REACH = 40;

// "pm" after a digit is a time. The negation guard lets someone state the
// rule ("don't dm links", "no dming links here") without tripping it.
const DM_WORD_RE =
  /(?<!\b(?:don'?t|do not|can'?t|cannot|no|not|never|stop)\s+(?:\w+\s+)?)(?:(?<!\d\s?)\b(?:dm|pm)(?:s|'?e?d|ing)?\b|\binbox\b|\b(?:message|msg)\s+(?:me|you|u)\b)/g;
const LINK_WORD_RE = /\b(?:links?|urls?)\b/;

/**
 * Whether `text` arranges to pass a link by DM, which is the way round the
 * rule now that it covers every channel: "dm me for the link", or "can dm
 * it" under someone's "when is the link?". It takes both halves, a DM word
 * and a link word, so "dm me" and "link?" on their own stay ordinary chat.
 * `repliedTo` is only called when the text has the DM half.
 *
 * ponytail: plain words only. "check ur messages" or "d.m" gets past it; add
 * normalizeForScreening and more phrasings when the Filter tab shows them.
 */
export function offersLinkByDm(text: string, repliedTo: () => string = () => ""): boolean {
  const t = text.toLowerCase().replace(/[’`]/g, "'");
  const hits = [...t.matchAll(DM_WORD_RE)];
  if (!hits.length) return false;
  if (
    hits.some((m) =>
      LINK_WORD_RE.test(t.slice(Math.max(0, m.index - DM_LINK_REACH), m.index + m[0].length + DM_LINK_REACH)),
    )
  )
    return true;
  return LINK_WORD_RE.test(repliedTo().toLowerCase());
}

// Holding the promise also folds a burst of sends of the same link into one fetch.
const cache = new Map<string, { expires: number; ok: Promise<boolean> }>();

function cachedIsCherri(href: string): Promise<boolean> {
  const now = Date.now();
  const hit = cache.get(href);
  if (hit && hit.expires > now) return hit.ok;
  cache.delete(href);
  const entry = { expires: now + FAIL_TTL_MS, ok: isCherriUrl(href) };
  void entry.ok.then((ok) => {
    if (ok) entry.expires = Date.now() + PASS_TTL_MS;
  });
  cache.set(href, entry);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  return entry.ok;
}

// ponytail: fetch() resolves the host again, so DNS rebinding can get past
// this check. Accepted because only a yes/no ever leaves the server; pin the
// resolved address if the body is ever returned to anyone.
async function isPublicHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  return addrs.length > 0 && !addrs.some(isBlockedIp);
}

async function isCherriUrl(href: string): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let url = new URL(href);
    // Redirects are followed by hand so every hop gets the same address check.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.protocol !== "http:" && url.protocol !== "https:") return false;
      if (!(await isPublicHost(url.hostname))) return false;
      const res = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { "User-Agent": UA, Accept: "text/html,image/svg+xml,*/*;q=0.8" },
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => {});
        url = new URL(location, url);
        continue;
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        return false;
      }
      const body = await readBodyAtMost(res.body, MAX_DOC_BYTES);
      if (!body) return false;
      // The S3 build stores index.html gzipped; a bucket that drops the
      // Content-Encoding header hands back the raw gzip bytes. The output cap
      // stops a small gzip bomb from inflating into hundreds of MB.
      const doc =
        body[0] === 0x1f && body[1] === 0x8b
          ? gunzipSync(body, { maxOutputLength: MAX_DOC_BYTES * 4 })
          : body;
      return isCherriDocument(doc.toString("utf8")) || (await answersAsBackend(url, signal));
    }
    return false;
  } catch {
    return false;
  }
}

export const SITE_PROOF_NONCE = /^[0-9a-f]{32}$/;

// A domain of the site itself serves the edge gate's page to any visitor
// without its cookie, this fetch included, so the document read above never
// sees a build there and the rule refused the site's own links. Such a domain
// fronts this backend, though, and only this backend can sign a fresh nonce.
// ponytail: a host that relays this one path here would pass too; no easier
// than pasting the two markers into a page, which always passed.
async function answersAsBackend(page: URL, signal: AbortSignal): Promise<boolean> {
  const nonce = randomBytes(16).toString("hex");
  const res = await fetch(new URL(`/api/site/proof?n=${nonce}`, page.origin), {
    redirect: "manual",
    signal,
    headers: { "User-Agent": UA },
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    return false;
  }
  const answer = await readBodyAtMost(res.body, 128);
  const want = Buffer.from(siteProof(nonce));
  return !!answer && answer.length === want.length && timingSafeEqual(answer, want);
}
