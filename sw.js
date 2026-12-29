"use strict";

// Biblioteca Musical en la Nube — service worker
// 1) Recibe canciones compartidas desde Archivos de Android
//    (Web Share Target, POST multipart/form-data).
// 2) Guarda temporalmente los archivos en Cache Storage y abre la
//    página, que los toma y los sube a Supabase con la sesión del usuario.
// 3) Para la página usa red primero, para no servir una versión vieja.
// 4) Conserva la caché de música sin conexión: las canciones que el
//    usuario guardó para escuchar sin internet viven ahí y una
//    actualización del service worker NUNCA debe borrarlas.

var SHARE_CACHE = "biblioteca-musical-compartido-v1";
var APP_CACHE = "biblioteca-musical-app-v2";
var OFFLINE_CACHE = "biblioteca-musical-offline-v1";
var SHARE_META = "./__shared__/meta.json";

function sharedKey(index) {
  return "./__shared__/" + index;
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(APP_CACHE).then(function (cache) {
      return Promise.allSettled([
        cache.add("./index.html"),
        cache.add("./manifest.webmanifest"),
        cache.add("./Icono%20192.png"),
        cache.add("./Icono%20512.png")
      ]);
    }).catch(function () {}).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== SHARE_CACHE && key !== APP_CACHE && key !== OFFLINE_CACHE) return caches.delete(key);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

async function receiveSharedAudio(request) {
  var formData = await request.formData();
  var files = formData.getAll("audio").filter(function (item) {
    return item && typeof item !== "string" && item.size > 0;
  });

  // Respaldo: algunos administradores de archivos usan otro nombre
  // de campo. Se acepta cualquier archivo que venga en el POST.
  if (!files.length) {
    formData.forEach(function (value) {
      if (value && typeof value !== "string" && value.size > 0) files.push(value);
    });
  }

  var cache = await caches.open(SHARE_CACHE);
  var oldKeys = await cache.keys();
  await Promise.all(oldKeys.map(function (key) { return cache.delete(key); }));

  var meta = [];
  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    var name = file.name || ("cancion-compartida-" + (i + 1) + ".mp3");
    meta.push({
      name: name,
      type: file.type || "",
      size: file.size,
      lastModified: file.lastModified || Date.now()
    });
    await cache.put(sharedKey(i), new Response(file, {
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "Content-Length": String(file.size)
      }
    }));
  }

  await cache.put(SHARE_META, new Response(JSON.stringify({
    receivedAt: Date.now(),
    title: String(formData.get("title") || ""),
    text: String(formData.get("text") || ""),
    url: String(formData.get("url") || ""),
    files: meta
  }), { headers: { "Content-Type": "application/json" } }));

  var target = new URL(files.length ? "./?shared=1" : "./?shared=0", self.registration.scope);
  return Response.redirect(target.href, 303);
}

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);

  if (event.request.method === "POST" && /\/share-target$/.test(url.pathname)) {
    event.respondWith(receiveSharedAudio(event.request).catch(function () {
      return Response.redirect(new URL("./?shared=error", self.registration.scope).href, 303);
    }));
    return;
  }

  if (event.request.method !== "GET") return;

  // Solo se maneja el propio origen; Supabase, YouTube y Spotify
  // siguen directos por red.
  if (url.origin !== self.location.origin) return;

  // Navegación: red primero para recibir siempre el código nuevo de
  // Vercel; la copia guardada solo sirve si no hay conexión.
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).then(function (response) {
        var copy = response.clone();
        caches.open(APP_CACHE).then(function (cache) {
          cache.put("./index.html", copy);
        });
        return response;
      }).catch(function () {
        return caches.match("./index.html", { ignoreSearch: true });
      })
    );
    return;
  }

  // Manifiesto, iconos y service worker: red primero también.
  if (/\/(manifest\.webmanifest|sw\.js|Icono%20192\.png|Icono%20512\.png)$/.test(url.pathname)) {
    event.respondWith(fetch(event.request).then(function (response) {
      var copy = response.clone();
      caches.open(APP_CACHE).then(function (cache) { cache.put(event.request, copy); });
      return response;
    }).catch(function () {
      return caches.match(event.request, { ignoreSearch: true });
    }));
  }
});
