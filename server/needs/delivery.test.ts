/**
 * Batching against Mac mailbox custody. A notice submission is one recipient-ledger row. The
 * behavior suite proves the local path; this proves the mailbox path that it does not reach: a
 * submission placed in a mailbox, or held behind a running turn, keeps its notices in flight, and
 * only the ledger's settle finishes or reopens them.
 */
import { expect, test } from 'vitest';
import { setup } from '../tests/conversation_core_fixture.ts';
import {
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryUncertain,
} from '../conversation/contracts.ts';
import {
  decode_recipient_message,
  finish_recipient_delivery,
  mark_recipient_attempt,
} from '../message_delivery/data/recipient_deliveries.ts';
import type { Database } from '../core/database/index.ts';

function seed_notices(database: Database, submission_id: string): void {
  database.write((tx) => {
    for (const [key, kind] of [
      [`review_notice:t_a:1:manager:m`, 'review_notice'],
      [`turn_failure_notice:c:7`, 'turn_failure_notice'],
    ])
      tx.run(
        "INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,submission_id,created_at,updated_at) VALUES (?,?,NULL,'manager','m','s','in_flight',?,1,1)",
        [key, kind, submission_id],
      );
  });
}
const states = (database: Database) =>
  database.read((sql) =>
    sql.all<{ need_key: string; state: string; not_before: number | null }>(
      'SELECT need_key,state,not_before FROM needs ORDER BY need_key',
    ),
  );

test('a notice held in a Mac mailbox stays in flight until the ledger settles it', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  const submission_id = 'notice_mailbox';
  seed_notices(f.database, submission_id);
  await f.send('notices', submission_id);
  try {
    const held = f.database.read((sql) =>
      sql.get<{ submission_id: string; attempt_id: string; payload: string }>(
        'SELECT submission_id,attempt_id,payload FROM recipient_deliveries WHERE submission_id=?',
        [`core:${submission_id}`],
      ),
    )!;
    const message = f.database.read((sql) => decode_recipient_message(sql, 'core', held.payload));
    // Placed in a mailbox, then held again behind the turn: no outcome yet.
    const [dispatch] = mark_recipient_attempt(f.database, 'core', [message], 2, 'mailbox');
    finish_recipient_delivery(f.database, held, new PromptDeliveryQueued({ queue_position: 1 }));
    expect(states(f.database).map((row) => row.state)).toEqual(['in_flight', 'in_flight']);
    // The machine cannot say whether it arrived. The notices are not sent again: the derived one
    // is kept as done, and the written one has nothing left to do.
    finish_recipient_delivery(f.database, dispatch!, new PromptDeliveryUncertain());
    expect(states(f.database)).toEqual([
      { need_key: 'review_notice:t_a:1:manager:m', state: 'done', not_before: null },
    ]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

test('a notice the conversation refuses opens again after the retry wait', async () => {
  const f = setup();
  await f.start();
  await f.send('running');
  const submission_id = 'notice_refused';
  seed_notices(f.database, submission_id);
  await f.send('notices', submission_id);
  try {
    const held = f.database.read((sql) =>
      sql.get<{ submission_id: string; attempt_id: string }>(
        'SELECT submission_id,attempt_id FROM recipient_deliveries WHERE submission_id=?',
        [`core:${submission_id}`],
      ),
    )!;
    finish_recipient_delivery(
      f.database,
      held,
      new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
    );
    const rows = states(f.database);
    expect(rows.map((row) => row.state)).toEqual(['open', 'open']);
    expect(rows.every((row) => row.not_before !== null)).toBe(true);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
