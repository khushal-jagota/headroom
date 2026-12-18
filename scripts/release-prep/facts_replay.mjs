// Run only after schema_timed.mjs on an offline, disposable copy of the sanitized seed.
// Usage: APP/node/bin/node facts_replay.mjs APP HISTORY_JSON
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [app, history] = process.argv.slice(2);
const dbPath = resolve(import.meta.dirname, '../../.release-checks/replay/planner.db');
assert.equal(realpathSync(dbPath), dbPath);
assert.equal(statSync(dbPath).nlink, 1);
const server = (name) => import(pathToFileURL(resolve(app, 'server', name)).href);
const { createDatabase } = await server('core/database/index.ts');
const { build_facts_batch } = await server('conversation/record/data/rebuild_facts.ts');
const { ConversationStore } = await server('conversation/record/data/store.ts');
const { ToolCallFinishedEventPayload } = await server('conversation/events.ts');
const { read_page } = await server('conversation/views/data/storage.ts');
const { largest } = JSON.parse(readFileSync(history, 'utf8'));
const id = 'zz-rehearsal-' + randomUUID();
const db = createDatabase(dbPath);
const store = new ConversationStore(db);

function pages(cid) {
  return db.read((sql) => {
    const all = [];
    for (const lens of ['focus', 'full', 'team']) {
      const timeline = read_page(sql, cid, lens, {});
      const scopes = [timeline.scope];
      if (lens === 'full') {
        let segment = timeline;
        while (segment) {
          for (const row of segment.items) {
            if (!['turn', 'work_group'].includes(row.kind)) continue;
            const seq = row.order.sequence;
            if (cid === id ? seq <= 2 : seq >= largest.first && seq <= largest.last)
              scopes.push({ kind: row.kind, key: row.key });
          }
          segment = segment.older ? read_page(sql, cid, lens, { cursor: segment.older }) : null;
        }
        assert.ok(scopes.length > 1);
      }
      for (const scope of scopes) {
        let page = read_page(sql, cid, lens, { scope });
        all.push(page);
        while (page.older) {
          const older = read_page(sql, cid, lens, { scope, cursor: page.older });
          assert.ok(older.newer);
          const back = read_page(sql, cid, lens, { scope, cursor: older.newer, direction: 'newer' });
          const n = Math.min(back.items.length, page.items.length);
          assert.ok(n);
          assert.deepEqual(back.items.slice(0, n), page.items.slice(0, n));
          all.push(older);
          page = older;
        }
      }
    }
    return all;
  });
}

function rebuild(cid) {
  return db.write((tx) => build_facts_batch(tx, cid));
}

try {
  assert.equal(db.read((sql) => sql.get('SELECT count(*) AS n FROM conversation_fact_state').n), 0);
  const raw = pages(largest.id);
  let batches = 0;
  while (rebuild(largest.id)) {
    assert.deepEqual(pages(largest.id), raw);
    ++batches;
  }
  assert.ok(batches);
  assert.deepEqual(pages(largest.id), raw);
  console.log('Largest turn, equal partial states:', batches, 'pages per state:', raw.length);
  let n = 0;
  db.write((tx) => {
    tx.run("INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at) VALUES(?,'codex','garden','full',0,1)", [id]);
    const add = (kind, body) => tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)',
      [id, ++n, kind, JSON.stringify(body), n]);
    add('agent_turn_started', { reason: 'Harvest' });
    for (let i = 0; i < 203; ++i) {
      const tool_call_id = 'tree' + i;
      add('tool_call_started', { tool_call_id, title: 'Bash', tool_kind: 'execute', detail: '{"command":"ls"}' });
      if (i !== 10) add('tool_call_finished', { tool_call_id, tool_call_status: 'completed', detail: 'done' });
    }
    for (let i = 0; i < 110; i++) add('system_notice', { notice_text: 'Water' });
    add('turn_ended', { ending: 'completed' });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [n, id]);
  });
  const initial = pages(id);
  assert.ok(initial.some((page) => page.older && page.scope.kind === 'work_group'));
  assert.ok(rebuild(id));
  assert.deepEqual(pages(id), initial);
  db.write((tx) => {
    const state = tx.get('SELECT through_sequence FROM conversation_fact_state WHERE conversation_id=?', [id]);
    assert.ok(state.through_sequence >= 22 && state.through_sequence < n);
    const written = store.append_in_transaction(tx, id, [new ToolCallFinishedEventPayload({
      tool_call_id: 'tree10', tool_call_status: 'failed', detail: 'late',
    })]);
    assert.equal(written[0].sequence, n + 1);
  });
  const changed = pages(id);
  assert.ok(changed.some((page) => page.items.some((row) => row.key === 'e22' && row.body?.value?.detail === 'late')));
  while (rebuild(id)) assert.deepEqual(pages(id), changed);
  assert.deepEqual(pages(id), changed);
  const linked = db.read((sql) => sql.all(
    'SELECT sequence,outcome FROM conversation_fact_items WHERE conversation_id=? AND result_sequence=?', [id, n + 1]));
  assert.deepEqual(linked, [{ sequence: 22, outcome: 'failed' }]);
  for (const cid of [largest.id, id]) {
    const final = db.read((sql) => sql.get(
      'SELECT version,through_sequence,latest_sequence FROM conversations JOIN conversation_fact_state USING(conversation_id) WHERE conversation_id=?', [cid]));
    assert.equal(final.version, 1);
    assert.equal(final.through_sequence, final.latest_sequence);
  }
  console.log('Late result linked once, pages:', changed.length, 'older and newer pairs:', changed.filter((p) => p.older).length);
} finally {
  db.close();
}
