import { WriteAdmission } from '../environments/write_admission.ts';
import { FACTS_VERSION } from '../conversation/record/data/facts.ts';
import {
  build_facts_batch,
  start_facts_rebuild,
} from '../conversation/record/data/rebuild_facts.ts';
import { HISTORY_PAGE_ITEMS } from '../conversation/views/configuration.ts';
import type { ViewHistoryScope } from '../conversation/views/contracts.ts';
import { conversation_view_changes } from '../conversation/views/routes.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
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
test('raw and saved conversation histories match both lens pages, paging and late results', () => {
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
    const pages = () =>
      database.read((sql) =>
        (['focus', 'full'] as const).map((lens) =>
          read_page(sql, 'fixture', lens, { stopped: fixture.stopped }),
        ),
      );
    const raw = pages();
    expect(raw, fixture.name).toEqual([expected.pages.focus, expected.pages.full]);
    database.write((tx) => build_facts_batch(tx, 'fixture'));
    expect(pages(), fixture.name).toEqual(raw);
  }
  compare_history();
});

// Crossing the backfill watermark must not change any cursor, result or live frame.
function compare_history() {
  const database = database_fixture();
  const id = 'orchard';
  let n = 0;
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at) VALUES(?,'codex','garden','full',0,1)",
      [id],
    );
    const add = (kind: string, payload: unknown) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
        id,
        ++n,
        kind,
        JSON.stringify(payload),
        n,
      ]);
    add('agent_turn_started', { reason: 'Harvest' });
    for (let i = 0; i < 2 * HISTORY_PAGE_ITEMS + 3; i++) {
      if (i === HISTORY_PAGE_ITEMS) {
        add('plan_updated', { entries: [{ text: 'Harvest', status: 'in_progress' }] });
        add('dangerous_mode_released', { ask_id: 'basket' });
        add('explicit_reply_missing', { prompt_sender: { kind: 'owner', id: 'owner' } });
      }
      const tool_call_id = 'tree' + i;
      add('tool_call_started', {
        tool_call_id,
        title: 'Bash',
        tool_kind: 'execute',
        detail: '{"command":"ls"}',
      });
      if (i !== 10)
        add('tool_call_finished', {
          tool_call_id,
          tool_call_status: i === 25 ? 'failed' : 'completed',
          detail: 'result',
        });
    }
    for (let i = 0; i < HISTORY_PAGE_ITEMS + 1; i++) add('system_notice', { notice_text: 'Water' });
    // Neither a repeated result nor a reused call ID can hide an earlier failed send.
    const send = {
      tool_call_id: 'send',
      title: 'Bash',
      tool_kind: 'execute',
      detail: '{"command":"panels send-message --chief"}',
    };
    add('tool_call_started', send);
    const failed = { tool_call_id: 'send', tool_call_status: 'failed', detail: 'no route' };
    add('tool_call_finished', failed);
    add('tool_call_started', { ...send, tool_call_id: 'reused' });
    add('tool_call_started', { ...send, tool_call_id: 'reused', detail: '{"command":"ls"}' });
    add('tool_call_finished', { ...failed, tool_call_id: 'reused' });
    add('message_to_owner', {
      sender: { kind: 'ticket', id: 'w' },
      sender_label: 'Worker',
      recipient: { kind: 'owner', id: 'owner' },
      content: [{ piece: 'text', text: 'Another message' }],
    });
    add('tool_call_finished', failed);
    add('turn_ended', { ending: 'completed' });
    add('tool_call_finished', {
      tool_call_id: 'tree10',
      tool_call_status: 'failed',
      detail: 'late',
    });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [n, id]);
  });
  const pages = () =>
    database.read((sql) =>
      (['focus', 'full'] as const).map((lens) => {
        const scopes: ViewHistoryScope[] = [
          { kind: 'timeline', key: null },
          { kind: 'turn', key: 'turn:e1' },
          { kind: 'work_group', key: 'work:e2' },
        ];
        const pages = scopes.map((scope) => {
          const newest = read_page(sql, id, lens, { scope });
          const result = [newest];
          while (result.at(-1)!.older)
            result.push(read_page(sql, id, lens, { scope, cursor: result.at(-1)!.older }));
          if (scope.kind !== 'turn') expect(result.length).toBeGreaterThan(1);
          if (result.length > 1)
            expect(
              read_page(sql, id, lens, { scope, cursor: result[1].newer, direction: 'newer' }),
            ).toEqual(newest);
          return result;
        });
        const changes = conversation_view_changes(
          sql,
          id,
          lens,
          n - 1,
          scopes.map((scope) => ({
            scope,
            first: { sequence: 1, slot: 0 },
            last: { sequence: n, slot: 1 },
          })),
          { stopped_without_ending: false } as Parameters<typeof conversation_view_changes>[5],
        );
        expect(changes?.upserts).toContainEqual(
          expect.objectContaining({
            key: 'e22',
            body: expect.objectContaining({ value: expect.objectContaining({ detail: 'late' }) }),
          }),
        );
        return { pages, changes };
      }),
    );
  const raw = pages();
  expect(database.write((tx) => build_facts_batch(tx, id))).toBe(true);
  expect(pages()).toEqual(raw);
  while (database.write((tx) => build_facts_batch(tx, id))) {
    /* resume */
  }
  expect(
    database.read((sql) =>
      sql.get(
        "SELECT result_sequence,outcome FROM conversation_fact_items WHERE sequence=22 AND conversation_id='orchard'",
      ),
    ),
  ).toEqual({ result_sequence: n, outcome: 'failed' });
  expect(pages()).toEqual(raw);
  database.write((tx) => tx.run('UPDATE conversation_fact_state SET version=0'));
  // Only lock conflicts get a short, silent retry. A full disk must not
  // monopolize the writer or strand the cursor after the disk recovers.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const admission = new WriteAdmission(null);
  const failures = [
    'SQLITE_BUSY_SNAPSHOT',
    'SQLITE_LOCKED',
    'SQLITE_FULL',
    'SQLITE_IOERR_WRITE',
    'SQLITE_NOTADB',
  ];
  let attempts = 0;
  const stop = start_facts_rebuild(
    {
      ...database,
      write(work, options) {
        const code = failures[attempts++];
        if (code) throw Object.assign(new Error(code), { code });
        return database.write(work, options);
      },
    },
    admission,
  );
  try {
    vi.advanceTimersByTime(0);
    for (const [i, delay] of [50, 50, 1000, 2000, 4000].entries()) {
      expect(admission.drained).toBe(true);
      if (i < 2) expect(log).not.toHaveBeenCalled();
      else
        expect(log).toHaveBeenLastCalledWith(
          'Conversation facts rebuild failed',
          id,
          expect.objectContaining({ code: failures[i] }),
        );
      vi.advanceTimersByTime(delay - 1);
      expect(attempts).toBe(i + 1);
      vi.advanceTimersByTime(1);
      expect(attempts).toBe(i + 2);
    }
    expect(log).toHaveBeenCalledTimes(3);
    vi.runAllTimers();
    expect(
      database.read((sql) =>
        sql.get(
          'SELECT version,through_sequence FROM conversation_fact_state WHERE conversation_id=?',
          [id],
        ),
      ),
    ).toEqual({ version: FACTS_VERSION, through_sequence: n });
    expect(pages()).toEqual(raw);
  } finally {
    stop();
    log.mockRestore();
    vi.useRealTimers();
  }
}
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
