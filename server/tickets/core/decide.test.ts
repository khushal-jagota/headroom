import { afterEach, expect, test, vi } from 'vitest';
import { OWNER, CHIEF, PlannerError } from '../../core/contracts.ts';
import { JsonNumber, stringify_numeric_json } from '../../core/http/numeric_json.ts';
import { StoredTicketIntegrityError, type DecisionCommand } from '../contracts.ts';
import * as data from '../data/index.ts';
import { apply, lookup, parse_command } from './decide.ts';
import {
  fixture,
  create,
  propose,
  read,
  dump,
  now,
  worker,
  start_step,
} from '../../tests/ticket_fixture.ts';
import { apply as apply_ticket } from './apply.ts';

afterEach(() => vi.restoreAllMocks());
const state = (db: ReturnType<typeof fixture>) =>
  (dump(db) as [string, unknown][]).filter(([table]) => table !== 'api_operations');
function command(revision: number, decision: DecisionCommand['decision']): DecisionCommand {
  return {
    decision,
    field: 'what_changes',
    proposal_id: revision,
    ...(decision === 'approve'
      ? {
          next_holder: { kind: 'owner' as const, id: 'owner' },
          next_ceiling: 'implementation',
        }
      : {}),
    message: '  Exact note.\n\nUnicode café 🧭\nFinal line.  ',
  };
}

// Existing transition coverage does not prove immutable receipt recovery after later work.
test.each(['approve', 'send_back'] as const)(
  '%s replay preserves its original outcome and feedback',
  (decision) => {
    const db = fixture(),
      original = propose(db, create(db), 'Original');
    if (decision === 'send_back')
      db.write((tx) =>
        tx.run("UPDATE tickets SET conversation_id='c_decision_replay' WHERE id=?", [original.id]),
      );
    const body = { ...command(original.proposal_id, decision) };
    const result = db.write((tx) => apply(tx, original.id, 'lost-response', body, OWNER, now));
    expect(result.receipt).toMatchObject({ outcome: 'applied', message: body.message });
    if (decision === 'send_back') {
      const step = start_step(db, original.id)!.step_attempt!;
      db.write((tx) => {
        apply_ticket(tx, 'opener_dispatched', step.attempt_id, now);
        apply_ticket(tx, 'opener_outcome', step.attempt_id, { kind: 'delivered' }, now);
      });
    }
    const next = propose(db, read(db, original.id), 'A later proposal');
    const saved = state(db);
    expect(db.read((sql) => lookup(sql, original.id, 'lost-response', OWNER))).toEqual(result);
    const unavailable = vi.spyOn(data, 'load_ticket_for_write').mockImplementation(() => {
      throw new Error('workflow unavailable');
    });
    expect(db.write((tx) => apply(tx, original.id, 'lost-response', body, OWNER, now + 1))).toEqual(
      result,
    );
    unavailable.mockRestore();
    expect(state(db)).toEqual(saved);
    // The decision's note went on the attempt it opened, once.
    expect(
      db.read((sql) =>
        sql.all(
          "SELECT 1 FROM ticket_step_attempts a, json_each(a.decision_notes) n WHERE a.ticket_id=? AND json_extract(n.value,'$.operation_id')=?",
          [original.id, 'lost-response'],
        ),
      ),
    ).toHaveLength(1);
    const refused = db.write((tx) => apply(tx, next.id, 'stale', body, OWNER, now + 2));
    expect(refused.receipt?.outcome).toBe('refused');
    propose(db, next, 'Another proposal');
    expect(db.write((tx) => apply(tx, next.id, 'stale', body, OWNER, now + 3))).toEqual(refused);
  },
);

// Receipt identity must not reveal another actor's saved decision or merge null with omission.
test('private receipt identity preserves submitted keys and global ownership', () => {
  const db = fixture(),
    original = propose(db, create(db), 'Original');
  const body = { ...command(original.proposal_id, 'send_back') };
  delete body.message;
  db.write((tx) => apply(tx, original.id, 'private', body, OWNER, now));
  expect(db.read((sql) => lookup(sql, original.id, 'private', CHIEF))).toEqual({
    receipt_contract: 1,
    receipt: null,
  });
  expect(() =>
    db.read((sql) => lookup(sql, original.id, 'private', worker(original.id))),
  ).toThrowError(expect.objectContaining({ code: 'agent_forbidden' }));
  expect(() => db.write((tx) => apply(tx, original.id, 'private', body, CHIEF, now))).toThrowError(
    expect.objectContaining({ code: 'agent_forbidden', detail: {} }),
  );
  expect(() =>
    db.write((tx) => apply(tx, original.id, 'private', { ...body, message: null }, OWNER, now)),
  ).toThrow('different content');
  const other = propose(db, create(db), 'Other');
  expect(() => db.write((tx) => apply(tx, other.id, 'private', body, OWNER, now))).toThrow(
    'another Ticket',
  );
});

