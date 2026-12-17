/**
 * Writes `ios/PanelsTests/Fixtures/conversation-wire.json` from the server's current code.
 * Run it when `tests/phone_wire_corpus.test.ts` says that the file is out of date.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDatabase,
  createDatabaseFromSeed,
  type ApplicationSchemaSeed,
} from '../../../core/database/index.ts';
import { seed_home_machine_row } from '../../../environments/bootstrap.ts';
import { PHONE_WIRE_FIXTURE_PATH, phone_wire_corpus } from '../testing/phone_wire_corpus.ts';

const root = resolve(import.meta.dirname, '../../../..');
const schema = JSON.parse(
  readFileSync(resolve(root, 'server/core/database/application_schema.json'), 'utf8'),
) as ApplicationSchemaSeed;
const folder = mkdtempSync(join(tmpdir(), 'panels-phone-wire-'));
try {
  const path = join(folder, 'corpus.sqlite');
  // A conversation belongs to a machine, so the home machine's row comes first.
  createDatabaseFromSeed(path, schema, seed_home_machine_row).close();
  const database = createDatabase(path);
  try {
    const corpus = phone_wire_corpus(database);
    writeFileSync(resolve(root, PHONE_WIRE_FIXTURE_PATH), JSON.stringify(corpus, null, 1) + '\n');
  } finally {
    database.close();
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
