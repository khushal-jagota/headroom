// Distinct risk: installed iPhone builds 16 and 17 compare a Ticket's locale with `macos`. If an
// external Ticket's stored `external` reached them, every external Ticket would show "activity
// unknown". No other test reads an external Ticket through both API forms that the iPhone reads:
// the Ticket detail and the navigation record. Real seed database, no server.
import { expect, test } from 'vitest';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { derive } from '../navigation/data/derivation.ts';
import { SCHEMA_VERSION } from '../navigation/contracts.ts';
import { ticket_json } from '../tickets/views.ts';
import { create, fixture, read } from './ticket_fixture.ts';

test('an external Ticket stores external and the API still answers macos', () => {
  const database = fixture();
  database.write((tx) =>
    tx.run("INSERT INTO navigation_meta VALUES(1,'locale',?,'locale-epoch',0)", [SCHEMA_VERSION]),
  );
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
  expect(ticket_json(read(database, external.id)).locale).toBe('macos');
  expect(ticket_json(read(database, home.id)).locale).toBe('vps');
  const record = database.read((sql) => derive(sql, ['ticket', external.id])).records[0]!;
  expect((record.value as { locale: string }).locale).toBe('macos');
});
