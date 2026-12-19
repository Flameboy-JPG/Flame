// Appended to the service worker by scripts/build-svg.ts, with __CONF__
// replaced by:
//   { cdn, mirrors, latest, files: { path: sri }, prefix, controller, name }
//
// On an S3 bucket every GET is billed, a 304 included. The worker takes two
// kinds of request off the bucket:
//
//   index.html  kept in Cache Storage and served from there, so a return visit
//               costs nothing. It is checked against `latest` (the mirror's
//               build.txt, free to fetch) and refetched from the bucket only
//               when the build changed. Without a mirror to ask, a copy older
//               than an hour is refreshed in the background, and one older
//               than a day is never served before the network has had a go:
//               a deploy prunes the old build's files after a few days.
//   files       the proxy runtime (scramjet wasm, scramjet.js, the inject
//               script) and the game catalogs. Proxied frames and the
//               controller ask the page's own origin for these, so they come
//               from `cdn` or the next of `mirrors` (see build/s3-loader.js)
//               instead, integrity-checked, falling back to the bucket only
//               when every mirror is blocked, slow or serving other bytes.
//               The timeout covers the whole body: with integrity, fetch
//               resolves only once every byte has been checked.
(function (conf) {
  var SHELL = "cherri-shell";
  var HOUR = 36e5;
  var scope = new URL(self.registration.scope);
  var shellKey = new URL("index.html", scope).href;
  var ref = (conf.cdn.match(/@([^/]+)\/$/) || [])[1] || "";
  var bases = conf.cdn
    ? [conf.cdn].concat(
        conf.mirrors.map(function (m) {
          return m.replace("{ref}", ref);
        }),
      )
    : [];
  // A mirror that fails once is skipped for 6 hours, the same verdict the
  // loader keeps ({ at, down: [index into bases] }), shared through Cache
  // Storage because a stopped worker forgets everything, and a mirror a
  // school filter black-holes would stall every visit's first proxied page on
  // the timeout below.
  var downKey = new URL("cdn-down", scope).href;
  var down = null;

  function withTimeout(url, init, ms) {
    var ctl = new AbortController();
    var timer = setTimeout(function () {
      ctl.abort();
    }, ms);
    init.signal = ctl.signal;
    return fetch(url, init).finally(function () {
      clearTimeout(timer);
    });
  }

  // The loader in index.html carries this build's stamp.
  function stampOf(html) {
    var m = html.match(/"stamp":"([0-9a-f]+)"/);
    return m ? m[1] : "";
  }

  function store(cache, html, fetchedAt) {
    return cache.put(
      shellKey,
      new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "X-Checked": String(Date.now()),
          "X-Fetched": String(fetchedAt),
        },
      }),
    );
  }

  // retry: this fetch is chasing a newer build the mirror announced, and is
  // throttled by the time recorded here.
  function fromBucket(cache, req, retry) {
    return fetch(req).then(function (res) {
      if (!res.ok) return res;
      return res.text().then(function (html) {
        var put = stampOf(html) ? store(cache, html, retry ? Date.now() : 0) : Promise.resolve();
        return put.then(function () {
          return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        });
      });
    });
  }

  // true: the mirror says the cached copy is the current build. false: it
  // names another build. null: there is no mirror to ask, or it did not answer.
  function current(hit) {
    if (!conf.latest) return Promise.resolve(null);
    return hit
      .clone()
      .text()
      .then(function (html) {
        return withTimeout(conf.latest, { cache: "no-store" }, 2500)
          .then(function (r) {
            return r.ok ? r.text() : Promise.reject();
          })
          .then(function (body) {
            return body.trim() === stampOf(html);
          }, function () {
            markDown(0);
            return null;
          });
      })
      .catch(function () {
        return null;
      });
  }

  function verdict() {
    if (down) return Promise.resolve(down);
    return caches
      .open(SHELL)
      .then(function (cache) {
        return cache.match(downKey);
      })
      .then(function (hit) {
        return hit ? hit.json() : null;
      })
      .catch(function () {
        return null;
      })
      .then(function (v) {
        down = v && v.down && Date.now() - v.at < 6 * HOUR ? v : { at: Date.now(), down: [] };
        return down;
      });
  }

  function markDown(i) {
    return verdict().then(function (v) {
      if (v.down.indexOf(i) >= 0) return;
      v.down.push(i);
      return caches.open(SHELL).then(function (cache) {
        return cache.put(downKey, new Response(JSON.stringify(v)));
      });
    });
  }

  function touch(cache, hit) {
    return hit
      .clone()
      .text()
      .then(function (html) {
        return store(cache, html, Number(hit.headers.get("X-Fetched")) || 0);
      });
  }

  function shell(e) {
    return caches.open(SHELL).then(function (cache) {
      return cache.match(shellKey).then(function (hit) {
        // No copy yet, e.g. the first visit's navigation, which ran before
        // this worker existed; install normally stores it.
        if (!hit) return fromBucket(cache, e.request);
        var age = Date.now() - Number(hit.headers.get("X-Checked"));
        var fetched = Date.now() - Number(hit.headers.get("X-Fetched"));
        if (age < 24 * HOUR) {
          // Serve now, look for a newer build afterwards. A mismatch refetches
          // at most every 10 minutes: between deploy:svg and deploy:s3 the
          // mirror is ahead of the bucket, and each check would be a GET.
          // With no answer from the mirror, at most once an hour.
          e.waitUntil(
            current(hit).then(function (ok) {
              if (ok) return touch(cache, hit);
              if (ok === false ? fetched > HOUR / 6 : age > HOUR)
                return fromBucket(cache, new Request(shellKey, { cache: "no-cache" }), ok === false).catch(function () {});
            }),
          );
          return hit;
        }
        return current(hit).then(function (ok) {
          if (ok) return touch(cache, hit).then(function () {
            return hit;
          });
          return fromBucket(cache, e.request).catch(function () {
            return hit;
          });
        });
      });
    });
  }

  function file(req, rel) {
    return verdict().then(function (v) {
      return (function next(i) {
        if (i >= bases.length) return fetch(req);
        if (v.down.indexOf(i) >= 0) return next(i + 1);
        return withTimeout(bases[i] + rel, { integrity: conf.files[rel], mode: "cors", credentials: "omit" }, 8000)
          .then(function (res) {
            if (!res.ok) throw new Error(String(res.status));
            // Re-wrapped as a plain response: a cors-typed one is refused by
            // requests in same-origin mode.
            return new Response(res.body, { status: 200, headers: { "Content-Type": res.headers.get("Content-Type") || "" } });
          })
          .catch(function () {
            markDown(i);
            return next(i + 1);
          });
      })(0);
    });
  }

  self.addEventListener("install", function (e) {
    // force-cache: the page that registered this worker just loaded
    // index.html, so the browser's HTTP cache already has it and storing it
    // costs the bucket nothing.
    e.waitUntil(
      caches.open(SHELL).then(function (cache) {
        return fetch(shellKey, { cache: "force-cache" })
          .then(function (res) {
            return res.ok ? res.text() : "";
          })
          .then(function (html) {
            if (stampOf(html)) return store(cache, html, 0);
          })
          .catch(function () {});
      }),
    );
    // Chrome's auto preload sends a navigation to the network in parallel
    // while a stopped worker boots, which is every return visit: a billed 304
    // for a page this worker then serves from its cache anyway, and a 403 for
    // a proxied URL opened in its own tab. Naming the fetch handler as the
    // route for both turns that off (measured on Chrome 153 against the
    // s3-sim).
    if (e.addRoutes && self.URLPattern) {
      var esc = function (path) {
        return path.replace(/[:*?+(){}\\]/g, "\\$&");
      };
      e.waitUntil(
        e
          .addRoutes([
            {
              condition: { urlPattern: new URLPattern({ pathname: esc(new URL(shellKey).pathname) }), requestMode: "navigate" },
              source: "fetch-event",
            },
            {
              condition: { urlPattern: new URLPattern({ pathname: esc(scope.pathname + conf.prefix) + "*" }) },
              source: "fetch-event",
            },
          ])
          .catch(function () {}),
      );
    }
  });

  // A proxy URL the controller did not take. After the browser stops an idle
  // worker, the next proxied request restarts it with no controller attached:
  // the page only re-sends its port once the restarted worker pings it. Those
  // requests used to fall through to the bucket, each one a billed 403 and a
  // broken image or fetch in the proxied page. Wait for the page to reattach
  // and route then; with no page to answer (a proxied URL opened in its own
  // tab), answer here rather than let the bucket do it.
  function proxied(e) {
    var ctl = self[conf.controller];
    var waited = 0;
    return new Promise(function (resolve) {
      (function poll() {
        if (ctl && ctl.shouldRoute(e)) return resolve(ctl.route(e));
        if ((waited += 50) > 5000) return resolve(orphan());
        setTimeout(poll, 50);
      })();
    });
  }

  // The icon link keeps the browser from asking the bucket for /favicon.ico.
  function orphan() {
    return new Response(
      '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>' +
        conf.name +
        '</title><p style="font:14px system-ui">This proxied page is not open in ' +
        conf.name +
        '. <a href="' +
        shellKey +
        '" target="_top">Open ' +
        conf.name +
        "</a></p>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  // Listeners run in order and the worker's own came first, so this only sees
  // what its routers left alone.
  self.addEventListener("fetch", function (e) {
    var req = e.request;
    var url = new URL(req.url);
    if (url.origin !== scope.origin || url.pathname.indexOf(scope.pathname) !== 0) return;
    var rel = url.pathname.slice(scope.pathname.length);
    if (rel.indexOf(conf.prefix) === 0) e.respondWith(proxied(e));
    else if (req.method !== "GET") return;
    // Asked for by a proxied page opened in its own tab (it has no icon link
    // of ours), and never on the bucket: answered here instead of by a 403.
    else if (rel === "favicon.ico") e.respondWith(new Response(null, { status: 404 }));
    else if (req.mode === "navigate" && rel === "index.html") e.respondWith(shell(e));
    else if (conf.files[rel]) e.respondWith(file(req, rel));
  });
})(__CONF__);
