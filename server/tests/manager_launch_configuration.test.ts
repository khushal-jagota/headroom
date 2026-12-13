import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { routes } from '../managers/routes.ts';
import { create_manager, manager_agent_key } from '../managers/data.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { create, fixture, fixture_path, now, worker } from './ticket_fixture.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

function setup() {
  const database = fixture();
  const path = fixture_path(database);
  configure_conversation_start(database, { db_path: path, workspace_root: '/synthetic' });
  database.write((tx) => {
    tx.run(
      "INSERT OR REPLACE INTO manager_launch_defaults VALUES(1,'codex','gpt-6.1-sol','medium')",
    );
    tx.run(
      'INSERT INTO machine_backend_snapshots (machine_id,backend_key,snapshot_json) VALUES (?,?,?)',
      [
        HOME_MACHINE_ID,
        'codex',
        JSON.stringify({
          models_complete: true,
          available_models: [{ model_id: 'gpt-6.1-sol' }, { model_id: 'gpt-6-luna' }],
        }),
      ],
    );
  });
  const conversationSystem = new InMemoryConversationSystem();
  const app = Fastify();
  installCompatibility(app);
  registerArea(
    app,
    { prefix: '/api', routes },
    {
      database,
      config: loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: path }),
      clock,
      conversationSystem,
    },
  );
  return { app, database, conversationSystem };
}

// Gap: the creation route previously copied defaults only. This proves that explicit choices
// reach the first conversation, and that rejected choices do not leave partial Managers.
test('Manager creation stores explicit launch choices and starts on them, or keeps defaults', async () => {
  const { app, database, conversationSystem } = setup();
  try {
    const explicit = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Explicit model',
        project_id: 'project_vylo',
        goal: 'Start with the selected model.',
        employee_backend: 'codex',
        employee_launch_model: 'gpt-6-luna',
        employee_launch_reasoning_effort: 'high',
      },
    });
    expect(explicit.statusCode, explicit.body).toBe(200);
    const explicit_id = explicit.json().id as string;
    const explicit_state = database.read((sql) => ({
      manager: sql.get(
        'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
        [explicit_id],
      ),
      conversation_id: sql.get<{ conversation_id: string }>(
        'SELECT conversation_id FROM agents WHERE agent_key=?',
        [manager_agent_key(explicit_id)],
      )?.conversation_id,
    }));
    expect(explicit_state.manager).toEqual({
      manager_backend: 'codex',
      manager_model: 'gpt-6-luna',
      manager_reasoning_effort: 'high',
      launch_configuration_is_explicit: 1,
    });
    expect(explicit_state.conversation_id).toBeTruthy();
    expect(conversationSystem.backend_model(explicit_state.conversation_id!)).toBe('gpt-6-luna');
    expect(conversationSystem.backend_reasoning_effort(explicit_state.conversation_id!)).toBe(
      'high',
    );

    const defaults = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Default model',
        project_id: 'project_vylo',
        goal: 'Start with the defaults.',
      },
    });
    expect(defaults.statusCode, defaults.body).toBe(200);
    const default_id = defaults.json().id as string;
    const default_state = database.read((sql) => ({
      manager: sql.get(
        'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
        [default_id],
      ),
      conversation_id: sql.get<{ conversation_id: string }>(
        'SELECT conversation_id FROM agents WHERE agent_key=?',
        [manager_agent_key(default_id)],
      )?.conversation_id,
    }));
    expect(default_state.manager).toEqual({
      manager_backend: 'codex',
      manager_model: 'gpt-6.1-sol',
      manager_reasoning_effort: 'medium',
      launch_configuration_is_explicit: 0,
    });
    expect(default_state.conversation_id).toBeTruthy();
    expect(conversationSystem.backend_model(default_state.conversation_id!)).toBe('gpt-6.1-sol');
    expect(conversationSystem.backend_reasoning_effort(default_state.conversation_id!)).toBe(
      'medium',
    );

    const before_invalid = database.read(
      (sql) => sql.get<{ count: number }>('SELECT COUNT(*) AS count FROM managers')!.count,
    );
    const invalid = [
      { employee_launch_model: 'gpt-6-luna' },
      { employee_backend: 'codex' },
      { employee_launch_reasoning_effort: 'high' },
      {
        employee_backend: 'codex',
        employee_launch_model: 'unknown-model',
        employee_launch_reasoning_effort: 'high',
      },
    ];
    for (const [index, choice] of invalid.entries()) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/managers',
        payload: { title: `Rejected ${index}`, project_id: 'project_vylo', ...choice },
      });
      expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
      expect(
        database.read(
          (sql) => sql.get<{ count: number }>('SELECT COUNT(*) AS count FROM managers')!.count,
        ),
      ).toBe(before_invalid);
    }
  } finally {
    await app.close();
  }
});

