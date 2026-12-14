import { mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { setup } from '../../tests/conversation_core_fixture.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../lifecycle/configuration.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { AcpLauncher } from '../acp/client.ts';
import { hermes_agent_driver } from './driver.ts';
import { check_resume, executor } from './runtime.ts';

// Matching ACP IDs can hide a rotation committed only in the WAL. A normal refusal
// would remove the original messages from the durable queue.
test('a compression split blocks launch and keeps the queue in order across restart', async () => {
  const f = setup();
  const home = f.database_path + '-agent';
  mkdirSync(home);
  const environment = { HERMES_HOME: home };
  const path = join(home, 'state.db');
  const db = new DatabaseSync(path);
  let before;
  const shutdown = (fixture: typeof f) =>
    fixture.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE sessions(id TEXT,source TEXT,end_reason TEXT,parent_session_id TEXT);
      INSERT INTO sessions VALUES ('original','acp',NULL,NULL), ('branch','acp',NULL,'original');
      PRAGMA wal_checkpoint(TRUNCATE);`);
    await check_resume('original', environment);
    db.exec("UPDATE sessions SET end_reason='compression' WHERE id='original'");
    const files = () => ['', '-wal', '-shm'].map((suffix) => readFileSync(path + suffix));
    const original = files();
    const child_processes = new ChildProcesses();
    const one_shot_children = new OneShotChildren(child_processes);
    await f.start();
    const state = f.core.conversation_state('core')!;
    const instance = f.core.options.backend_registry.require_live(state.record.backend_key);
    Object.assign(instance, {
      capabilities: hermes_agent_driver.capabilities,
      child_factory: executor.child_factory({
        environment,
        home,
        executable: '/unused',
        panels_server_url: '',
        child_processes,
        one_shot_children,
        worker_supervision: uncontained_worker_supervision(one_shot_children),
      }),
    });
    const launch = vi
      .spyOn(AcpLauncher.prototype, 'start')
      .mockRejectedValue(new Error('unexpected launch'));
    f.database.write((tx) =>
      f.store.update_session_in_transaction(tx, 'core', { vendor_session_cursor: 'original' }),
    );
    state.record = f.store.read_conversation('core')!;
    state.stop_hold = 'pending';
    await f.send('first', 'one');
    await f.send('second', 'two');
    before = await f.core.held_prompts('core');
    expect(before.map((row) => row.sender_message_id)).toEqual(['one', 'two']);
    state.stop_hold = null;
    await f.core.drain_held_prompts(state);
    expect(launch).not.toHaveBeenCalled();
    expect(files()).toEqual(original);
    expect(f.store.read_events_after('core', 0)).toMatchObject([
      {
        kind: 'system_notice',
        payload: { notice_text: expect.stringContaining('during compression') },
      },
    ]);
    expect(await f.core.held_prompts('core')).toEqual(before);
  } finally {
    db.close();
    await shutdown(f);
  }
  const reopened = setup({ restart_of: f.database });
  try {
    expect(await reopened.core.held_prompts('core')).toEqual(before);
  } finally {
    await shutdown(reopened);
  }
});
