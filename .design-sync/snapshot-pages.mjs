// Photographs each site's whole home screen (shell and new tab) as flat HTML:
// the DOM the real build renders, with nothing redrawn by hand. Claude Design
// gets it as a page it can edit directly; the components in kit.tsx are sealed.
//
// Run by hand when a shell or a homepage changes (it needs two site builds and
// a browser, so it is not part of every sync):
//
//   VITE_OUT_DIR=/tmp/site-cherri bunx vite build
//   BRAND=fern VITE_OUT_DIR=/tmp/site-fern bunx vite build
//   node .design-sync/snapshot-pages.mjs --cherri /tmp/site-cherri --fern /tmp/site-fern
//
// Writes .design-sync/pages/<site>-home.html (committed) and a reference
// screenshot of the live build beside the cache (.design-sync/.cache/pages/).
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "../.ds-sync/node_modules/playwright/index.mjs";

const VIEWPORT = { width: 1440, height: 900 };
// The home's online chip asks the server; with none it reads "Checking who's
// online..." for ever. A stand-in number, so the chip is drawn as visitors see it.
const ONLINE = 128;
const SITES = { cherri: "cherri", fern: "mint" };

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? null : process.argv[i + 1];
};

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2",
  ".wasm": "application/wasm", ".ico": "image/x-icon", ".jpg": "image/jpeg",
};

