import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { registerArea } from '../../core/authority/register.ts';
import { buildClock } from '../../core/clock.ts';
import { loadConfig } from '../../core/config.ts';
import { createDatabase } from '../../core/database/index.ts';
import { conversation_message_search_step } from '../../core/database/schema_steps/ts_20261215_conversation_message_search.ts';
import { installCompatibility } from '../../core/http/compatibility.ts';
import { OneShotChildren } from '../../lifecycle/owned_processes.ts';
import { launch_headers } from '../../testing/launch_identity.ts';
import { createConversationSearchRoutes } from './routes.ts';
import { search_query, type SearchResults } from './contracts.ts';
import { search_messages } from './read.ts';

function stored_prompt(
  text: string,
  sender_label = 'owner',
  sender?: { kind: string; id: string },
) {
  return JSON.stringify({ content: [{ piece: 'text', text }], sender_label, sender });
}

const DAY = Date.parse('2026-12-10T00:00:00Z') / 1000;

function indexed_fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'panels-search-'));
  const path = join(dir, 'database.sqlite');
  const setup = new BetterSqlite3(path);
  setup.exec(`
    CREATE TABLE managers(id TEXT PRIMARY KEY,title TEXT NOT NULL);
    CREATE TABLE agents(agent_key TEXT PRIMARY KEY,conversation_id TEXT);
    CREATE TABLE tickets(id TEXT PRIMARY KEY,title TEXT NOT NULL,manager_kind TEXT,manager_id TEXT,
                         conversation_id TEXT,stage TEXT);
    CREATE TABLE conversations(conversation_id TEXT PRIMARY KEY,identity_environment_variables TEXT);
    CREATE TABLE conversation_history_catalog(owner_kind TEXT,owner_id TEXT,conversation_id TEXT,
                                              PRIMARY KEY(owner_kind,owner_id,conversation_id));
    CREATE TABLE conversation_events(conversation_id TEXT,sequence INTEGER,kind TEXT,payload TEXT,
                                     created_at INTEGER,PRIMARY KEY(conversation_id,sequence));
    CREATE TABLE agent_launch_tokens(token_hash TEXT PRIMARY KEY,conversation_id TEXT UNIQUE);
    INSERT INTO managers VALUES ('a','Manager A'),('b','Manager B');
    INSERT INTO agents VALUES ('manager_a','manager-new'),('manager_b','manager-other'),('chief_of_staff','chief-new');
    INSERT INTO tickets VALUES ('t','Ticket A','manager','a','ticket-new','done'),
                               ('v','Ticket B','manager','b','ticket-other','needs_brief');
    INSERT INTO conversations VALUES ('chief-old','[["PLAN_ACTOR","chief"]]'),('chief-new','[]');
    INSERT INTO conversation_history_catalog VALUES
      ('manager','a','manager-old'),('manager','a','manager-new'),('manager','b','manager-other'),
      ('ticket','t','ticket-old'),('ticket','t','ticket-new'),('ticket','deleted','ticket-deleted');
  `);
  const append = setup.prepare('INSERT INTO conversation_events VALUES (?,?,?,?,?)');
  append.run('chief-old', 1, 'prompt', stored_prompt('needle Chief old'), DAY);
  append.run('manager-old', 1, 'prompt', stored_prompt('needle manager old'), DAY);
  append.run('manager-new', 1, 'prompt', stored_prompt('needle manager new'), DAY);
  append.run(
    'manager-new',
    2,
    'agent_message',
    JSON.stringify({ text: 'Needle in my reply' }),
    DAY,
  );
  append.run(
    'manager-new',
    3,
    'prompt',
    stored_prompt('needle non-owner prompt', 'owner', {
      kind: 'ticket',
      id: 'v',
    }),
    DAY,
  );
  append.run('manager-other', 1, 'prompt', stored_prompt('needle other Manager'), DAY);
  append.run('ticket-old', 1, 'prompt', stored_prompt('needle before Worker restart'), DAY);
  append.run(
    'ticket-new',
    1,
    'prompt',
    stored_prompt('A NeEdLe%_ at the start', 'owner', {
      kind: 'owner',
      id: 'owner',
    }),
    DAY,
  );
  append.run(
    'ticket-new',
    2,
    'message_to_owner',
    JSON.stringify({
      text: 'Needle in the Worker message',
      sender_label: 'Worker on Ticket A',
      sender: { kind: 'ticket', id: 't' },
      recipient: { kind: 'owner', id: 'owner' },
    }),
    DAY,
  );
  append.run('ticket-new', 3, 'prompt', stored_prompt('needle on excluded end date'), DAY + 86_400);
  append.run('ticket-other', 1, 'prompt', stored_prompt('needle other Ticket'), DAY);
  append.run('ticket-deleted', 1, 'prompt', stored_prompt('needle deleted Ticket'), DAY);
  setup.close();

  const database = createDatabase(path);
  database.write(conversation_message_search_step.apply);
  return {
    path,
    database,
    close() {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function fixture(deadline_ms?: number) {
  const indexed = indexed_fixture();
  const { path, database } = indexed;
  const config = loadConfig(undefined, { PLAN_DB_PATH: path, PLAN_TEST_MODE: '1' });
  const children = new OneShotChildren();
  const app = Fastify();
  installCompatibility(app);
  registerArea(
    app,
    { prefix: '/api/conversation', routes: createConversationSearchRoutes(children, deadline_ms) },
    {
      database,
      config,
      clock: buildClock(config),
    },
  );
  app.get('/ready', async () => ({ status: 'ready' }));
  await app.ready();
  const manager = launch_headers(database, 'manager-new');
  const chief = launch_headers(database, 'chief-new');
  const worker = launch_headers(database, 'ticket-new');

  return {
    path,
    children,
    database,
    manager,
    chief,
    worker,
    app,
    search(headers: Record<string, string>, options: Record<string, string> = {}) {
      return app.inject({
        method: 'GET',
        url: '/api/conversation/search?' + new URLSearchParams({ query: 'needle', ...options }),
        headers,
      });
    },
    async close() {
      children.seal();
      await app.close();
      await children.settled();
      indexed.close();
    },
  };
}

function references(results: SearchResults): string[] {
  return results.messages.map((message) => message.conversation_id + ':' + message.sequence);
}

// A caller with a real launch credential can regain text from old sessions, but never from
// moved, deleted, or unrelated work. That boundary crosses HTTP identity, SQLite, and child IPC.
test('search resolves current scope before filtering and pages equal timestamps by event identity', async () => {
  const f = await fixture();
  try {
    expect((await f.search({ authorization: 'Bearer invalid' })).json().error.code).toBe(
      'agent_forbidden',
    );
    expect((await f.search(f.manager, { since: '2026-02-31' })).json().error.code).toBe(
      'validation',
    );
    expect((await f.search(f.manager, { cursor: 'bad-cursor' })).json().error.code).toBe(
      'validation',
    );

    const options = { since: '2026-12-10', before: '2026-12-11', from: 'owner', sort: 'newest' };
    const worker = (await f.search(f.worker, options)).json<SearchResults>();
    expect(references(worker)).toEqual(['ticket-old:1', 'ticket-new:1']);
    expect(worker.next_cursor).toBeNull();
    const first = (await f.search(f.manager, { ...options, limit: '2' })).json<SearchResults>();
    expect(references(first)).toEqual(['ticket-old:1', 'ticket-new:1']);
    expect(first.messages[1]).toMatchObject({
      title: 'Ticket A',
      sender_kind: 'owner',
      created_at: DAY,
      excerpt: 'A ⟦NeEdLe⟧%_ at the start',
    });
    const next = (
      await f.search(f.manager, { ...options, cursor: first.next_cursor! })
    ).json<SearchResults>();
    expect(references(next)).toEqual(['manager-old:1', 'manager-new:1']);
    expect(next.next_cursor).toBeNull();

    expect(
      (
        await f.search(f.manager, {
          ...options,
          sort: 'relevance',
          cursor: first.next_cursor!,
        })
      ).json().error.code,
    ).toBe('validation');
    const managerReplies = (await f.search(f.manager, { from: 'manager' })).json<SearchResults>();
    expect(references(managerReplies)).toEqual(['manager-new:2']);
    const workerMessages = (await f.search(f.manager, { from: 'ticket' })).json<SearchResults>();
    expect(references(workerMessages)).toEqual(['ticket-new:2']);

    const chief = (await f.search(f.chief, options)).json<SearchResults>();
    expect(references((await f.search({}, options)).json<SearchResults>())).toEqual(
      references(chief),
    );
    expect(references(chief)).toEqual([
      'ticket-other:1',
      'ticket-old:1',
      'ticket-new:1',
      'manager-other:1',
      'manager-old:1',
      'manager-new:1',
      'chief-old:1',
    ]);
    f.database.write((tx) => tx.run("UPDATE tickets SET manager_id='b' WHERE id='t'"));
    const moved = (await f.search(f.manager, options)).json<SearchResults>();
    expect(references(moved)).toEqual(['manager-old:1', 'manager-new:1']);
  } finally {
    await f.close();
  }
});

// The timestamp and the exact/stem tier can disagree, and a message can match both indexes.
test('both orders page the same exact and stemmed hits with original words in excerpts', () => {
  const f = indexed_fixture();
  try {
    const caller = { kind: 'ticket', id: 't' } as const;
    const search = (raw: Record<string, string> = {}) =>
      search_messages(f.path, caller, search_query({ query: 'database repair', ...raw }))!;
    f.database.write((tx) => {
      const insert = 'INSERT INTO conversation_events VALUES (?,?,?,?,?)';
      tx.run(insert, [
        'ticket-old',
        2,
        'prompt',
        stored_prompt('Database repair repair reference'),
        DAY,
      ]);
      tx.run(insert, [
        'ticket-new',
        4,
        'prompt',
        stored_prompt('Repair guide database reference'),
        DAY + 1,
      ]);
      tx.run(insert, [
        'ticket-new',
        5,
        'prompt',
        stored_prompt('Database repairs guide reference'),
        DAY + 2,
      ]);
    });

    expect(references(search({ query: 'repair' }))).toEqual([
      'ticket-old:2',
      'ticket-new:4',
      'ticket-new:5',
    ]);
    for (const [sort, expected] of [
      ['relevance', ['ticket-old:2', 'ticket-new:4', 'ticket-new:5']],
      ['newest', ['ticket-new:5', 'ticket-new:4', 'ticket-old:2']],
    ] as const) {
      const first = search({ sort, limit: '1' });
      const second = search({ sort, limit: '1', cursor: first.next_cursor! });
      const third = search({ sort, limit: '1', cursor: second.next_cursor! });
      expect([...references(first), ...references(second), ...references(third)]).toEqual(expected);
      expect(third.next_cursor).toBeNull();
      const stemmed = sort === 'newest' ? first : third;
      expect(stemmed.messages[0]?.excerpt).toContain('repairs⟧');
    }

    expect(references(search({ query: '"database repair"' }))).toEqual(['ticket-old:2']);
    expect(references(search({ query: 'database repa*' }))).toEqual([
      'ticket-old:2',
      'ticket-new:5',
      'ticket-new:4',
    ]);
  } finally {
    f.close();
  }
});

// An edit or deletion must remove old postings in both indexes, including word forms.
test('the search step indexes only text pieces and keeps postings current over event changes', () => {
  const f = indexed_fixture();
  try {
    const lookup = (query: string) =>
      search_messages(
        f.path,
        { kind: 'ticket', id: 't' },
        search_query({ query, sort: 'newest' }),
      )!;
    const content = [
      { piece: 'text', text: 'Corrected' },
      { piece: 'file', file_name: 'hiddenlabel.txt' },
      { piece: 'text', text: 'entries' },
    ];
    f.database.write((tx) => {
      tx.run('INSERT INTO conversation_events VALUES (?,?,?,?,?)', [
        'ticket-old',
        2,
        'prompt',
        JSON.stringify({ content }),
        DAY,
      ]);
      tx.run('INSERT INTO conversation_events VALUES (?,?,?,?,?)', [
        'ticket-old',
        3,
        'tool_call',
        JSON.stringify({ text: 'ignoredtool' }),
        DAY,
      ]);
    });
    expect(references(lookup('"corrected entries"'))).toEqual(['ticket-old:2']);
    expect(references(lookup('correcting'))).toEqual(['ticket-old:2']);
    expect(references(lookup('hiddenlabel'))).toEqual([]);
    expect(references(lookup('ignoredtool'))).toEqual([]);

    f.database.write((tx) =>
      tx.run(
        "UPDATE conversation_events SET payload=? WHERE conversation_id='ticket-old' AND sequence=2",
        [JSON.stringify({ text: 'replacement body' })],
      ),
    );
    expect(references(lookup('correcting'))).toEqual([]);
    expect(references(lookup('replacement'))).toEqual(['ticket-old:2']);
    f.database.write((tx) =>
      tx.run("DELETE FROM conversation_events WHERE conversation_id='ticket-old' AND sequence=2"),
    );
    expect(references(lookup('replacement'))).toEqual([]);
  } finally {
    f.close();
  }
});

// Waiting on the request thread or releasing the slot before native exit defeats the bound.
// A one-millisecond test deadline stops a real Node reader without waiting eight seconds.
test('a concurrent search is refused and a timed-out reader leaves its slot after exit', async () => {
  const f = await fixture(1);
  try {
    const [first, concurrent, probe] = await Promise.all([
      f.search(f.chief),
      f.search(f.chief),
      f.app.inject('/ready'),
    ]);
    expect(first.statusCode).toBe(503);
    expect(first.json().error.message).toContain('narrower date range');
    expect(concurrent.statusCode).toBe(429);
    expect(probe.statusCode).toBe(200);
    await f.children.settled();
    expect((await f.search(f.chief)).statusCode).toBe(503);
  } finally {
    await f.close();
  }
});
