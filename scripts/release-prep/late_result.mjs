// Run via isolated_unit.py probe after the candidate admits writes and before rebuild ends.
// The only write target is a fresh, unassigned synthetic conversation in this private trial.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [port, sha] = process.argv.slice(2);
assert.match(port, /^[1-9][0-9]{0,4}$/);
assert.ok(Number(port) <= 65535 && port !== '8767');
assert.match(sha, /^[0-9a-f]{40}$/);
const base = 'http://127.0.0.1:' + port;
const root = process.cwd();
assert.ok(root.startsWith('/run/user/' + process.getuid() + '/') && existsSync('shim/isolation.json'));
assert.equal(realpathSync('app'), resolve('.release-' + sha));
assert.equal(realpathSync('data/planner.db'), resolve('data/planner.db'));
const server = (name) => import(pathToFileURL(resolve('app/server', name)).href);
const { createDatabase } = await server('core/database/index.ts');
const { ConversationStore } = await server('conversation/record/data/store.ts');
const { ToolCallFinishedEventPayload } = await server('conversation/events.ts');
const status = await fetch(base + '/api/updates').then((r) => r.json());
assert.ok(status.writes_admitted && status.app_sha === sha && !existsSync('data/update-barrier.json'));
const db = createDatabase(resolve('data/planner.db'));
const store = new ConversationStore(db);
const id = 'zz-rehearsal-' + randomUUID();
const progress = (sql) => sql.get(
  'SELECT version,through_sequence FROM conversation_fact_state WHERE conversation_id=?', [id]);
try {
  const backlog = db.read((sql) => sql.get(
    'SELECT count(*) AS n FROM conversations LEFT JOIN conversation_fact_state USING(conversation_id) ' +
    'WHERE latest_sequence>0 AND (version IS NOT 1 OR through_sequence<latest_sequence)').n);
  assert.ok(backlog > 0);
  let n = 0;
  db.write((tx) => {
    tx.run("INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at) VALUES(?,'codex','garden','full',0,1)", [id]);
    const add = (kind, body) => tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)',
      [id, ++n, kind, JSON.stringify(body), n]);
    add('agent_turn_started', { reason: 'Harvest' });
    add('tool_call_started', { tool_call_id: 'orchard', title: 'Bash', tool_kind: 'execute', detail: '{"command":"ls"}' });
    for (let i = 0; i < 8192; ++i) add('system_notice', { notice_text: 'Water' });
    add('turn_ended', { ending: 'completed' });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [n, id]);
  });
  const until = Date.now() + 1200000;
  let checkpoint;
  while (Date.now() < until) {
    const state = db.read(progress);
    if (state?.through_sequence >= 2 && !checkpoint) {
      db.write((tx) => {
        const { version, through_sequence } = progress(tx);
        assert.equal(version, 1);
        assert.ok(through_sequence < n);
        checkpoint = through_sequence;
        const written = store.append_in_transaction(tx, id, [new ToolCallFinishedEventPayload({
          tool_call_id: 'orchard', tool_call_status: 'failed', detail: 'late',
        })]);
        assert.equal(written[0].sequence, n + 1);
      });
    }
    if (state?.through_sequence === n + 1) break;
    await delay(15);
  }
  assert.ok(checkpoint);
  assert.deepEqual(db.read(progress), { version: 1, through_sequence: n + 1 });
  const linked = db.read((sql) => sql.all(
    'SELECT sequence,outcome FROM conversation_fact_items WHERE conversation_id=? AND result_sequence=?', [id, n + 1]));
  assert.deepEqual(linked, [{ sequence: 2, outcome: 'failed' }]);
  console.log('Late result linked once', backlog, checkpoint, n + 1);
} finally {
  db.close();
}
