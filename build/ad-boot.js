// Inlined into the portable index.html by scripts/build-svg.ts when the
// profile sets adZone. The two slots are the Adcash zone and an XOR-baked
// JSON list of URLs serving Adcash's refreshed anti-adblock library, so
// neither the library host nor the script path sits in plaintext HTML.
//
// The library is fetched from a SharedWorker: a shared worker's requests are
// not listed in the page's network panel (only under chrome://inspect), the
// same trick photon's wisp probe relies on. A dedicated worker or the main
// thread would show the request, so plain fetch is only the fallback when
// there is no SharedWorker or it never answers.
//
// The library reads document.currentScript at startup, so it has to run as a
// real script element: bytes wrapped in a blob: URL, appended, and removed
// again on load. eval / new Function throws. A non-ok response, a network
// error, 8s without response headers, or a load that does not define aclib
// moves on to the next source.
//
// ponytail: single remote source (photon's /v1/m.js), no bucket copy. Adcash
// retires the ad hosts baked into the library within days, so a build-time
// copy is dead weight; add a cherri API route if the photon host gets filtered.
(function () {
  var ZONE = "__ZONE__";
  var TIMEOUT_MS = 8000;
  try {
    var p = "__AD__".split("."), k = atob(p[0]), x = atob(p[1]), j = "";
    for (var i = 0; i < x.length; i++) j += String.fromCharCode(x.charCodeAt(i) ^ k.charCodeAt(i % k.length));
    var srcs = JSON.parse(j), n = 0;

    // One url per message; replies with the bytes, or null on any failure.
    var WORKER =
      "onconnect=function(e){var q=e.ports[0];q.onmessage=function(m){var c=new AbortController(),t=setTimeout(function(){c.abort()}," +
      TIMEOUT_MS +
      ");fetch(m.data,{signal:c.signal}).then(function(r){clearTimeout(t);if(!r.ok)throw 0;return r.arrayBuffer()}).then(function(b){q.postMessage(b,[b])},function(){q.postMessage(null)})}}";
    var port = null;
    try {
      if (window.SharedWorker) {
        // Not revoked: the worker script is fetched asynchronously from it.
        var w = URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" }));
        port = new SharedWorker(w, "sync").port;
        port.start();
      }
    } catch (e) {
      port = null;
    }

    function direct(url, resolve) {
      var c = new AbortController();
      var t = setTimeout(function () { c.abort(); }, TIMEOUT_MS);
      fetch(url, { signal: c.signal })
        .then(function (r) {
          clearTimeout(t);
          if (!r.ok) throw 0;
          return r.arrayBuffer();
        })
        .then(resolve, function () { resolve(null); });
    }
    function load(url) {
      return new Promise(function (resolve) {
        if (!port) return direct(url, resolve);
        var done = false;
        // A worker that failed to start never replies; give it the fetch
        // timeout plus a little and then do it here.
        var giveUp = setTimeout(function () {
          if (done) return;
          done = true;
          port = null;
          direct(url, resolve);
        }, TIMEOUT_MS + 1000);
        port.onmessage = function (m) {
          if (done) return;
          done = true;
          clearTimeout(giveUp);
          resolve(m.data);
        };
        port.postMessage(url);
      });
    }

    (function next() {
      if (n >= srcs.length) return;
      load(srcs[n++]).then(function (body) {
        if (!body) return next();
        var u = URL.createObjectURL(new Blob([body], { type: "text/javascript" }));
        var s = document.createElement("script");
        s.onload = s.onerror = function () {
          URL.revokeObjectURL(u);
          s.remove();
          if (!window.aclib || typeof window.aclib.runPop !== "function") return next();
          try {
            window.aclib.runPop({ zoneId: ZONE });
          } catch (e) {}
        };
        s.src = u;
        document.head.appendChild(s);
      });
    })();
  } catch (e) {}
})();
