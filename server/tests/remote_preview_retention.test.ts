/** The registry keeps one end reason per Ticket and rejects late channel callbacks.
 * The transport roundtrip covers byte flow. This fixture isolates registry lifetime. */
import { seed_machine_lease } from '../machines/fixture.ts';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { expect, test, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { create, fixture } from './ticket_fixture.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { RemotePreviews, type PreviewMachine } from '../previews/remote.ts';
import { PreviewError, type PreviewRecord } from '../previews/contracts.ts';
import { PreviewService } from '../previews/service.ts';

function expired(
  previews: RemotePreviews,
  record: PreviewRecord,
  reason = 'This preview address has expired.',
): void {
  expect(previews.has(record.generation)).toBe(false);
  try {
    previews.check(record.ticket_id, record.generation);
    throw new Error('An ended preview must refuse its address');
  } catch (error) {
    expect(error).toBeInstanceOf(PreviewError);
    expect(error).toMatchObject({ status_code: 410, message: reason });
  }
}
function channel() {
  const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN as number });
  const close = vi.fn((code: number, reason: string) => {
    if (socket.readyState === WebSocket.CLOSED) return;
    socket.readyState = WebSocket.CLOSED;
    socket.emit('close', code, Buffer.from(reason));
  });
  const terminate = vi.fn(() => close(1006, ''));
  return Object.assign(socket, { terminate, close }) as unknown as WebSocket;
}

test('replacement, stop, disconnect and recheck keep at most one generation and its end reason per Ticket', () => {
  const database = fixture();
  const ticket = create(database, { machine_id: HOME_MACHINE_ID });
  const other_ticket = create(database, { machine_id: HOME_MACHINE_ID });
  let current = true,
    present = true;
  const machine: PreviewMachine = {
    machine_id: HOME_MACHINE_ID,
    incarnation: 'machine-process',
    protocol: '27',
    require_current() {
      if (!current) throw new Error('replaced machine');
    },
    present: () => present,
  };
  const previews = new RemotePreviews(database, 'https://preview.test');
  // Inspect storage itself: filtering ended records in has() must not hide retention.
  const retained = (previews as unknown as { entries: ReadonlyMap<string, unknown> }).entries;
  const prepare = (ticket_id = ticket.id) => previews.prepare(ticket_id, machine) as PreviewRecord;
  const request = { url: '/connect?port=12345' } as IncomingMessage;
  let accepted: WebSocket | undefined;
  const upgrade = vi
    .spyOn(WebSocketServer.prototype, 'handleUpgrade')
    .mockImplementation((request, _socket, _head, callback) => {
      accepted = channel();
      callback(accepted, request);
    });
  const register = (record: PreviewRecord) => {
    previews.upgrade(machine, record.generation, request, {} as Duplex, Buffer.alloc(0));
    expect(previews.check(record.ticket_id, record.generation).state).toBe('active');
    return accepted!;
  };
  try {
    const other = prepare(other_ticket.id);
    let previous = prepare();
    expect(retained.size).toBe(2);
    for (let index = 0; index < 3; index++) {
      const next = prepare();
      expired(previews, previous);
      expect(retained.size).toBe(2);
      expect(previews.has(next.generation)).toBe(true);
      expect(previews.has(other.generation)).toBe(true);
      previous = next;
    }
    const old_socket = register(previous);
    vi.mocked(old_socket.close).mockImplementationOnce(() => undefined);
    const latest = prepare();
    expect(old_socket.close).toHaveBeenCalledOnce();
    expired(previews, previous);
    // Closing the replaced channel cannot delete its Ticket's newer generation.
    old_socket.terminate();
    expect(previews.has(latest.generation)).toBe(true);
    const reason = 'The app stopped listening on port 12345.';
    register(latest).close(4000, reason);
    expired(previews, latest, reason);
    expect(previews.show(ticket.id)).toMatchObject({ state: 'ended', ended_reason: reason });
    expect(() => previews.check(other_ticket.id, latest.generation)).toThrow(
      'This preview address has expired.',
    );
    expect(retained.size).toBe(2);
    expect(previews.has(other.generation)).toBe(true);
    const stopped = prepare();
    expired(previews, latest);
    const stopped_socket = register(stopped);
    expect(previews.stop(ticket.id)).toMatchObject({
      state: 'ended',
      ended_reason: 'The preview was stopped.',
    });
    expect(stopped_socket.close).toHaveBeenCalledExactlyOnceWith(4000, 'The preview was stopped.');
    expired(previews, stopped, 'The preview was stopped.');
    expect(retained.size).toBe(2);
    // A dropped channel blames the machine only when the machine is really gone.
    const dropped = prepare();
    register(dropped).terminate();
    expired(previews, dropped, 'The preview channel closed without a reason (code 1006).');
    const older_machine = prepare();
    present = false;
    register(older_machine).terminate();
    present = true;
    expired(previews, older_machine, 'The preview machine disconnected.');
    const invalidated = prepare();
    register(invalidated);
    current = false;
    expect(previews.recheck()).toEqual([other.generation, invalidated.generation]);
    expired(previews, invalidated, 'The Ticket or machine is unavailable.');
    expired(previews, other, 'The Ticket or machine is unavailable.');
    expect(retained.size).toBe(2);
  } finally {
    previews.close();
    expect(retained.size).toBe(0);
    upgrade.mockRestore();
  }
});

