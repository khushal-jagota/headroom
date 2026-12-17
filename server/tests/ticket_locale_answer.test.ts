// A stale locale in either Ticket detail or navigation can prevent clients from recognizing
// an external machine. Check both read paths against the same seed database.
import { seed_machine_lease } from '../machines/fixture.ts';
import { expect, test } from 'vitest';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { derive } from '../navigation/data/derivation.ts';
import { SCHEMA_VERSION } from '../navigation/contracts.ts';
import { ticket_json } from '../tickets/views.ts';
import { create, fixture, read } from './ticket_fixture.ts';

test('Ticket detail and navigation expose the stored machine locale', () => {
  const database = fixture();
  database.write((tx) =>
    tx.run("INSERT INTO navigation_meta VALUES(1,'locale',?,'locale-epoch',0)", [SCHEMA_VERSION]),
  );
  database.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID, 0));
  const external = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const home = create(database, {});
  expect(
    database.read((sql) =>
      sql.all('SELECT locale FROM tickets WHERE id IN (?,?) ORDER BY id=?', [
        external.id,
        home.id,
        home.id,
      ]),
    ),
  ).toEqual([{ locale: 'external' }, { locale: 'vps' }]);
  expect(ticket_json(read(database, external.id)).locale).toBe('external');
  expect(ticket_json(read(database, home.id)).locale).toBe('vps');
  const record = database.read((sql) => derive(sql, ['ticket', external.id])).records[0]!;
  expect((record.value as { locale: string }).locale).toBe('external');
});
