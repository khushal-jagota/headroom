import { expect, test, vi } from 'vitest';
import { OWNER } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type { FastifyRequest } from 'fastify';
import { read_chief_settings, update_chief_recap } from '../worker_settings/service.ts';
import { ChiefResources } from '../worker_settings/resource_versions.ts';
import { manager_workspace_document } from '../managers/views.ts';
import { workspace_ticket } from '../tickets/workspace/views.ts';
import { validate_recap } from '../tickets/logic/recap.ts';
import { update_manager } from '../managers/data.ts';
import { request_recap, RECAP_REQUEST_MESSAGE } from '../message_delivery/recap_request.ts';
import { send_message } from '../message_delivery/service.ts';
import { fixture, create, edit, propose, accept, read, manager, now } from './ticket_fixture.ts';

vi.mock('../message_delivery/service.ts', () => ({ send_message: vi.fn() }));
const clock: Clock = {
  nowUnix: () => now,
  now: () => new Date(now * 1000),
  isoformat: () => new Date(now * 1000).toISOString(),
};

// Existing Ticket writes do not distinguish recap age from record age, or two
// transitions in one second. Reuse the same database and canonical write doors.
test('recap age survives unrelated edits and same-second stage decisions until its next write', () => {
  const db = fixture();
  let ticket = create(db, { settle_kickoff: false });
  ticket = edit(db, ticket, { recap: 'Ready for review.' });
  ticket = edit(db, ticket, { title: 'Unrelated title' }, OWNER, now + 10);
  expect(ticket.recap_updated_at).toBe(now);
  ticket = accept(db, propose(db, ticket, 'Scope'), 'brief');
  expect([ticket.recap_updated_at, ticket.recap_stage_changed]).toEqual([now, true]);
  ticket = edit(db, ticket, { recap: 'Ready for review.' }, OWNER, now + 20);
  expect([ticket.recap_updated_at, ticket.recap_stage_changed]).toEqual([now + 20, false]);
  ticket = edit(db, ticket, { recap: '' });
  expect([ticket.recap_updated_at, ticket.recap_stage_changed]).toEqual([null, false]);
  const id = manager(db, 'Fresh manager');
  const update = (edits: Record<string, string>, time: number) =>
    db.write((tx) => update_manager(tx, id, { edits, clock: { ...clock, nowUnix: () => time } }));
  update({ recap: 'Manager scope' }, now);
  expect(update({ title: 'Changed title' }, now + 10).recap_updated_at).toBe(now);
  expect(update({ recap: '' }, now + 20).recap_updated_at).toBeNull();
  // Gap: transport tests cannot prove all three canonical writers refuse atomically.
  for (const recap of [
    '🧭'.repeat(81),
    'Review t_01234567',
    'Build abc1234',
    'Host 12345678-abcd-1234-abcd-123456789abc',
  ]) {
    expect(() => edit(db, ticket, { recap })).toThrow(
      expect.objectContaining({ code: 'validation' }),
    );
    expect(() => update({ recap }, now)).toThrow(expect.objectContaining({ code: 'validation' }));
    expect(() => update_chief_recap(db, { recap }, now)).toThrow(
      expect.objectContaining({ code: 'validation' }),
    );
  }
  for (const recap of ['  ' + '🧭'.repeat(80) + '  ', 'defaced 12345678', 'x_t_01234567'])
    expect(() => validate_recap(recap)).not.toThrow();
  expect(read(db, ticket.id).recap).toBe('');
  expect(update({ title: 'Still empty' }, now).recap).toBe('');
  expect(update_chief_recap(db, { recap: '🧭'.repeat(80) }, now)).toMatchObject({
    recap: '🧭'.repeat(80),
    recap_updated_at: now,
  });
  const chiefRevision = () =>
    db.read(
      (sql) =>
        sql.get<{ revision: number }>(
          "SELECT revision FROM resource_source_versions WHERE source_kind='chief-settings' AND source_id='chief_of_staff'",
        )!.revision,
    );
  const previousRevision = chiefRevision();
  expect(update_chief_recap(db, { recap: '🧭'.repeat(80) }, now + 1).recap_updated_at).toBe(
    now + 1,
  );
  expect(chiefRevision()).toBeGreaterThan(previousRevision);
  expect(update_chief_recap(db, { recap: '' }, now + 2)).toMatchObject({
    recap: '',
    recap_updated_at: null,
  });
});

