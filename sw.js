// Lets Dredged start like an app, even without a connection. Always asks the network
// first, the stored copy is only for when there is none.
const STORE = "dredged-1";
const OWN = [self.location.origin, "https://raw.githubusercontent.com"];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !OWN.includes(url.origin) || /\.(webp|png|jpe?g|gif|mp4)$/i.test(url.pathname)) return;
  if (url.origin !== self.location.origin && !url.pathname.startsWith("/SaschaUlreich/dredged/")) return;
  // One copy per file, whatever version is asked for.
  const name = url.origin + url.pathname;
  event.respondWith(
    fetch(request).then((answer) => {
      if (answer.ok) {
        const copy = answer.clone();
        event.waitUntil(caches.open(STORE).then((store) => store.put(name, copy)));
      }
      return answer;
    }).catch(async (error) => {
      const copy = await caches.match(name);
      if (copy) return copy;
      throw error;
    }),
  );
});
