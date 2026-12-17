import { conversation_view_changes } from '../conversation/views/routes.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import type { ConversationEventKind } from '../conversation/events.ts';
import { ConversationAccess, ResolvedConversationStart } from '../conversation/contracts.ts';
import { ConversationStorePrimitives } from '../conversation/record/data/store.ts';
import { read_page } from '../conversation/views/data/storage.ts';
import { fixture as database_fixture } from './ticket_fixture.ts';

interface FixtureEvent {
  sequence: number;
  kind: ConversationEventKind;
  payload: unknown;
  created_at: number;
}
interface Fixture {
  name: string;
  stopped: boolean;
  events: FixtureEvent[];
}
interface Oracle {
  source_sha256: string;
  fixtures: {
    name: string;
    pages: Record<'focus' | 'full', unknown>;
  }[];
}
const root = resolve(import.meta.dirname, '../..');
const source = readFileSync(resolve(root, 'server/conversation/views/conversation_views.json'));
const fixtures = JSON.parse(source.toString()) as Fixture[];
const oracle = JSON.parse(
  readFileSync(resolve(root, 'server/conversation/views/fixture_oracle.json'), 'utf8'),
) as Oracle;
// The same ten event histories must still produce the original wire pages.
test('the existing conversation fixtures match both lens pages', () => {
  expect(createHash('sha256').update(source).digest('hex')).toBe(oracle.source_sha256);
  expect(fixtures.map((value) => value.name)).toEqual(oracle.fixtures.map((value) => value.name));
  for (let index = 0; index < fixtures.length; index++) {
    const fixture = fixtures[index];
    const expected = oracle.fixtures[index];
    const database = database_fixture();
    const store = new ConversationStorePrimitives(database, { integer_now: () => 100 });
    store.create_conversation(
      new ResolvedConversationStart({
        conversation_id: 'fixture',
        backend_key: parse_backend_instance_id('codex'),
        model: 'fixture-model',
        reasoning_effort: null,
        role_materials: null,
        workspace_folder: '/fixture',
        access: ConversationAccess.full,
      }),
    );
    database.write((tx) => {
      for (const row of fixture.events) {
        const encoded = JSON.stringify(row.payload);
        tx.run(
          'INSERT INTO conversation_events (conversation_id,sequence,kind,payload,created_at) VALUES (?,?,?,?,?)',
          ['fixture', row.sequence, row.kind, encoded, row.created_at],
        );
      }
      tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
        fixture.events.at(-1)?.sequence ?? 0,
        'fixture',
      ]);
    });
    database.read((sql) => {
      for (const lens of ['focus', 'full'] as const) {
        expect(
          read_page(sql, 'fixture', lens, { stopped: fixture.stopped }),
          `${fixture.name}: ${lens}`,
        ).toEqual(expected.pages[lens]);
      }
    });
  }
});

// A late task end and a retry affect older pages outside the turn batch.
// Reuse the same database to compare the live frame with a fresh read.
test('a later turn can change a task and remove a refusal outside the page', () => {
  const database = database_fixture();
  const id = 'archive';
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at) VALUES(?,'codex','garden','full',205,1)",
      [id],
    );
    const add = (seq: number, kind: string, payload: unknown) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
        id,
        seq,
        kind,
        JSON.stringify(payload),
        seq,
      ]);
    add(1, 'background_task_started', { task_id: 'plant', task_description: 'Plant' });
    add(2, 'prompt_delivery_uncertain', {
      mode: 'queue',
      content: [{ piece: 'text', text: 'Send' }],
      sender_label: 'Panels',
      failure_detail: 'lost',
    });
    for (let i = 3; i <= 203; i++)
      add(i, 'turn_ended', { ending: i === 3 ? 'failed' : 'completed', error_summary: null });
    add(204, 'background_task_ended', {
      task_id: 'plant',
      task_description: 'Plant',
      task_status: 'completed',
    });
    add(205, 'prompt', {
      mode: 'queue',
      content: [{ piece: 'text', text: 'Send' }],
      sender_label: 'owner',
      reconciles_sequence: 2,
    });
  });
  database.read((sql) => {
    // A long stretch of silent turns must not cut off the last failure in Focus.
    expect(read_page(sql, id, 'focus').items.map((item) => item.key)).toEqual([
      'e1',
      'e3',
      'e205',
      'turn:e205',
    ]);
    const recent = read_page(sql, id, 'full');
    const middle = read_page(sql, id, 'full', { cursor: recent.older });
    const first = read_page(sql, id, 'full', { cursor: middle.older });
    expect(first.items.map((item) => item.key)).toEqual(['e1', 'e3', 'e4', 'e5']);
    expect(read_page(sql, id, 'full', { cursor: first.newer, direction: 'newer' })).toEqual(middle);
    const changes = conversation_view_changes(sql, id, 'full', 203, [], {
      stopped_without_ending: false,
    } as Parameters<typeof conversation_view_changes>[5]);
    expect(changes?.removed_keys).toContain('e2');
    // Focus never showed the failed system prompt. Its removal cannot invalidate the timeline.
    const focus = conversation_view_changes(sql, id, 'focus', 203, [], {
      stopped_without_ending: false,
    } as Parameters<typeof conversation_view_changes>[5]);
    expect(focus?.invalidated_scopes).toEqual([]);
    expect(changes?.upserts).toContainEqual(first.items[0]);
    expect(first.items[0]).toMatchObject({ body: { value: { task_status: 'completed' } } });
  });
});
