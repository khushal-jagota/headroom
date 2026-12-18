// Gap: lower workspace and wire tests do not prove Project repository storage, home conversation
// workspace preparation from Project records, or remote MachineRuns StartRun repository propagation.
// Reuses ticket_fixture and a temporary bare Git remote without launching a provider process.
import { dirname } from 'node:path';
import { expect, test } from 'vitest';
import { configure_conversation_start, worker_resolve } from '../runtime/conversation_start.ts';
import {
  createProject,
  listProjects,
  projectsRevision,
  readProject,
  updateProject,
} from '../projects/data/index.ts';
import { projectColour, PROJECT_COLOURS } from '../projects/logic/index.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { MachinePresenceService } from '../executor/home_presence.ts';
import { SqliteCommandMailbox } from '../executor/home_mailbox.ts';
import { MachineRuns } from '../executor/home_runs.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { create, fixture, fixture_path, now } from './ticket_fixture.ts';

test('Project stores repository_url and default_branch with branch-requires-url validation, and a colour by creation order that charts follow', () => {
  const database = fixture();
  expect(() =>
    database.write((tx) =>
      createProject(tx, { name: 'Bad', summary: '', default_branch: 'main' }, now),
    ),
  ).toThrow('default_branch requires repository_url');

  const created = database.write((tx) =>
    createProject(
      tx,
      {
        name: 'Tracked',
        summary: '',
        repository_url: 'https://github.com/khushal-jagota/panels.git',
        default_branch: 'staging',
      },
      now,
    ),
  );
  expect(created.repository_url).toBe('https://github.com/khushal-jagota/panels.git');
  expect(created.default_branch).toBe('staging');

  const cleared = database.write((tx) =>
    updateProject(tx, created.id, { repository_url: null }, now + 1),
  );
  expect(cleared.repository_url).toBeNull();
  expect(cleared.default_branch).toBeNull();

  // The colour rule, in a fresh home. Distinct risk: every screen paints the colour number the
  // server reads out. It must follow the order projects were made (ties by id), so adding or
  // renaming one never moves another's colour, and repeat only past the last of PROJECT_COLOURS.
  const coloured = fixture();
  // The fixture's own projects were made earlier and hold the first colours.
  const earlier = coloured.read((sql) => listProjects(sql)).length;
  const make = (name: string, at: number) =>
    coloured.write((tx) => createProject(tx, { name, summary: '' }, at)).id;
  // Made out of name order; two share a second, so their ids break the tie.
  const names = [
    'Zulu',
    'Bravo',
    'Alpha',
    ...Array.from({ length: PROJECT_COLOURS - 2 }, (_, i) => `P${i + 10}`),
  ];
  const ids = names.map((name, index) => make(name, now + (index < 2 ? 0 : index)));
  const colour = () =>
    new Map(coloured.read((sql) => listProjects(sql)).map((p) => [p.id, p.colour]));
  // project_bravo < project_zulu at the same second, so Bravo is first.
  expect(ids.map((id) => colour().get(id))).toEqual(
    [2, 1, ...Array.from({ length: PROJECT_COLOURS - 1 }, (_, i) => i + 3)].map(
      (place) => ((place + earlier - 1) % PROJECT_COLOURS) + 1,
    ),
  );
  const before = colour();
  coloured.write((tx) => updateProject(tx, ids[2]!, { name: 'Aardvark' }, now + 100));
  make('Late', now + 200);
  for (const [id, value] of before) expect(colour().get(id)).toBe(value);
  expect(coloured.read((sql) => readProject(sql, ids[0]!)).colour).toBe(before.get(ids[0]!));
  // Charts keep their names and colours while projectsRevision holds. A rename in the same second
  // as the last write (here, Late's) must still move it: the second alone does not.
  const kept = coloured.read((sql) => projectsRevision(sql));
  coloured.write((tx) => updateProject(tx, ids[1]!, { name: 'Bravo Two' }, now + 200));
  const renamed = coloured.read(projectsRevision);
  expect(renamed).not.toBe(kept);

  // The chosen project keeps its place in the automatic sequence, even with a shared colour.
  const automatic = colour();
  const target = ids[1]!;
  const shared = automatic.get(ids[0]!)!;
  const choose = (value: number | null) =>
    coloured.write((tx) => updateProject(tx, target, { colour: value }, now + 200));
  expect(choose(shared).colour).toBe(shared);
  expect(colour()).toEqual(new Map(automatic).set(target, shared));
  expect(coloured.read(projectsRevision)).not.toBe(renamed);
  choose(null);
  expect(colour()).toEqual(automatic);
  expect(coloured.read(projectsRevision)).toBe(renamed);
  // A colour chosen when the list held sixteen keeps a colour the list has: it wraps round the
  // list as the automatic count does, and the stored choice itself is left alone.
  coloured.write((tx) =>
    tx.run('UPDATE projects SET colour_override = ? WHERE id = ?', [PROJECT_COLOURS + 2, target]),
  );
  expect(colour().get(target)).toBe(2);
  choose(null);

  for (const invalid of [0, PROJECT_COLOURS + 1, 1.5, '1', '#e0266f', true])
    expect(() => projectColour(invalid)).toThrow('colour must be an integer');
});

