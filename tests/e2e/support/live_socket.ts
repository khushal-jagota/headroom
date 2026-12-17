import type { BrowserContext, Page } from '@playwright/test';

/**
 * While `refusing()` is true, answer each subscribe frame of one kind with a refusal, as a
 * failed request used to fail the old stream. A scope change on an open subscription of that
 * kind (`rescope`) is refused too, and ends the subscription as the server ends a refused one.
 * The server never hears a refused subscribe. The frames that follow are renumbered, so the page
 * still sees one whole sequence.
 */
export async function refuseLiveSubscriptions(
  target: Page | BrowserContext,
  kind: 'navigation' | 'conversation_view' | 'conversation_events',
  refusing: () => boolean,
): Promise<void> {
  await target.routeWebSocket(/\/api\/live$/, (socket) => {
    const server = socket.connectToServer();
    let injected = 0;
    let last = 0;
    const kinds = new Map<string, string>();
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      frame.seq += injected;
      last = frame.seq;
      socket.send(JSON.stringify(frame));
    });
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.op === 'subscribe') kinds.set(frame.id, frame.kind);
      const refused =
        refusing() &&
        ((frame.op === 'subscribe' && frame.kind === kind) ||
          (frame.op === 'rescope' && kinds.get(frame.id) === kind));
      if (refused) {
        injected += 1;
        socket.send(JSON.stringify({ seq: ++last, sub: frame.id, kind: 'ended', data: { status: 503, detail: 'Refused by the test.' } }));
        // The server holds this subscription open: end it there as well.
        if (frame.op === 'rescope') server.send(JSON.stringify({ op: 'unsubscribe', id: frame.id }));
        return;
      }
      server.send(message);
    });
  });
}

/** These cases deliberately intercept or delay HTTP. Use the same negotiation
 * as a server which offers live feeds but no request transport. */
export async function keepHttpRequests(context: BrowserContext): Promise<void> {
  await context.routeWebSocket(/\/api\/live$/, socket => {
    const server = socket.connectToServer();
    server.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.kind === 'ready') frame.data.requests = false;
      socket.send(JSON.stringify(frame));
    });
  });
}
