/** A preview channel must outlive the idle timer of the pooled read socket before it. */
import { afterEach, expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { HttpSessions, read_bounded } from './sessions.ts';
import { CONNECTORS } from './http.ts';

afterEach(() => {
  vi.useRealTimers();
});

test('a preview channel stays open past the reads pool idle timeout', async () => {
  // Only the pool's JavaScript idle timer is faked; sockets and promises stay real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const server = createServer((_request, response) => response.end('ok'));
  const channels = new WebSocketServer({ server });
  channels.on('connection', (peer) => peer.on('message', (data) => peer.send(data)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessions = new HttpSessions(origin, CONNECTORS);
  try {
    // A completed read leaves a free socket in the reads pool with its idle timer armed.
    await sessions.request({ loop: 'reads', method: 'GET', path: '/read' }, {}, (reply) =>
      read_bounded(reply, 16),
    );
    const channel = await sessions.websocket('/channel', {});
    vi.advanceTimersByTime(16_000);
    channel.send('still here');
    const echo = await new Promise<string>((resolve, reject) => {
      channel.once('message', (data) => resolve(String(data)));
      channel.once('close', (code) => reject(new Error(`Preview channel closed (${code})`)));
    });
    expect(echo).toBe('still here');
  } finally {
    vi.useRealTimers();
    await sessions.close();
    channels.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
