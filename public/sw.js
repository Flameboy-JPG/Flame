if (navigator.userAgent.includes("Firefox")) {
  Object.defineProperty(globalThis, "crossOriginIsolated", {
    value: true,
    writable: false,
  });
}

importScripts("/sapphire-sw-router.js");
importScripts("/controller/controller.sw.js");

// Take over as soon as a new worker is available, and start controlling
// already-open pages immediately. Without this a rebuilt worker (e.g. a change
// to the Sapphire router) sits in "waiting" until every tab is closed, so
// fixes appear not to apply. None of the imported routers claim clients.
addEventListener("install", () => self.skipWaiting());
addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

addEventListener("fetch", (e) => {
  if ($sapphireRouter.shouldRoute(e)) {
    e.respondWith($sapphireRouter.route(e));
    return;
  }
  if ($scramjetController.shouldRoute(e)) {
    e.respondWith($scramjetController.route(e));
  }
});

// Browser push for chat pings while no tab is open. The payload is the JSON
// built in server/lib/pushNotify.ts. A click focuses an open Cherri tab if
// there is one and sends it to the room, otherwise opens a new one.
addEventListener("push", (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: "Cherri", body: e.data ? e.data.text() : "" };
  }
  const url = typeof data.url === "string" ? data.url : "/chat";
  e.waitUntil(
    self.registration.showNotification(data.title || "Cherri", {
      body: data.body || "",
      tag: data.tag || undefined,
      data: { url },
    }),
  );
});

addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/chat", self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          client.navigate(url).catch(() => {});
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
