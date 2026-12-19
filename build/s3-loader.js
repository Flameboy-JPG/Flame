// Inlined into the portable index.html by scripts/build-svg.ts, with __CONF__
// replaced by:
//   { cdn, mirrors, probe, latest, stamp, wait, ttl, css: [[path, sri]], js: [[path, sri]] }
//
// The page lives in an S3 bucket, where every GET and every byte is billed and
// nothing is compressed for us. So the heavy files (stylesheet, vendor
// scripts, the app bundle, fonts, decoration images) come from a free mirror
// of the same tree, and the bucket copy is only the last resort.
//
// `cdn` is the mirror deploy-svg.sh pushes to (deploy-s3.ts pins it to the
// pushed commit). `mirrors` are other free hosts serving that same commit,
// with "{ref}" standing for whatever ref `cdn` names: school filters that
// block cdn.jsdelivr.net often leave jsDelivr's other hostnames, githack or
// statically alone, and every visitor they let through is ~2.4 MB the bucket
// does not send. Integrity hashes make every one of them as safe as the bucket.
//
// Everything is document-relative, never root-absolute, so the same file works
// under every S3 URL shape: virtual-hosted (bucket.s3.amazonaws.com/index.html),
// path-style (s3.amazonaws.com/bucket/index.html), regional/dualstack hosts,
// the website endpoint, and any key prefix.
(function (conf) {
  var KEY = "cherri_cdn_down";
  var doc = document;
  var ref = (conf.cdn.match(/@([^/]+)\/$/) || [])[1] || "";
  var bases = conf.cdn
    ? [conf.cdn].concat(
        conf.mirrors.map(function (m) {
          return m.replace("{ref}", ref);
        }),
      )
    : [];
  // Mirrors that answered this page's probe, best first. "" (a bare relative
  // URL, i.e. the bucket) is always the last.
  var usable = [""];
  var cdn = "";

  // Only UNREACHABLE mirrors are remembered, never a reachable one. A laptop
  // that probed fine at home must not trust that verdict behind a school
  // filter, where a mirror black-holes and a script tag would hang for
  // minutes. Stored as { at, down: [index into bases] }; the service worker
  // reads the same verdict from Cache Storage (build/s3-sw.js).
  function verdict() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      if (v && v.down && Date.now() - v.at < conf.ttl) return v;
    } catch (e) {}
    return { at: Date.now(), down: [] };
  }
  function remember(base) {
    var i = bases.indexOf(base);
    if (i < 0) return;
    var v = verdict();
    if (v.down.indexOf(i) < 0) v.down.push(i);
    var json = JSON.stringify(v);
    try {
      localStorage.setItem(KEY, json);
    } catch (e) {}
    try {
      caches.open("cherri-shell").then(function (c) {
        return c.put(new URL("cdn-down", location.href).href, new Response(json));
      });
    } catch (e) {}
  }

  // One bad file (blocked, 404, or failing its integrity hash) and that mirror
  // is not trusted for the rest of this page or the next few hours.
  function demote(from) {
    remember(from);
    usable = usable.filter(function (b) {
      return b !== from;
    });
    if (cdn === from) cdn = usable[0];
    window.__cherriAssets = cdn;
  }

  function add(tag, path, sri, props, done) {
    var from = cdn;
    var el = doc.createElement(tag);
    for (var k in props) el[k] = props[k];
    // Integrity is what makes a third-party host safe to execute from: the
    // browser refuses the file unless it is byte-identical to what this build
    // produced. It needs a CORS fetch, hence crossOrigin.
    if (from && sri) {
      el.integrity = sri;
      el.crossOrigin = "anonymous";
    }
    el.onload = function () {
      if (done) done();
    };
    el.onerror = function () {
      el.remove();
      // A script that errored never ran, so loading another copy cannot
      // double-execute anything.
      if (from) {
        demote(from);
        add(tag, path, sri, props, done);
      } else if (done) done();
    };
    el[tag === "link" ? "href" : "src"] = from + path;
    doc.head.appendChild(el);
  }

  // Strictly one after another: the bundle expects the vendor globals, and a
  // failure re-adds a script late, which would reorder a parallel insert.
  // The preload hints below keep the downloads themselves parallel.
  function scripts(i) {
    if (i >= conf.js.length) return;
    add("script", conf.js[i][0], conf.js[i][1], {}, function () {
      scripts(i + 1);
    });
  }

  function start() {
    cdn = usable[0];
    // Read by assetUrl() (src/lib/assetUrl.ts) to send images to the mirror too.
    window.__cherriAssets = cdn;
    var i;
    for (i = 0; i < conf.css.length; i++)
      add("link", conf.css[i][0], conf.css[i][1], { rel: "stylesheet" });
    for (i = 0; i < conf.js.length; i++)
      add("link", conf.js[i][0], conf.js[i][1], { rel: "preload", as: "script" });
    // A dynamically inserted script is async, not deferred: without this wait
    // the bundle can run before <div id="root"> and the body's own scripts.
    if (doc.readyState === "loading")
      doc.addEventListener("DOMContentLoaded", function () {
        scripts(0);
      });
    else scripts(0);
  }

  // index.html may be cached for a few minutes (scripts/s3-meta.ts), which
  // is all a page without the service worker has between it and a billed GET
  // per visit: the website endpoint is plain http, where there is none. Once
  // the mirror names a newer build than this one, refetch the document into
  // the HTTP cache so the next visit gets it. The worker checks for itself.
  // At most every 10 minutes: between deploy:svg and deploy:s3 the mirror is
  // ahead of the bucket, and every refetch would still be the old page.
  function update() {
    var sw = navigator.serviceWorker;
    if (!conf.latest || (sw && sw.controller)) return;
    try {
      if (Date.now() - Number(localStorage.getItem(KEY + "_reload")) < 6e5) return;
    } catch (e) {
      return;
    }
    fetch(conf.latest, { cache: "no-store" })
      .then(function (r) {
        return r.ok ? r.text() : conf.stamp;
      })
      .then(function (body) {
        if (body.trim() === conf.stamp) return;
        try {
          localStorage.setItem(KEY + "_reload", String(Date.now()));
        } catch (e) {}
        return fetch(location.href, { cache: "reload" });
      })
      .catch(function () {});
  }

  var down = verdict().down;
  var tries = bases.filter(function (b, i) {
    return down.indexOf(i) < 0;
  });
  if (!tries.length) return start();
  setTimeout(update, 3000);

  // Every mirror is probed at once and they all get `wait` in total, so a
  // black-holed first choice costs one timeout, not one per mirror. The
  // answer is the first mirror in order that responded; a stamp other than
  // ours still counts (the files are integrity-checked one by one, and a
  // mirror missing them fails over per file), since insisting on it sent every
  // page cached from before a deploy to the bucket for everything.
  var ctl = new AbortController();
  var state = tries.map(function () {
    return 0;
  });
  var settled = false;
  function decide(final) {
    if (settled) return;
    for (var i = 0; i < tries.length; i++) {
      if (state[i] === 0 && !final) return;
      if (state[i] === 1) break;
    }
    settled = true;
    if (final) for (i = 0; i < tries.length; i++) if (state[i] !== 1) remember(tries[i]);
    usable = tries
      .filter(function (b, i) {
        return state[i] === 1;
      })
      .concat([""]);
    start();
  }
  // The rest keep going until then: one that answers after the choice was
  // made is still a better fallback for a file that fails than the bucket.
  setTimeout(function () {
    if (!settled) decide(true);
    else
      for (var i = 0; i < tries.length; i++) if (state[i] !== 1) remember(tries[i]);
    ctl.abort();
  }, conf.wait);
  tries.forEach(function (base, i) {
    fetch(base + conf.probe, { signal: ctl.signal, cache: "no-store" })
      .then(function (r) {
        return r.ok ? r.text() : "";
      })
      .then(
        function (body) {
          state[i] = /^[0-9a-f]{16}$/.test(body.trim()) ? 1 : 2;
          if (!settled) return decide(false);
          if (state[i] === 1 && usable.indexOf(base) < 0) usable.splice(usable.length - 1, 0, base);
        },
        function () {
          state[i] = 2;
          if (!settled) decide(false);
        },
      );
  });
})(__CONF__);
