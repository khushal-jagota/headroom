/** A preview channel must outlive the idle timer of the pooled read socket before it. */
import { afterEach, expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { HttpSessions, read_bounded, read_bounded_json } from './sessions.ts';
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

test('a gzip JSON read decodes, bounds the decoded bytes, and refuses other encodings', async () => {
  const text = JSON.stringify({ skills: 'x'.repeat(4096) });
  const replies: Record<string, { encoding?: string; body: Buffer }> = {
    '/plain': { body: Buffer.from(text) },
    '/gzip': { encoding: 'gzip', body: gzipSync(text) },
    '/broken': { encoding: 'gzip', body: Buffer.from('not gzip') },
    // A gzip body cut mid-stream: the answer ends cleanly, but the stream has no end.
    '/truncated': { encoding: 'gzip', body: gzipSync(text).subarray(0, 40) },
    '/brotli': { encoding: 'br', body: Buffer.from(text) },
  };
  const asked: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    asked.push(request.headers['accept-encoding']);
    const reply = replies[request.url!]!;
    if (reply.encoding) response.setHeader('Content-Encoding', reply.encoding);
    response.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sessions = new HttpSessions(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    CONNECTORS,
  );
  const read = (path: string, limit: number) =>
    sessions.request(
      { loop: 'reads', method: 'GET', path, headers: { 'Accept-Encoding': 'gzip' } },
      {},
      (reply) => read_bounded_json(reply, limit),
    );
  try {
    expect(String(await read('/plain', text.length))).toBe(text);
    // The bound counts decoded JSON, not the smaller compressed body.
    expect(String(await read('/gzip', text.length))).toBe(text);
    expect(gzipSync(text).length).toBeLessThan(text.length - 1);
    await expect(read('/gzip', text.length - 1)).rejects.toThrow('exceeds its size bound');
    await expect(read('/broken', text.length)).rejects.toThrow('not valid gzip');
    await expect(read('/truncated', text.length)).rejects.toThrow('not valid gzip');
    await expect(read('/brotli', text.length)).rejects.toThrow('unsupported encoding: br');
    expect(asked.every((value) => value === 'gzip')).toBe(true);
  } finally {
    await sessions.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