// A receipt failure must roll back canonical writes; a retained refusal needs a savepoint.
test.each(['receipt', 'business', 'integrity', 'operational'] as const)(
  '%s failure retains only admitted durable effects',
  (failure) => {
    const db = fixture(),
      original = propose(db, create(db), 'Original');
    const body = { ...command(original.proposal_id, 'approve') },
      before = state(db);
    if (failure === 'receipt')
      db.write((tx) =>
        tx.run(
          "CREATE TRIGGER refuse_receipt BEFORE INSERT ON api_operations BEGIN SELECT RAISE(ABORT, 'receipt disk failure'); END",
        ),
      );
    else {
      const real = data.accept_proposal;
      vi.spyOn(data, 'accept_proposal').mockImplementation((...args) => {
        real(...args);
        throw failure === 'integrity'
          ? new StoredTicketIntegrityError(original.id, 'test fault')
          : new PlannerError(
              failure === 'business' ? 'validation' : 'gateway_offline',
              'post-write refusal',
            );
      });
    }
    const run = () => db.write((tx) => apply(tx, original.id, 'atomic', body, OWNER, now));
    if (failure === 'business') expect(run().receipt?.outcome).toBe('refused');
    else expect(run).toThrow();
    expect(state(db)).toEqual(before);
    // The fixture's own approval of the Brief keeps its receipt too.
    expect(
      db.read((sql) => sql.all("SELECT * FROM api_operations WHERE operation_id='atomic'")),
    ).toHaveLength(failure === 'business' ? 1 : 0);
    if (failure === 'receipt') db.write((tx) => tx.run('DROP TRIGGER refuse_receipt'));
    vi.restoreAllMocks();
    expect(run().receipt?.outcome).toBe(failure === 'business' ? 'refused' : 'applied');
  },
);

// Exact JSON numeric kinds precede every write and retry.
test('command admission preserves integer digits and holder kinds', () => {
  const base = command(1, 'approve');
  for (const proposal_id of [true, null, '1', 0, new JsonNumber('1.0')])
    expect(() => parse_command({ ...base, proposal_id })).toThrow('positive integer');
  expect(() => parse_command({ ...base, next_holder: { kind: 'ticket', id: 't' } })).toThrow(
    'owner, chief, or manager',
  );
  expect(() => parse_command({ ...base, edited_body: 'Edited proposal' })).toThrow(
    'unknown decision command fields',
  );
  expect(() => parse_command({ ...base, kickoff_title: 'Other Stage' })).toThrow('Brief approval');
  expect(() =>
    parse_command({ ...command(1, 'send_back'), field: 'brief', kickoff_title: 'Sent back' }),
  ).toThrow('unknown decision command fields');
  const revision = 900719925474099312345n;
  const db = fixture(),
    original = propose(db, create(db), 'Original');
  const result = db.write((tx) =>
    apply(
      tx,
      original.id,
      'large',
      { ...base, proposal_id: new JsonNumber(String(revision)) },
      OWNER,
      now,
    ),
  );
  expect(result.receipt?.outcome).toBe('refused');
  expect(stringify_numeric_json(result)).toContain('"proposal_id":' + revision);
  expect(db.read((sql) => lookup(sql, original.id, 'large', OWNER))).toEqual(result);
});

// The command body reads whole numbers as JsonNumber, so a video's size must still pass admission.
test('command admission accepts an upload piece with a size and refuses a half size', () => {
  const base = { ...command(1, 'send_back'), message: '' };
  const piece = { piece: 'attachment_upload', upload_id: 'vu_1' };
  const size = { width: new JsonNumber('160'), height: new JsonNumber('96') };
  expect(() => parse_command({ ...base, attachments: [] })).toThrow(
    'revision guidance must be non-empty',
  );
  expect(() => parse_command({ ...base, attachments: [{ ...piece, ...size }] })).not.toThrow();
  expect(() => parse_command({ ...base, attachments: [{ ...piece, width: size.width }] })).toThrow(
    'image or file piece',
  );
});
