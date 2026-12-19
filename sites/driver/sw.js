// The driver page's service worker. It only shows the page's "a run is open" notification
// (Android shows none without one) and brings the page forward when it's tapped. It caches
// nothing and fetches nothing.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    return pages.length ? pages[0].focus() : self.clients.openWindow("./");
  })());
});