function serve(dir) {
  const srv = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split("?")[0]);
    if (path.startsWith("/api/")) {
      const body = path === "/api/presence/count" ? { count: ONLINE } : { error: "Unauthorized" };
      res.writeHead(path === "/api/presence/count" ? 200 : 401, { "content-type": "application/json" });
      return res.end(JSON.stringify(body));
    }
    let file = join(dir, path);
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(dir, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

// Runs in the page. Serialises what is on screen: display:none subtrees (hidden
// tabs, phone-only markup) are left out, a canvas becomes a picture of itself,
// and every link goes nowhere.
function serialise() {
  const host = document.getElementById("root");
  const root = host.shadowRoot ?? host;
  const VOID = new Set(["img", "input", "br", "hr", "path", "circle", "rect", "line", "polyline", "polygon", "ellipse"]);
  const KEEP = /^(class|style|role|title|placeholder|type|value|alt|width|height|viewBox|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|d|cx|cy|r|rx|ry|x|y|x1|y1|x2|y2|points|xmlns|disabled|aria-[a-z]+|data-tip|draggable|for|name|src|href|transform)$/;
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const att = (s) => esc(s).replace(/"/g, "&quot;");
  const images = [];

  const walk = (node, depth) => {
    const pad = "  ".repeat(depth);
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent.replace(/\s+/g, " ");
      return text.trim() ? pad + esc(text.trim()) + "\n" : "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = node.localName;
    if (tag === "style" || tag === "link" || tag === "script" || tag === "iframe" || tag === "noscript") return "";
    const svg = node instanceof SVGElement;
    if (!svg && getComputedStyle(node).display === "none") return "";

    // The marquee is 46 cards (23 quotes, twice). Marked so the readable copy of
    // the page can name the part instead of repeating them all.
    if (node.classList.contains("rfm-marquee-container") && !node.classList.contains("rfm-marked")) {
      node.classList.add("rfm-marked");
      const pad2 = "  ".repeat(depth);
      const inner = walk(node, depth);
      node.classList.remove("rfm-marked");
      return `${pad2}<!-- part:Testimonials -->\n${inner}${pad2}<!-- /part:Testimonials -->\n`;
    }

    if (tag === "canvas") {
      let src = "";
      try { src = node.toDataURL("image/png"); } catch { /* tainted */ }
      return `${pad}<img data-canvas="${att(node.className)}" class="${att(node.className)}" alt="" src="${src}">\n`;
    }

    let attrs = "";
    for (const a of node.attributes) {
      if (!KEEP.test(a.name)) continue;
      let value = a.name === "class" ? a.value.replace(/\s*rfm-marked/, "") : a.value;
      if (a.name === "href" && tag === "a") value = "#";
      if (a.name === "src" && tag === "img") { images.push(node.currentSrc || node.src); value = node.currentSrc || node.src; }
      attrs += ` ${a.name}="${att(value)}"`;
    }
    // Inside an <svg> nothing is void to the HTML parser: an unclosed <path>
    // swallows the shapes after it, and only the first one of an icon draws.
    if (svg && !node.childNodes.length) return `${pad}<${tag}${attrs} />\n`;
    if (VOID.has(tag) && !node.childNodes.length) return `${pad}<${tag}${attrs}>\n`;
    let inner = "";
    for (const child of node.childNodes) inner += walk(child, depth + 1);
    return inner ? `${pad}<${tag}${attrs}>\n${inner}${pad}</${tag}>\n` : `${pad}<${tag}${attrs}></${tag}>\n`;
  };

  let html = "";
  for (const child of root.childNodes) html += walk(child, 1);
  // The custom properties the app writes on <html> and on its host: the radius
  // remap, the font, a derived theme.
  const vars = [document.documentElement.style.cssText, host.style.cssText]
    .join(";").split(";").map((s) => s.trim()).filter((s) => s.startsWith("--"));
  return { html, vars, images, font: getComputedStyle(document.body).fontFamily };
}

async function snapshot(site, dir) {
  const srv = await serve(dir);
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEWPORT, serviceWorkers: "block" });
  // The app's root is a closed shadow tree, which nothing outside can read.
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { return attach.call(this, { ...init, mode: "open" }); };
    localStorage.setItem("cherri_onboarded", "1");
  });
  const bodies = new Map();
  // Fonts and shortcut favicons are the only outside hosts the picture needs.
  await context.route("**/*", (route) => {
    const url = route.request().url();
    const ok = url.startsWith(origin) || /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|www\.google\.com\/s2\/favicons|t\d\.gstatic\.com\/faviconV2)/.test(url);
    return ok ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.on("response", async (res) => {
    if (res.request().resourceType() !== "image") return;
    try {
      const body = { type: res.headers()["content-type"] ?? "image/png", data: await res.body() };
      // The favicon service answers with a redirect: file the picture under
      // every address on the way, the one in the markup included.
      for (let req = res.request(); req; req = req.redirectedFrom()) bodies.set(req.url(), body);
    } catch { /* aborted, or a redirect, which has no body */ }
  });
  await page.goto(origin + "/", { waitUntil: "load" });
  await page.waitForFunction(() => {
    const host = document.getElementById("root");
    return (host?.shadowRoot ?? host)?.querySelector(".home-wordmark, .home-wordmark-script");
  }, null, { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  // Lazy pictures the marquee keeps clipped never start loading by themselves.
  await page.evaluate(async () => {
    const host = document.getElementById("root");
    const imgs = [...(host.shadowRoot ?? host).querySelectorAll("img")];
    for (const img of imgs) img.loading = "eager";
    const settled = Promise.all(imgs.map((img) => img.complete || new Promise((ok) => { img.onload = img.onerror = ok; })));
    await Promise.race([settled, new Promise((ok) => setTimeout(ok, 8000))]);
  });
  await page.waitForTimeout(2500);

  mkdirSync(".design-sync/.cache/pages", { recursive: true });
  await page.screenshot({ path: `.design-sync/.cache/pages/${site}-home.live.png` });
  const shot = await page.evaluate(serialise);
  await browser.close();
  srv.close();

  let html = shot.html;
  for (const url of new Set(shot.images)) {
    const body = bodies.get(url);
    // An image that did not load keeps its address, and shows as it does off the site: broken.
    if (body) html = html.split(`src="${url.replace(/&/g, "&amp;")}"`).join(`src="data:${body.type.split(";")[0]};base64,${body.data.toString("base64")}"`);
    else html = html.split(origin).join("");
  }
  const style = [
    "position:relative", `width:${VIEWPORT.width}px`, `height:${VIEWPORT.height}px`, "overflow:hidden", "contain:layout",
    "background:var(--bg)", "color:var(--text)", `font-family:${shot.font}`, ...shot.vars,
  ].join(";").replace(/"/g, "'");
  const out =
    `<!-- ${site}'s home screen at ${VIEWPORT.width}x${VIEWPORT.height}, as its build renders it. Written by .design-sync/snapshot-pages.mjs: do not edit by hand. -->\n` +
    `<div data-theme="${SITES[site]}" data-site="${site}" style="${style}">\n${html}</div>\n`;
  mkdirSync(".design-sync/pages", { recursive: true });
  writeFileSync(`.design-sync/pages/${site}-home.html`, out);
  console.log(`${site}: ${(out.length / 1024).toFixed(0)} KB, ${shot.images.length} image(s), vars: ${shot.vars.length}`);
}

for (const site of Object.keys(SITES)) {
  const dir = arg(site);
  if (dir) await snapshot(site, dir);
}