test('MachineRuns populates StartRun.workspace_repository from the Ticket effective Project', async () => {
  const database = fixture();
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const project = database.write((tx) =>
    createProject(
      tx,
      {
        name: 'RemoteRepo',
        summary: '',
        repository_url: 'https://github.com/khushal-jagota/Wren.git',
        default_branch: 'main',
      },
      now,
    ),
  );
  const manager_id = 'si_remote_mgr';
  database.write((tx) => {
    tx.run(
      "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES (?,?,?,'codex','gpt-6.1-sol',?,?)",
      [manager_id, 'Manager', project.id, now, now],
    );
  });
  expect(database.read((sql) => readProject(sql, project.id)).repository_url).toBe(
    'https://github.com/khushal-jagota/Wren.git',
  );

  const mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const presence = new MachinePresenceService(database, mailbox, {
    changes: new ChangeSignal(),
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    application_revision: 'synthetic',
  });
  const runs = new MachineRuns(database, presence, mailbox);
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const lease = {
    identity: {
      protocol_version: PROTOCOL_VERSION,
      application_revision: 'synthetic',
      spool_format_version: SPOOL_FORMAT_VERSION,
      executor_incarnation: incarnation,
      connection_generation: 1,
    },
    process_id: 123,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
    driver_kinds: ['codex'],
  };
  await presence.accept_lease(lease);
  try {
    // A mirror hint only wakes a local poll. It must leave the real start command untouched.
    const identity = presence.current_identity()!;
    const local = mailbox.poll(identity, 0, 2, { local: true });
    const joined = mailbox.poll(identity, 0, 0.05);
    await new Promise<void>((resolve) => setImmediate(resolve));
    mailbox.warm_repository(project.repository_url!);
    expect(await local).toEqual({ commands: [], warm_repository: project.repository_url });
    expect(await joined).toEqual({ commands: [] });
    // A replacement while a local poll is held must fence even an empty cache hint.
    const retired = mailbox.poll(identity, 0, 2, { local: true });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await presence.accept_lease({
      ...lease,
      identity: { ...identity, executor_incarnation: '22222222-2222-4222-8222-222222222222' },
    });
    mailbox.warm_repository(project.repository_url!);
    await expect(retired).rejects.toThrow('not the current one');
    const ticket = create(database, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      manager_id,
      project_id: null,
      starting_branch: 'feature/shared',
    });
    const values = worker_resolve(database, ticket);
    const start = new ConversationStartRequest({
      conversation_id: 'conv_remote_repo',
      backend_key: values.backend_key,
      model: values.model,
      reasoning_effort: values.reasoning_effort,
      role_materials: values.role_materials,
      workspace_folder: values.workspace_folder,
      workspace_path_policy: values.workspace_path_policy,
      access: values.access,
    });
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES('conv_remote_repo','codex','model','/','executor_default','full',?)",
        [now],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['conv_remote_repo', ticket.id]);
    });

    const child = runs.create({
      resolved_start: {
        conversation_id: start.conversation_id,
        backend_key: start.backend_key!,
        model: start.model,
        reasoning_effort: start.reasoning_effort,
        role_materials: start.role_materials,
        workspace_folder: start.workspace_folder!,
        workspace_path_policy: start.workspace_path_policy,
        access: start.access!,
        dangerous_mode: false,
      },
      event_sink: { async report() {} },
      message_files: null as never,
    });
    await child.start(
      {
        conversation_id: start.conversation_id,
        backend_key: start.backend_key!,
        model: start.model,
        reasoning_effort: start.reasoning_effort,
        role_materials: start.role_materials,
        workspace_folder: start.workspace_folder!,
        workspace_path_policy: start.workspace_path_policy,
        access: start.access!,
        dangerous_mode: false,
      },
      { vendor_session_cursor: null },
    );
    const command = database.read((sql) =>
      sql.get<{ command_json: string }>(
        "SELECT command_json FROM executor_commands WHERE conversation_id='conv_remote_repo' AND operation='start'",
      ),
    );
    expect(command).toBeDefined();
    const parsed = JSON.parse(command!.command_json) as {
      child_command: {
        arguments: {
          workspace_repository?: { repository_url: string | null; default_branch: string | null };
        };
      };
    };
    expect(parsed.child_command.arguments.workspace_repository).toEqual({
      repository_url: 'https://github.com/khushal-jagota/Wren.git',
      default_branch: 'main',
      starting_branch: 'feature/shared',
      published_branch: null,
      published_revision: null,
    });
  } finally {
    const deadline = performance.now() / 1000 + 2;
    await runs.stop({ deadline });
    await presence.stop({ deadline });
    await mailbox.stop({ deadline });
  }
});
