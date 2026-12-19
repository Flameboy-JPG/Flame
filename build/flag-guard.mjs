// What a content filter that reads plain bytes would block on, checked against
// a finished build tree. It cannot see strings inside the obfuscator's base64
// array or anything the page writes into the DOM at runtime, and is not meant
// to: docs/traffic-filters.md says what is out of its reach and how to add a
// token. Plain node ESM, because postbuild runs under node and the SVG build
// and the tests under bun.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const DENY = [
  { token: "scramjet", reason: "the proxy engine's name; its mixed-case identifiers survive in unobfuscated vendor chunks" },
  { token: "luminsdk", reason: "the Lumin games SDK's org and host, plain in sw.js and the SVG bundle until the SDK was removed" },
  { token: "libcurl", reason: "the proxy transport's name, also a picker label in plain builds" },
  { token: "r9x.in", reason: "the rev.iq ad script's old host; the self-hosted copy (public/rq.js) names it only inside its base64 payload" },
  { token: "rev.iq", reason: "the Fern ad tag's vendor host, named in the review" },
  { token: "fern-theme", reason: "a Fern pattern named in the review" },
  { token: "discord.gg/fern", reason: "a Fern invite pattern named in the review" },
  { token: "/cloaks/", reason: "a tab-cloak path pattern named in the review" },
  { token: "fern.best", reason: "Fern's own domain; the wisp defaults used to carry it in plain text" },
];

// A hit on `token` that lies inside an occurrence of `match` is not reported.
export const ALLOWLIST = [
  {
    token: "fern.best",
    match: "admin@fern.best",
    reason: "Fern Legal page contact address, shown to the user in the Fern portable build; not an endpoint",
  },
];

export const NAME_RULES = [/setup|proxy|transport/i];

const PAIR_WINDOW = 300;
const PAIR_MARKER = "__cherriHs";
const PAIR_CALLS = /pushState|replaceState/;
const TEXT_FILE = /\.(html|js|mjs|css|json|svg|txt|xml)$/i;
// index.svg is the same document as index.html where a CDN serves .html as
// text, so an inline script there counts as one in an HTML file.
const DOCUMENT = /\.(html|svg)$/i;

const context = (text, at, len) =>
  text.slice(Math.max(0, at - 40), at + len + 40).replace(/\s+/g, " ");

function indexesOf(haystack, needle) {
  const out = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

export function scanName(name) {
  return NAME_RULES.filter((re) => re.test(name)).map((re) => ({ rule: "NAME_RULES", token: String(re), context: name }));
}

export function scanText(name, text) {
  const hits = [];
  const lower = text.toLowerCase();
  for (const { token } of DENY) {
    let hay = lower;
    // Same length, so an index into the masked copy is an index into `text`.
    for (const allow of ALLOWLIST) {
      if (allow.token === token) hay = hay.split(allow.match.toLowerCase()).join(" ".repeat(allow.match.length));
    }
    for (const at of indexesOf(hay, token.toLowerCase())) {
      hits.push({ rule: "DENY", token, context: context(text, at, token.length) });
    }
  }
  for (const at of indexesOf(text, PAIR_MARKER)) {
    const near = text.slice(Math.max(0, at - PAIR_WINDOW), at + PAIR_MARKER.length + PAIR_WINDOW);
    const call = PAIR_CALLS.exec(near);
    if (call) hits.push({ rule: "PAIR_RULE", token: `${call[0]} near ${PAIR_MARKER}`, context: context(text, at, PAIR_MARKER.length) });
  }
  if (DOCUMENT.test(name)) {
    for (const at of indexesOf(text, "History.prototype")) {
      hits.push({ rule: "PAIR_RULE", token: "History.prototype in a document", context: context(text, at, 17) });
    }
  }
  return hits;
}

export function scanDir(dir) {
  const hits = [];
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      const file = relative(dir, full);
      for (const hit of scanName(entry.name)) hits.push({ file, ...hit });
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && TEXT_FILE.test(entry.name)) {
        for (const hit of scanText(entry.name, readFileSync(full, "utf8"))) hits.push({ file, ...hit });
      }
    }
  };
  walk(dir);
  return hits;
}

// Prints every hit and returns how many there were, so a build can stop on it.
export function checkFlags(dir, label = "flag-guard") {
  const hits = scanDir(dir);
  for (const h of hits) console.error(`[${label}] ${h.file}  ${h.rule}  ${h.token}  …${h.context}…`);
  if (hits.length) {
    console.error(`[${label}] ${hits.length} hit(s) in ${dir}. See docs/traffic-filters.md before allowlisting anything.`);
  } else {
    console.log(`[${label}] ${dir}: clean`);
  }
  return hits.length;
}