// HTTP parity proves delivered prompt content. This direct seam also proves that
// non-HTTP callers cannot bypass admission, and refusal cannot clear the recap.
test('recap admission precedes clearing and sends the requester through the ordinary door', async () => {
  const db = fixture();
  const own = manager(db, 'Own scope'),
    foreign = manager(db, 'Foreign scope');
  const ticket = edit(db, create(db, { manager_id: own }), { recap: 'Keep until admitted' });
  const target = { kind: 'ticket' as const, id: ticket.id };
  const conversations = {} as ConversationSystem;
  await expect(
    request_recap(
      conversations,
      db,
      clock,
      { principal: { kind: 'manager', id: foreign }, conversationId: null },
      target,
    ),
  ).rejects.toMatchObject({ code: 'agent_forbidden' });
  expect(read(db, ticket.id).recap).toBe('Keep until admitted');
  expect(send_message).not.toHaveBeenCalled();
  vi.mocked(send_message).mockImplementationOnce(async () => {
    expect(read(db, ticket.id).recap).toBe('Keep until admitted');
    throw new Error('scripted refusal');
  });
  await expect(
    request_recap(
      conversations,
      db,
      clock,
      { principal: { kind: 'manager', id: own }, conversationId: null },
      target,
    ),
  ).rejects.toThrow('scripted refusal');
  expect(read(db, ticket.id).recap).toBe('Keep until admitted');
  expect(vi.mocked(send_message).mock.calls[0]?.slice(5)).toMatchObject([
    `${RECAP_REQUEST_MESSAGE}\nRequested by Manager Own scope.`,
    'steer',
    {
      system_message: true,
      sender_message_id: expect.stringMatching(/^recap_/),
      recording_receipt: { in_admission: expect.any(Function), admitted: expect.any(Function) },
    },
  ]);
});

// The recap tests above prove that an ask clears. They do not prove what a page reads to
// say that a recap is awaited: an ask by any owner of a recap, never a clear by hand, and
// a Chief page that hears of an ask even when its recap was already empty.
test('an accepted ask is recorded until the next recap, and a clear by hand is not an ask', async () => {
  const db = fixture();
  const own = manager(db, 'Awaited scope');
  const ticket = edit(db, create(db, { manager_id: own }), { recap: '' });
  const asked = () =>
    db.read((sql) => [
      (workspace_ticket(sql, ticket.id) as { recap_requested_at?: number | null })
        .recap_requested_at,
      manager_workspace_document(sql, own).recap_requested_at,
      read_chief_settings(sql).recap_requested_at,
    ]);
  const chief_revision = () =>
    db.read(
      (sql) =>
        new ChiefResources().capture(
          sql,
          {} as FastifyRequest,
          '/api/workers/chief-of-staff/settings',
        )!.revision,
    );
  expect(asked()).toEqual([null, null, null]);
  const before = chief_revision();
  vi.mocked(send_message).mockImplementation(async (...args) => {
    const receipt = args[7]!.recording_receipt!;
    db.write((tx) => receipt.in_admission!(tx, 'conv_recap'));
    receipt.admitted!();
    return new Promise<never>(() => {});
  });
  for (const target of [
    { kind: 'ticket' as const, id: ticket.id },
    { kind: 'manager' as const, id: own },
    { kind: 'chief' as const, id: 'chief' },
  ])
    await request_recap(
      {} as ConversationSystem,
      db,
      clock,
      { principal: OWNER, conversationId: null },
      target,
    );
  expect(asked()).toEqual([now, now, now]);
  expect(chief_revision()).not.toBe(before);
  edit(db, ticket, { recap: 'Written.' });
  db.write((tx) => update_manager(tx, own, { edits: { recap: 'Written.' }, clock }));
  expect(update_chief_recap(db, { recap: 'Written.' }, now).recap_updated_at).toBe(now);
  expect(asked()).toEqual([null, null, null]);
});
