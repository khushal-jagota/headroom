/** An app with a visible generation marker and a live WebSocket echo for the soak. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
const marker = 'PANELS_PREVIEW_SOAK pid=' + process.pid;
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(
    '<!doctype html><title>Panels Preview Soak</title><p>' +
      marker +
      '</p><p>' +
      request.url +
      '</p>',
  );
});
const ws = new WebSocketServer({ server });
ws.on('connection', (socket) => socket.on('message', (message) => socket.send(message)));
server.listen(Number(process.argv[2] ?? 0), '127.0.0.1', () =>
  process.stdout.write(String((server.address() as AddressInfo).port) + '\n'),
);
