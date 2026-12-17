/** Keep rehearsal pages and their resources on the private copy's port. */
export async function restrict_to_rehearsal_origin(context, base) {
  const { host, origin } = new URL(base);
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    return route.abort();
  });
  await context.routeWebSocket((url) => url.host !== host, (socket) => socket.close());
}
