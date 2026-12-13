const FALLBACK_ROUTE = "/#/workspace";
const ICON = "/static/icon-192.png";

function isSupportedRoute(route) {
  return typeof route === "string" && (
    Object.values(destinations.exact).includes(route) ||
    Object.values(destinations.prefixes).some((prefix) => route.startsWith(prefix))
  );
}

function notificationPayload(event) {
  try {
    const value = event.data?.json();
    if (
      value &&
      typeof value.title === "string" &&
      typeof value.body === "string" &&
      isSupportedRoute(value.route) &&
      typeof value.tag === "string"
    ) {
      return value;
    }
  } catch {
    // A malformed remote payload receives a generic, safe notification.
  }
  return {
    title: "Panels",
    body: "Panels has an update.",
    route: FALLBACK_ROUTE,
    tag: "panels-update"
  };
}

self.addEventListener("push", (event) => {
  const payload = notificationPayload(event);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: ICON,
      badge: ICON,
      tag: payload.tag,
      renotify: false,
      data: { route: payload.route }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destination = event.notification.data?.route;
  const route = isSupportedRoute(destination) ? destination : FALLBACK_ROUTE;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) {
        return existing.navigate(route).then(() => existing.focus());
      }
      return self.clients.openWindow(route);
    })
  );
});