test('a delayed upgrade callback cannot restore a replaced preview or replace its channel', () => {
  const database = fixture();
  database.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID, 0));
  const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const machine: PreviewMachine = {
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    incarnation: 'machine-process',
    protocol: '27',
    require_current() {},
    present: () => true,
  };
  const previews = new RemotePreviews(database, 'https://preview.test');
  const callbacks: Array<(socket: WebSocket) => void> = [];
  const upgrade = vi
    .spyOn(WebSocketServer.prototype, 'handleUpgrade')
    .mockImplementation((request, _socket, _head, callback) => {
      callbacks.push((socket) => callback(socket, request));
    });
  const request = { url: '/connect?port=12345' } as IncomingMessage;
  try {
    const first = previews.prepare(ticket.id, machine) as PreviewRecord;
    previews.upgrade(machine, first.generation, request, {} as Duplex, Buffer.alloc(0));
    const latest = previews.prepare(ticket.id, machine) as PreviewRecord;
    const stale_socket = channel();
    callbacks.shift()!(stale_socket);
    expect(stale_socket.terminate).toHaveBeenCalledOnce();
    expired(previews, first);
    expect(previews.has(latest.generation)).toBe(true);
    previews.upgrade(machine, latest.generation, request, {} as Duplex, Buffer.alloc(0));
    previews.upgrade(machine, latest.generation, request, {} as Duplex, Buffer.alloc(0));
    const kept_socket = channel(),
      duplicate_socket = channel();
    callbacks.shift()!(kept_socket);
    callbacks.shift()!(duplicate_socket);
    expect(duplicate_socket.terminate).toHaveBeenCalledOnce();
    expect(kept_socket.terminate).not.toHaveBeenCalled();
    expect(previews.check(ticket.id, latest.generation).state).toBe('active');
  } finally {
    previews.close();
    upgrade.mockRestore();
  }
});

// A machine that cannot answer in time can still open its relay later. The Chief was told
// registration failed, so that generation must end instead of going live afterwards.
test('a registration the machine cannot answer ends its generation', async () => {
  const database = fixture();
  const ticket = create(database, { machine_id: HOME_MACHINE_ID });
  const machine: PreviewMachine = {
    machine_id: HOME_MACHINE_ID,
    incarnation: 'machine-process',
    protocol: '28',
    require_current() {},
    present: () => true,
  };
  const register_preview = vi
    .fn()
    .mockRejectedValueOnce(new PreviewError('Listener ownership is missing or shared.'))
    .mockRejectedValueOnce(new PreviewError("The Ticket's machine did not answer.", 503));
  const service = new PreviewService(database, 'https://preview.test', {
    preview_machine: () => machine,
    register_preview,
  });
  try {
    const record = service.prepare(ticket.id) as PreviewRecord;
    // A refusal from the machine keeps the address, so the Worker can fix its app and retry.
    await expect(service.register(ticket.id, 5173)).rejects.toThrow('missing or shared');
    expect(service.remote.has(record.generation)).toBe(true);
    await expect(service.register(ticket.id, 5173)).rejects.toThrow('did not answer');
    expired(service.remote, record, "The Ticket's machine did not register the preview.");
  } finally {
    service.seal();
  }
});
