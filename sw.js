const SHELL_CACHE = "copito-shell-v3";
const MEDIA_CACHE = "copito-offline-media-v1";
const SHELL_ASSETS = ["./", "./index.html", "./manifest.json", "./icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== MEDIA_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

async function buildRangeResponse(cachedResponse, rangeHeader) {
  const buf = await cachedResponse.arrayBuffer();
  const total = buf.byteLength;
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!match) {
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": cachedResponse.headers.get("Content-Type") || "audio/mpeg",
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
      },
    });
  }

  let start = match[1] === "" ? 0 : parseInt(match[1], 10);
  let end = match[2] === "" ? total - 1 : parseInt(match[2], 10);
  if (isNaN(start) || start < 0) start = 0;
  if (isNaN(end) || end >= total) end = total - 1;
  if (start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  const sliced = buf.slice(start, end + 1);
  return new Response(sliced, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": cachedResponse.headers.get("Content-Type") || "audio/mpeg",
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(sliced.byteLength),
      "Accept-Ranges": "bytes",
    },
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // 1. Offline saved media (MP3s & covers from Base44 CDN): Cache-First with full Range support!
  if (url.hostname.includes("base44.app") && url.pathname.includes("/files/")) {
    event.respondWith(
      (async () => {
        const mediaCache = await caches.open(MEDIA_CACHE);
        // Match by clean URL (ignoring Range header) so any range slice hits the full cached MP3
        const cached = await mediaCache.match(req.url);
        if (cached) {
          const rangeHeader = req.headers.get("range");
          if (rangeHeader) {
            return buildRangeResponse(cached, rangeHeader);
          }
          return cached;
        }
        return fetch(req);
      })()
    );
    return;
  }

  // 2. Same-origin app shell (index.html, manifest, icon): Network-First with offline Cache fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        try {
          const netRes = await fetch(req);
          if (netRes && netRes.ok) {
            const shellCache = await caches.open(SHELL_CACHE);
            shellCache.put(req, netRes.clone()).catch(() => {});
          }
          return netRes;
        } catch (_) {
          const shellCache = await caches.open(SHELL_CACHE);
          const cached = await shellCache.match(req);
          if (cached) return cached;
          if (req.mode === "navigate") {
            const idx = await shellCache.match("./index.html");
            if (idx) return idx;
          }
          return new Response("Offline", { status: 503 });
        }
      })()
    );
  }
});
