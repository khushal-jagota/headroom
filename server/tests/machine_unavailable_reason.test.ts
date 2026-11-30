import { expect, test } from 'vitest';
import { fixture } from './ticket_fixture.ts';
import { NEEDS_UPDATE, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { record_refusal } from '../executor/home_presence_store.ts';
import { machine_unavailable_reason } from '../tickets/locale_configuration.ts';

const identity = {
  protocol_version: 18,
  application_revision: 'old-revision',
  spool_format_version: 5,
  executor_incarnation: '22222222-2222-4222-8222-222222222222',
  connection_generation: 0,
};

// Risk: the reason for any external machine reads the original Mac's presence and says "Mac".
// Gap: the acceptance cases cover waits for machines that return, never a refusal on a second
// external machine, which is where the original Mac's state and words used to leak in.
test('each machine reason names that machine and reads only its own refusal', () => {
  const database = fixture();
  const build_host = '66666666-6666-4666-8666-666666666666';
  database.write((tx) => {
    tx.run("INSERT INTO machines VALUES (?,'Build host','server','cyan',0)", [build_host]);
    record_refusal(
      tx,
      {
        reason: NEEDS_UPDATE,
        peer_identity: identity,
        server_identity: {
          ...identity,
          application_revision: 'new-revision',
          protocol_version: 19,
        },
        refused_at_ms: 1000,
      },
      build_host,
    );
  });
  const original = database.read(
    (sql) =>
      sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [
        ORIGINAL_MAC_MACHINE_ID,
      ])!.name,
  );
  database.read((sql) => {
    expect(machine_unavailable_reason(build_host, sql)).toMatch(
      /^Build host needs an update: Build host old-revision \(protocol 18, outbox 5\); server new-revision/,
    );
    expect(machine_unavailable_reason(ORIGINAL_MAC_MACHINE_ID, sql)).toBe(
      `Waiting for ${original}`,
    );
  });
});
