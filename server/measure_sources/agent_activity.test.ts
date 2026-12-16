import Fastify from 'fastify';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { create_credential_in_transaction } from '../credentials/actions.ts';
import type { WorkActivityDay } from './contracts.ts';
import { work_activity_routes } from './work_activity_routes.ts';
import { expect, test } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { OWNER } from '../core/contracts.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import {
  AgentTurnStartedEventPayload,
  BackgroundTaskStartedEventPayload,
  PromptEventPayload,
  ToolCallFinishedEventPayload,
  ToolCallStartedEventPayload,
  TurnEndedEventPayload,
} from '../conversation/events.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { create_dataset } from '../datasets/data/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { page_readings_snapshot, write_page } from '../managers/pages.ts';
import { configure_page_documents } from '../pages/manager_documents.ts';
import { create, edit, fixture, fixture_path, manager } from '../tests/ticket_fixture.ts';
import { create_source, submit_script } from './actions.ts';
import { read_run_detail, read_source } from './data.ts';
import { SourceDispatcher } from './dispatcher.ts';
import { request_run } from './run_actions.ts';
import { Runtime } from './runtime/supervisor.ts';

const unix = (iso: string) => Date.parse(iso) / 1000;

test('a source reads daily work starts and a page sees corrected Wednesday activity', async () => {
  const database = fixture();
  const ticket = create(database, { project_id: 'project_vylo' });
  const supervisor = manager(database, 'Fixture Manager');
  const clock = new TestClock('2026-10-14T12:00:00Z');
  const now = clock.nowUnix();
  let stamp = unix('2026-10-05T00:00:00Z');
  const store = new ConversationStore(database, { integer_now: () => stamp });

  const conversation = (
    id: string,
    backend: string,
    identity: string[][],
    machine = HOME_MACHINE_ID,
  ) => {
    database.write((tx) =>
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,identity_environment_variables,
           workspace_folder,access,created_at,machine_id) VALUES(?,?,?,'','workspace',?,?)`,
        [id, backend, JSON.stringify(identity), stamp, machine],
      ),
    );
  };
  conversation('older-worker', 'claude', [
    ['PLAN_ACTOR', 'worker'],
    ['PLAN_TICKET_ID', ticket.id],
  ]);
  conversation(
    'newer-worker',
    'codex',
    [
      ['PLAN_ACTOR', 'worker'],
      ['PLAN_TICKET_ID', ticket.id],
    ],
    ORIGINAL_MAC_MACHINE_ID,
  );
  conversation('manager', 'antigravity', [
    ['PLAN_ACTOR', 'manager'],
    ['PLAN_MANAGER_ID', supervisor],
  ]);
  conversation('chief', 'codex', [['PLAN_ACTOR', 'chief']]);
  const event = (id: string, at: string, payload: ConversationEventPayload) => {
    stamp = unix(at);
    store.append_event(id, payload);
  };
  const start = () => new AgentTurnStartedEventPayload({ turn_number: 1, reason: 'Fixture' });
  const finish = () => new TurnEndedEventPayload({ ending: 'completed' });
  const call = (title: string, id: string) =>
    new ToolCallStartedEventPayload({
      title,
      tool_call_id: id,
      tool_kind: 'other',
      detail: null,
    });
  const completed = (id: string) =>
    new ToolCallFinishedEventPayload({
      tool_call_id: id,
      tool_call_status: 'completed',
      detail: null,
    });
  const background = (id: string) =>
    new BackgroundTaskStartedEventPayload({
      task_id: id,
      task_description: 'Fixture task',
    });
  event('older-worker', '2026-10-06T23:00:00Z', start());
  event('older-worker', '2026-10-07T01:00:00Z', call('Agent', 'child-one'));
  event('older-worker', '2026-10-07T01:05:00Z', completed('child-one'));
  event('older-worker', '2026-10-07T02:00:00Z', finish());
  event('newer-worker', '2026-10-07T01:00:00Z', start());
  event('newer-worker', '2026-10-07T01:10:00Z', background('agent:direct'));
  event('newer-worker', '2026-10-07T01:20:00Z', background('command:shell'));
  event('newer-worker', '2026-10-07T03:00:00Z', finish());
  event('newer-worker', '2026-10-08T01:00:00Z', start());
  event('newer-worker', '2026-10-08T01:10:00Z', background('agent:direct'));
  event('newer-worker', '2026-10-08T02:00:00Z', finish());
  stamp = unix('2026-10-08T04:00:00Z');
  const prompt = (message: string) =>
    new PromptEventPayload({
      sender_label: 'Owner',
      mode: 'queue',
      content: text_message_content(message),
    });
  store.append_delivered_prompt('manager', {
    prompt: prompt('Do work'),
    extra_prompts: [prompt('Also review')],
    model_change: null,
    owner_read_through_sequence: null,
  });
  event('manager', '2026-10-08T04:15:00Z', call('Run invoke_subagent', 'agy-child'));
  event('manager', '2026-10-08T04:20:00Z', completed('agy-child'));
  event('manager', '2026-10-08T05:00:00Z', finish());
  event('chief', '2026-10-09T01:00:00Z', start());

  const authority = { principal: OWNER, now };
  const source = database.write((tx) =>
    create_source(
      tx,
      {
        name: 'Activity',
        scope: { project_id: 'project_vylo', account: 'panels' },
        responsible: { kind: 'chief', id: 'chief' },
      },
      authority,
    ),
  );
  const dataset = database.write((tx) =>
    create_dataset(
      tx,
      {
        name: 'Agent activity by week',
        project_id: 'project_vylo',
        source_id: source.id,
        timezone: 'UTC',
        reports_every: 'week',
        dimensions: [{ name: 'project', label: 'Project' }],
        fields: ['agent_hours', 'agents', 'agents_including_observed_subagents'].map((name) => ({
          name,
          label: name,
          unit: 'agents',
          kind: 'amount',
        })),
      },
      now,
    ),
  );
  const script = database.write((tx) =>
    submit_script(
      tx,
      source.id,
      {
        expected_revision: read_source(tx, source.id).source_revision,
        text: `export default async ({agent_activity, context, record_dataset}) => {
      const query = {first_date: '2026-10-07', last_date: '2026-10-13', timezone: 'UTC'};
      const [week, extra] = await agent_activity({...query, period: 'week', week_start: 'wednesday'});
      const days = await agent_activity({...query, period: 'day'});
      if (extra || week.date !== query.first_date || week.query_end_at !== Date.parse('2026-10-14T00:00:00Z') / 1000 ||
          days.reduce((sum, day) => sum + day.total.agents, 0) <= week.total.agents)
        throw new Error('Bad period calculation');
      const {date, projects, total, subagent_limitation, ...coverage} = week;
      const rows = projects.map(({project, project_id, ...values}) => ({
        dimensions: {project: project_id ?? 'unassigned'}, values,
      }));
      rows.push({dimensions: {project: 'home'}, values: total});
      await record_dataset(context.dataset_outputs[0].dataset_id, date, rows, {
        ...coverage, labels: {project: {home: 'All projects', project_vylo: 'Vylo', unassigned: 'No project'}},
      });
    };`,
      },
      authority,
    ),
  );

  configure_page_documents();
  const binding = {
    kind: 'dataset',
    dataset_id: dataset.id,
    periods: 2,
    columns: [
      { kind: 'date' },
      { kind: 'dimension', name: 'project' },
      { kind: 'field', name: 'agent_hours' },
      { kind: 'field', name: 'agents' },
      { kind: 'field', name: 'agents_including_observed_subagents' },
    ],
  };
  const page = {
    kind: 'headroom.page',
    version: 1,
    title: 'Activity',
    summary: '',
    blocks: [
      {
        type: 'table',
        id: 'activity',
        columns: ['Week', 'Project', 'Hours', 'Agents', 'With children'],
        binding,
      },
    ],
  };
  database.write((tx) => write_page(tx, supervisor, { page }));
  const owner = {};
  const view = () =>
    database.read((sql) => {
      const snapshot = page_readings_snapshot(sql, supervisor, clock.now(), undefined, owner, {
        part: '0',
        chart_ranges: '{}',
      });
      return { revision: snapshot.revision, page: snapshot.read() };
    });
  const before = view();
  expect(before.page.tables).toMatchObject({ activity: { rows: [] } });
  const config = loadConfig('/missing-activity-test-config', {
    PLAN_DB_PATH: fixture_path(database),
    PLAN_TEST_MODE: '1',
    PLAN_CREDENTIAL_KEY_PATH: fixture_path(database) + '.key',
  });
  const dispatcher = new SourceDispatcher({
    context: {
      database,
      changes: new ChangeSignal(),
      clock,
      config,
      assert_database_owned() {},
    },
    runtime: new Runtime(),
  });
  const run = async (mode: 'test' | 'collection') => {
    const queued = database.write((tx) =>
      request_run(tx, source.id, {
        mode,
        history: null,
        expected_script_revision: script.active_script!.revision,
        ...authority,
      }),
    );
    expect(dispatcher.poll_once()).toEqual([queued.id]);
    await dispatcher.settled();
    const detail = database.read((sql) => read_run_detail(sql, queued.id));
    expect(detail.run.status, JSON.stringify(detail.run.failure)).toBe('succeeded');
  };
  try {
    await run('test');
    const tested = view();
    expect(tested.page).toEqual(before.page);
    await run('collection');
    const collected = view();
    expect(collected.revision).not.toBe(tested.revision);
    expect(collected.page.tables).toMatchObject({
      activity: {
        rows: expect.arrayContaining([
          ['2026-10-07', 'All projects', '5', '3', '6'],
          ['2026-10-07', 'Vylo', '5', '2', '5'],
          ['2026-10-07', 'No project', '0', '1', '1'],
        ]),
        notice: expect.stringContaining('Some work turns have no recorded duration.'),
      },
    });
    edit(database, ticket, { manager_id: supervisor });
    event('chief', '2026-10-09T03:00:00Z', finish());
    await run('collection');
    const corrected = view();
    expect(corrected.page.tables).toMatchObject({
      activity: {
        rows: expect.arrayContaining([
          ['2026-10-07', 'All projects', '7', '3', '6'],
          ['2026-10-07', 'Vylo', '5', '2', '5'],
        ]),
      },
    });
    expect(corrected.page.tables).not.toMatchObject({
      activity: { notice: expect.stringContaining('Some work turns have no recorded duration.') },
    });
  } finally {
    await dispatcher.stop({ deadline: performance.now() / 1000 + 5 });
  }

  // The same Ticket has two sessions, and the Manager received a batch. Distinct
  // agents and elapsed hours cannot prove the number of work turns started.
  event('older-worker', '2026-10-08T03:00:00Z', start());
  event(
    'older-worker',
    '2026-10-08T03:00:30Z',
    new PromptEventPayload({
      sender_label: 'Owner',
      mode: 'steer',
      content: text_message_content('Extra input'),
    }),
  );
  event('older-worker', '2026-10-08T03:01:00Z', finish());
  event(
    'older-worker',
    '2026-10-08T04:30:00Z',
    new PromptEventPayload({
      sender_label: 'Panels',
      mode: 'queue',
      system_generated: true,
      content: text_message_content('/compact'),
    }),
  );
  database.write((tx) =>
    create_credential_in_transaction(
      tx,
      {
        reference: { scheme: 'local', name: 'Panels_work_activity_read' },
        auth_kind: 'bearer',
        secret: { kind: 'bearer', token: 'fixture-only' },
      },
      { now, key_path: config.credential_key_path },
    ),
  );
  const app = Fastify();
  installCompatibility(app);
  registerArea(app, { prefix: '/api', routes: work_activity_routes }, { database, clock, config });
  try {
    const url = '/api/work-activity?first_date=2026-10-05&last_date=2026-10-10';
    // No trusted ingress: the usual anonymous local owner default must not grant access.
    expect((await app.inject({ url })).statusCode).toBe(403);
    expect((await app.inject({ url, headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(
      403,
    );
    const response = await app.inject({ url, headers: { authorization: 'Bearer fixture-only' } });
    expect(response.statusCode, response.body).toBe(200);
    const { days } = response.json<{ days: WorkActivityDay[] }>();
    expect(days[0]).toMatchObject({ unavailable_reason: expect.any(String), projects: [] });
    const project = (index: number, id: string | null) =>
      days[index].projects.find((row) => row.project_id === id);
    expect(project(2, 'project_vylo')).toMatchObject({ tickets_worked_on: 1, agent_runs: 1 });
    expect(project(3, 'project_vylo')).toMatchObject({ tickets_worked_on: 1, agent_runs: 3 });
    expect(project(4, null)).toMatchObject({ tickets_worked_on: 0, agent_runs: 1 });
    expect(project(5, 'project_vylo')).toMatchObject({ tickets_worked_on: 0, agent_runs: 0 });
  } finally {
    await app.close();
  }
});
