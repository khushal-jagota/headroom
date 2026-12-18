// Seed the synthetic remote machine and allowance in the probe's fresh database.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, dbPath] = process.argv.slice(2);
assert.equal(process.env.PLAN_TEST_MODE, '1');
assert.equal(dbPath, process.env.PLAN_DB_PATH);
const load = (path) => import(pathToFileURL(join(checkout, 'server', path)).href);
const { createDatabase } = await load('core/database/index.ts');
const { BackendStateStore } = await load('conversation/backend_state.ts');
const { usage_window } = await load('conversation/backend_usage/logic/windows.ts');
const { seed_original_mac_rows } = await load('machines/testing/original_mac.ts');
// Homes that check driver support at Ticket creation need the remote machine's report.
// Older releases predate both the check and this fixture.
const machine = existsSync(join(checkout, 'server/machines/fixture.ts'))
  ? await load('machines/fixture.ts')
  : null;
const { ORIGINAL_MAC_MACHINE_ID } = await load('execution_identity.ts');
const db = createDatabase(dbPath);
try {
  db.write((tx) => {
    seed_original_mac_rows(tx);
    machine?.seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID, 0);
  });
  new BackendStateStore(db).keep_successful_usage(
    {
      backend_key: 'claude',
      outcome: 'succeeded',
      detail: null,
      observed_at: new Date(),
      windows: [usage_window({
        id: 'seven_day',
        kind: 'seven_day',
        model_scope: null,
        used_percent: 55.5,
        resets_at: null,
      })],
    },
    undefined,
    { account_label: 'Probe allowance', account_detail: null },
  );
} finally {
  db.close();
}