// Gap: no Manager launch-setting route test covered saved changes, backend pinning, or admission.
// This uses the real registered access hook and canonical launch tokens for both denied callers.
test('Manager configuration updates choices, pins existing backends, and applies access checks', async () => {
  const { app, database } = setup();
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: {
        title: 'Configured Manager',
        project_id: 'project_vylo',
        goal: 'Start a conversation.',
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    const target_id = created.json().id as string;
    const legacy_id = 'si_configured';
    database.write((tx) =>
      tx.run('INSERT INTO manager_id_replacements VALUES (?,?)', [legacy_id, target_id]),
    );
    const update = await app.inject({
      method: 'PUT',
      url: `/api/managers/${legacy_id}/launch-defaults`,
      payload: {
        employee_backend: 'codex',
        employee_launch_model: 'gpt-6-luna',
        employee_launch_reasoning_effort: 'high',
      },
    });
    expect(update.statusCode, update.body).toBe(200);
    expect(
      database.read((sql) =>
        sql.get(
          'SELECT manager_backend,manager_model,manager_reasoning_effort,launch_configuration_is_explicit FROM managers WHERE id=?',
          [target_id],
        ),
      ),
    ).toEqual({
      manager_backend: 'codex',
      manager_model: 'gpt-6-luna',
      manager_reasoning_effort: 'high',
      launch_configuration_is_explicit: 1,
    });

    const backend_change = await app.inject({
      method: 'PUT',
      url: `/api/managers/${target_id}/launch-defaults`,
      payload: {
        employee_backend: 'claude',
        employee_launch_model: 'claude-sonnet-4-5',
        employee_launch_reasoning_effort: null,
      },
    });
    expect(backend_change.statusCode).toBeGreaterThanOrEqual(400);
    expect(backend_change.json().error.message).toContain(
      'An existing Manager conversation cannot change backend',
    );
    expect(
      database.read(
        (sql) =>
          sql.get<{ manager_backend: string }>('SELECT manager_backend FROM managers WHERE id=?', [
            target_id,
          ])?.manager_backend,
      ),
    ).toBe('codex');

    const actor = database.write((tx) =>
      create_manager(tx, { title: 'Other Manager', project_id: 'project_vylo', clock }),
    );
    const actor_conversation = 'manager-actor-conversation';
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES (?,'codex','gpt-6.1-sol','/synthetic','full',?)",
        [actor_conversation, now],
      );
      tx.run('UPDATE agents SET conversation_id=? WHERE agent_key=?', [
        actor_conversation,
        manager_agent_key(actor.id),
      ]);
    });
    const actor_headers = launch_headers(database, actor_conversation);
    const ticket = create(database, { title: 'Worker actor' });
    const worker_conversation = 'worker-actor-conversation';
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES (?,'codex','gpt-6.1-sol','/synthetic','full',?)",
        [worker_conversation, now],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [worker_conversation, ticket.id]);
    });
    const worker_headers = launch_headers(database, worker_conversation);
    for (const headers of [actor_headers, worker_headers]) {
      const denied = await app.inject({
        method: 'PUT',
        url: `/api/managers/${legacy_id}/launch-defaults`,
        headers,
        payload: {
          employee_backend: 'codex',
          employee_launch_model: 'gpt-6.1-sol',
          employee_launch_reasoning_effort: 'medium',
        },
      });
      expect(denied.statusCode).toBeGreaterThanOrEqual(400);
      expect(denied.json().error).toMatchObject({
        code: 'agent_forbidden',
        detail: { target_kind: 'manager', target_id },
      });
    }
  } finally {
    await app.close();
  }
});
