/** Native command declarations. Runtime handlers load only after selection. */
import {
  CliCommand,
  argument,
  option,
  text,
  boolean,
  uuid,
  integer,
  choice,
  readable_path,
  readable_file,
  type Audience,
} from './declarations.ts';
import { PROJECT_COLOURS } from '../projects/logic/index.ts';
import { TICKET_NEEDS } from '../tickets/contracts.ts';
import { SEARCH_SENDER_KINDS, SEARCH_SORTS } from '../conversation/search/contracts.ts';

/** `--json` means one thing on every command. */
const json_output = (key = 'as_json') =>
  option(key, '--json', boolean, { default: false, description: 'Print the result as JSON.' });
/** The JSON input rule: `--input-json FILE`, `-` for stdin, or stdin when the flag is absent. */
const json_input = () =>
  option('input_json', '--input-json <FILE>', readable_file, {
    description: 'Read the JSON object from this file, or - for stdin. Default: stdin.',
  });
/** The text input rule: the inline flag, `--body-file FILE`, or stdin when neither is given. */
const text_input = (inline: 'message' | 'value' = 'message') => [
  inline === 'message'
    ? option('message', '--message <TEXT>', text, { description: 'Use this text.' })
    : option('value', '--value <TEXT>', text, { description: 'Set the field to this text.' }),
  option('body_file', '--body-file <FILE>', readable_file, {
    description: 'Read the text from this file, or - for stdin. Default: stdin.',
  }),
];
const page_inputs = () => [
  option('limit', '--limit <INTEGER>', integer(1), { default: 30 }),
  option('offset', '--offset <INTEGER>', integer(0), { default: 0 }),
];
const MANAGER_ID = () => argument('manager_id', '<MANAGER_ID>', text);
const TICKET_FIELDS =
  'Text and JSON show ticket_status (workflow status), machine_id (assigned machine), and blocked (whether an active blocker exists).';
const TICKET_ID = () => argument('ticket_id', '<TICKET_ID>', text);

export function create_commands(environment: NodeJS.ProcessEnv = {}): CliCommand {
  const root = new CliCommand(
    [],
    'Read and change Panels work: Tickets, Managers, pages, and data.',
  );
  const by_path = new Map<string, CliCommand>([['', root]]);
  const group_audiences = new Map<string, Audience>();
  /** A group: its leaves take the group's audience unless they state their own. */
  const group = (path: string, description: string, audience: Audience | null = null) => {
    const words = path.split(' ');
    const current = new CliCommand(words, description);
    by_path.get(words.slice(0, -1).join(' '))!.addCommand(current);
    by_path.set(path, current);
    if (audience) group_audiences.set(path, audience);
    return current;
  };
  const command = (
    path: string,
    description: string,
    inputs: Parameters<CliCommand['addInputs']>[0] = [],
    settings: { audience?: Audience; hidden?: boolean } = {},
  ) => {
    const words = path.split(' ');
    const current = new CliCommand(words, description).addInputs(inputs, environment);
    const audience = settings.audience ?? group_audiences.get(words.slice(0, -1).join(' '));
    if (audience === undefined) throw new Error(`command has no audience: ${path}`);
    current.audience = audience;
    by_path.get(words.slice(0, -1).join(' '))!.addCommand(current, { hidden: settings.hidden });
    by_path.set(path, current);
    return current;
  };

  command(
    'api',
    "Call a Panels API path with this conversation's credential.",
    [
      argument('method', '<METHOD>', text),
      argument('path', '<PATH>', text),
      option('input_json', '--input-json <FILE>', readable_file, {
        description: 'Send the JSON body in this file, or - for stdin.',
      }),
      json_output(),
    ],
    { audience: 'everyone', hidden: true },
  );

  const daily_time = 'Use server-local 24-hour HH:MM with digits 0–9.';
  group('agent', 'Read agent activity.', 'everyone');
  command('agent list', 'List the agents in the working count and their current activity.', [
    json_output(),
  ]);
  group('attention', 'Read where owner involvement went over selected dates.', 'data');
  command('attention setup-collection', 'Set up daily collection of attention figures.', [
    option('project_id', '--project <TEXT>', text, { required: true }),
    option('database_path', '--database-path <PATH>', readable_path('any', false), {
      description: 'Absolute database path on the Panels server, read-only during collection.',
      required: true,
    }),
    option('local_time', '--local-time <TEXT>', text, {
      default: '00:05',
      description: daily_time,
    }),
    json_output(),
  ]);
  command(
    'attention summary',
    'Compare recorded owner involvement with the preceding date range.',
    [
      option('first_date', '--first-date <TEXT>', text, {
        description: 'First inclusive local date (YYYY-MM-DD). Default: seven dates ago.',
      }),
      option('last_date', '--last-date <TEXT>', text, {
        description: 'Last inclusive local date (YYYY-MM-DD). Default: today.',
      }),
      option('group_by', '--group-by <CHOICE>', choice(['project', 'manager', 'ticket']), {
        default: 'project',
      }),
      option('project_id', '--project <TEXT>', text, {}),
      option('manager_id', '--manager <TEXT>', text, {}),
      option('ticket_id', '--ticket <TEXT>', text, {}),
      option('chief', '--chief', boolean, { default: false }),
      option(
        'sort',
        '--sort <CHOICE>',
        choice(['owner_messages', 'owner_approvals', 'approval_wait_seconds']),
        { default: 'owner_messages' },
      ),
      option('limit', '--limit <INTEGER>', integer(), { default: 50 }),
      option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
      json_output(),
    ],
  );

  group('connection', 'Read why live streams and client connections closed.', 'data');
  command('connection records', 'List live stream closes and client events by time and device.', [
    option('since', '--since <TIME>', text, {
      description:
        'Start of the window: an ISO time with an offset, or an age such as 30m, 24h, 7d. Default: 24h.',
    }),
    option('until', '--until <TIME>', text, {
      description: 'End of the window, in the same forms. Default: now.',
    }),
    option('device_id', '--device-id <TEXT>', text, {
      description: 'Only this device, from the X-Panels-Client identity.',
    }),
    option('limit', '--limit <INTEGER>', integer(1, 500), {
      default: 100,
      description: 'Newest rows kept for each kind, shown oldest first.',
    }),
    json_output(),
  ]);

  group('conversation', 'Find messages in past conversations.', 'everyone');
  command(
    'conversation cancellations',
    'Read why turns were cancelled in a conversation.',
    [
      argument('conversation_id', '<CONVERSATION_ID>', text),
      option('limit', '--limit <COUNT>', integer(1, 100), { default: 50 }),
      option('offset', '--offset <COUNT>', integer(0), { default: 0 }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );
  command('conversation search', 'Search past messages in conversations you can access.', [
    option('query', '--query <TEXT>', text, {
      description: 'Search words, quoted phrases, or prefixes ending in *.',
      required: true,
    }),
    option('from', '--from <ROLE>', choice([...SEARCH_SENDER_KINDS]), {
      description: 'Filter by sender role.',
    }),
    option('since', '--since <DATE>', text, {
      description: 'First included UTC date (YYYY-MM-DD).',
    }),
    option('before', '--before <DATE>', text, {
      description: 'First excluded UTC date (YYYY-MM-DD).',
    }),
    option('limit', '--limit <INTEGER>', integer(1, 100), { default: 30 }),
    option('sort', '--sort <ORDER>', choice([...SEARCH_SORTS]), {
      description: 'Order by relevance (default) or newest.',
    }),
    option('cursor', '--cursor <TOKEN>', text, { description: 'Continue the same search.' }),
    json_output(),
  ]);
  group('credential', 'List and request credentials by name, never by secret value.', 'data');
  command('credential list', 'List credential names and metadata without secret values.', [
    option('limit', '--limit <INTEGER>', integer(), { default: 30 }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command('credential rename', 'Rename a credential without exposing its value.', [
    argument('credential_id', '<CREDENTIAL_ID>', text, {}),
    option('name', '--name <TEXT>', text, { required: true }),
    option('expected_revision', '--expected-revision <INTEGER>', integer(1), { required: true }),
    json_output(),
  ]);
  command('credential request', 'Ask the owner for a named API key in this conversation.', [
    option('request_id', '--request-id <UUID>', uuid, { required: true }),
    option('name', '--name <TEXT>', text, { required: true }),
    option('provider', '--provider <TEXT>', text, { required: true }),
    option('use_context', '--use <TEXT>', text, { required: true }),
    option('auth_kind', '--auth-kind <CHOICE>', choice(['bearer', 'header', 'fields']), {
      required: true,
    }),
    option('header_name', '--header-name <TEXT>', text, {}),
    option('field_names', '--field <NAME>', text, {
      description: 'A named value for --auth-kind fields. Repeat for each field.',
      repeat: true,
    }),
    option('file_field_names', '--file-field <NAME>', text, {
      description:
        'A named value the owner enters from a file, such as a .p8 key. Repeat for each.',
      repeat: true,
    }),
    option('help_hint', '--help-text <TEXT>', text, {}),
    option('help_url', '--help-url <TEXT>', text, {}),
    option('replace_id', '--replace-id <TEXT>', text, {}),
    option('expected_revision', '--expected-revision <INTEGER>', integer(1), {}),
    json_output(),
  ]);

  group('dataset', 'Define datasets and read their dated rows.', 'data');
  command('dataset create', 'Create a dataset from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('dataset edit', 'Change a dataset from a JSON object with expected_revision.', [
    argument('dataset_id', '<DATASET_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('dataset list', 'List dataset definitions.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    option('source_id', '--source-id <TEXT>', text, {}),
    option('limit', '--limit <INTEGER>', integer(), { default: 30 }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command(
    'dataset read',
    'Read dated rows from a JSON request {dataset_ids, first_date, last_date, limit?}.',
    [json_input(), json_output()],
  );
  command('dataset show', 'Show one dataset definition.', [
    argument('dataset_id', '<DATASET_ID>', text, {}),
    json_output(),
  ]);

  const environment_inputs = (kinds: string[]) => [
    option('kind', '--kind <CHOICE>', choice(kinds), { required: true }),
    option('instance_id', '--instance-id <TEXT>', text, {}),
    option('environment_root', '--environment-root <PATH>', readable_path('any', false), {
      required: true,
    }),
    option('port', '--port <INTEGER>', integer(), {}),
    option(
      'credentials_env_file',
      '--credentials-env-file <PATH>',
      readable_path('any', false),
      {},
    ),
    option('repository_roots', '--repository-root <DIRECTORY>', readable_path('directory', true), {
      repeat: true,
    }),
  ];
  group('environment', 'Prepare and run isolated Panels environments.', 'host');
  command('environment app-build', 'Build and validate one host-native app at an exact SHA.', [
    option('source_root', '--source-root <DIRECTORY>', readable_path('directory', true), {
      required: true,
    }),
    option('requested_sha', '--requested-sha <TEXT>', text, { required: true }),
    option('candidate_app', '--candidate-app <DIRECTORY>', readable_path('directory', false), {
      required: true,
    }),
  ]);
  command('environment app-identity', 'Print the validated SHA of one app directory.', [
    option('app', '--app <DIRECTORY>', readable_path('directory', true), { required: true }),
  ]);
  command(
    'environment backup',
    'Create one verified snapshot of the database and the managed-file tree.',
    [
      option('source_db', '--source-db <FILE>', readable_path('file', true), { required: true }),
      option('backup_dir', '--backup-dir <DIRECTORY>', readable_path('directory', false), {
        required: true,
      }),
      option('deployed_revision', '--deployed-revision <TEXT>', text, { required: true }),
    ],
  );
  command(
    'environment backup-current',
    'Back up the database and files even when the installed app files changed.',
    [
      option('source_db', '--source-db <FILE>', readable_path('file', true), { required: true }),
      option('backup_dir', '--backup-dir <DIRECTORY>', readable_path('directory', false), {
        required: true,
      }),
      option('current_app', '--current-app <DIRECTORY>', readable_path('directory', true), {
        required: true,
      }),
    ],
  );
  command(
    'environment cleanup',
    'Inspect or safely maintain host-local Panels state (dry run by default).',
    [
      option('apply', '--apply', boolean, {
        default: false,
        description: 'Apply a fresh, immediately re-proven inventory.',
      }),
      json_output(),
    ],
  );
  command(
    'environment inspect',
    'Inspect one environment instance without exposing credential values.',
    [...environment_inputs(['live', 'staging']), json_output('json_output')],
  );
  command('environment prepare', 'Materialize one isolated environment instance.', [
    ...environment_inputs(['live', 'staging']),
    json_output('json_output'),
  ]);
  command('environment remove', 'Remove the stopped staging environment.', [
    ...environment_inputs(['staging']),
    json_output('json_output'),
  ]);
  command('environment reset', 'Rebuild staging fake state while keeping its prepared identity.', [
    ...environment_inputs(['staging']),
    json_output('json_output'),
  ]);
  command(
    'environment restore',
    "Restore a verified snapshot's database and files into a stopped live environment.",
    [
      option('snapshot', '--snapshot <DIRECTORY>', readable_path('directory', true), {
        required: true,
      }),
      option('destination_db', '--destination-db <FILE>', readable_path('file', false), {
        required: true,
      }),
      option('live_stopped', '--live-stopped', boolean, { required: true }),
    ],
  );
  command('environment run', 'Replace this process with panels serve for one prepared instance.', [
    ...environment_inputs(['staging']),
    option('test_mode', '--test-mode', boolean, { default: false, hidden: true }),
  ]);
  command(
    'environment status',
    'Collect a local operational snapshot without contacting the HTTP server.',
    [json_output()],
  );

  group('executor', 'Run a Panels executor on this machine.', 'host');
  command(
    'executor credential',
    'Install a registration or replacement credential into this executor root.',
    [option('source', '--file <FILE>', readable_path('file', true), { required: true })],
  );
  command(
    'executor health',
    "Print this executor's identity, process, last accepted lease, and any refusal.",
  );
  command(
    'executor permissions',
    'Show the access this executor needs. Only --check touches the directories.',
    [
      option('workspace', '--workspace <TEXT>', text, { required: true }),
      option('output', '--output <TEXT>', text, { required: true }),
      option('check', '--check', boolean, {
        default: false,
        description: 'Authorize the stated directory read and temporary output check.',
      }),
    ],
  );
  command('executor quiesce', 'Ask the running executor to stop taking new work.', [
    option('exit_when_ready', '--exit-when-ready', boolean, { default: false }),
  ]);
  command('executor retry', 'Look up the receipt of one earlier submission.', [
    argument('submission_id', '<SUBMISSION_ID>', text, {}),
    json_output(),
  ]);
  command('executor server-address', 'Check and save the HTTPS address of this machine’s server.', [
    option('url', '--url <URL>', text, { required: true }),
  ]);
  command('executor run', 'Run the executor service for one registered machine.', [
    option('executor_id', '--executor-id <TEXT>', text, { required: true }),
    option('application_revision', '--application-revision <TEXT>', text, { required: true }),
    option('panels_server_url', '--panels-server-url <TEXT>', text, { required: true }),
  ]);

  group('legacy-agents', 'Inspect agents from an old Panels build.', 'host');
  command(
    'legacy-agents dry-run',
    'Read startup retirement candidates without source writes or target signals.',
    [
      option('database_path', '--database-path <PATH>', readable_path('any', false), {
        required: true,
      }),
    ],
  );

  group('machine', 'Read and register named execution destinations.', 'data');
  command('machine list', 'List destination machines and whether each is available.', [
    json_output(),
  ]);
  command(
    'machine move-work',
    'Move work under you to a machine with a fresh conversation.',
    [
      argument('machine_id', '<MACHINE_ID>', text, {}),
      option('ticket_id', '--ticket <TEXT>', text, {}),
      option('manager_id', '--manager <TEXT>', text, {}),
      option('chief', '--chief', boolean, { default: false }),
      option('everything', '--everything', boolean, { default: false }),
      json_output(),
    ],
    { audience: 'supervisor' },
  );
  command(
    'machine register',
    'Register an extra machine and print its credential once.',
    [argument('name', '<NAME>', text, {}), json_output()],
    { audience: 'host' },
  );
  command(
    'machine join-command',
    "Register a machine, or the server's own machine code with --server-machine, and print its private join command.",
    [
      argument('name', '[NAME]', text, {}),
      option('home_url', '--home <TEXT>', text, { required: true }),
      option('server_machine', '--server-machine', boolean, {
        default: false,
        description:
          "Join the machine code on the server's own machine with the home identity. Use the local executor link socket as --home. This replaces the earlier home credential, so machine code that holds it is cut off until it gets the new one.",
      }),
    ],
    { audience: 'host' },
  );
  command(
    'machine replace-credential',
    'Revoke the credential of a machine and print its replacement once.',
    [argument('machine_id', '<MACHINE_ID>', text, {}), json_output()],
    { audience: 'host' },
  );

  group('chief', 'Change the Chief.', 'supervisor');
  command(
    'chief reset',
    'Start a fresh session for the Chief. It keeps its files and notes but loses its chat context.',
    [json_output()],
  );
  group('manager', 'Read and change Managers.', 'supervisor');
  group('manager artifact', "Read and write a Manager's own artifacts.", 'supervisor');
  command('manager artifact delete', 'Delete one Manager artifact.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    json_output(),
  ]);
  command('manager artifact list', 'List the openable artifact paths of a Manager.', [
    MANAGER_ID(),
    json_output(),
  ]);
  command('manager artifact read', 'Print one Manager artifact as exact text.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    json_output(),
  ]);
  command('manager artifact write', 'Write one Manager artifact.', [
    MANAGER_ID(),
    argument('artifact_path', '<ARTIFACT_PATH>', text, {}),
    ...text_input(),
    json_output(),
  ]);
  command('manager create', 'Create one Manager.', [
    option('title', '--title <TEXT>', text, { description: 'Manager title.', required: true }),
    option('project', '--project <TEXT>', text, { description: 'Project name.' }),
    option('project_id', '--project-id <TEXT>', text, { description: 'Project id.' }),
    option('backend', '--backend <BACKEND>', text, {
      description: 'Backend for its conversation.',
    }),
    option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
    option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
      description: 'Reasoning effort, for a model that takes one.',
    }),
    option('goal_file', '--goal-file <FILE>', readable_file, {
      description: 'Read the Manager purpose from this file, or - for stdin.',
    }),
    json_output(),
  ]);
  command('manager configure', "Change a Manager's backend, model, and reasoning effort.", [
    MANAGER_ID(),
    option('backend', '--backend <BACKEND>', text, {
      description: 'Backend for its conversation.',
    }),
    option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
    option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
      description: 'Reasoning effort, for a model that takes one.',
    }),
    json_output(),
  ]);
  command('manager delete', 'Delete one empty Manager permanently.', [
    MANAGER_ID(),
    option('yes', '--yes', boolean, {
      default: false,
      description: 'Confirm the permanent deletion.',
    }),
    json_output(),
  ]);
  command(
    'manager list',
    'List active Managers and the needs of their Tickets.',
    [
      option('search', '--search <TEXT>', text, { description: 'Find a Manager by title.' }),
      option('settled', '--settled', boolean, {
        default: false,
        description: 'Show settled Managers only.',
      }),
      option('all', '--all', boolean, {
        default: false,
        description: 'Show active and settled Managers.',
      }),
      option('project', '--project <TEXT>', text, { description: 'Only this project name.' }),
      option('project_id', '--project-id <TEXT>', text, { description: 'Only this project id.' }),
      ...page_inputs(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command('manager order', 'Move a Manager in the shared sidebar order. Owner and Chief only.', [
    MANAGER_ID(),
    option('before', '--before <MANAGER_ID>', text, {
      description: 'Place before this Manager. Choose exactly one of --before or --after.',
    }),
    option('after', '--after <MANAGER_ID>', text, {
      description:
        'Place after this Manager. New Managers append. Settled Managers retain their position.',
    }),
    json_output(),
  ]);
  command('manager request-recap', 'Ask a Manager below you for a fresh recap.', [
    MANAGER_ID(),
    json_output(),
  ]);
  command(
    'manager reset',
    'Start a fresh session for a Manager. It keeps its files and notes but loses its chat context.',
    [MANAGER_ID(), json_output()],
  );
  command('manager set', 'Change one Manager field. The goal field is its purpose.', [
    MANAGER_ID(),
    argument('field', '<FIELD>', choice(['goal', 'project', 'project-id', 'recap', 'title']), {}),
    ...text_input('value'),
    option('clear', '--clear', boolean, { default: false, description: 'Clear a nullable field.' }),
    json_output(),
  ]);
  command('manager settle', 'Mark a Manager settled, or active again with --active.', [
    MANAGER_ID(),
    option('active', '--active', boolean, {
      default: false,
      description: 'Return the Manager to active.',
    }),
    json_output(),
  ]);
  command(
    'manager show',
    'Read one Manager, or your own, with its visible page and Ticket needs.',
    [
      argument('manager_id', '[MANAGER_ID]', text, {}),
      argument('part_names', '[PART_NAMES...]', text, {
        description: 'Parts to print: goal, recap. Separate them by spaces or commas.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );

  group('measure', 'Define measures and read their dated values.', 'data');
  command('measure create', 'Create a measure from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('measure delete', 'Delete a measure that nothing depends on.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_output(),
  ]);
  command('measure edit', 'Change a measure from a JSON object with expected_revision.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('measure list', 'List measure definitions.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    option('source_id', '--source-id <TEXT>', text, {}),
    option('limit', '--limit <INTEGER>', integer(), { default: 30 }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command('measure manual-state', "Read a manual measure's state for today or one date.", [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    option('selected_date', '--date <TEXT>', text, {}),
    json_output(),
  ]);
  command('measure manual-write', 'Replace or increment a manual value from a JSON request.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command(
    'measure read',
    'Read dated values from a JSON request {measure_ids, first_date, last_date, limit?}.',
    [json_input(), json_output()],
  );
  command('measure schema', 'Show the measure create schema, examples, and notes.', [
    json_output(),
  ]);
  command('measure show', 'Show one measure definition.', [
    argument('measure_id', '<MEASURE_ID>', text, {}),
    json_output(),
  ]);

  group('measure-source', 'Configure measure sources and their runs.', 'data');
  command('measure-source create', 'Create a measure source from a JSON definition.', [
    json_input(),
    json_output(),
  ]);
  command('measure-source delete', 'Delete a measure source that nothing depends on.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source list', 'List measure sources and their collection health.', [
    option('project_id', '--project-id <TEXT>', text, {}),
    option('limit', '--limit <INTEGER>', integer(), { default: 30 }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command('measure-source request-run', 'Queue a run of a measure source from a JSON request.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);
  command('measure-source run-show', 'Show one run, its failure details, and test candidates.', [
    argument('run_id', '<RUN_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source runs', 'List the runs of one measure source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    option('limit', '--limit <INTEGER>', integer(), { default: 30 }),
    option('offset', '--offset <INTEGER>', integer(), { default: 0 }),
    json_output(),
  ]);
  command(
    'measure-source runtime',
    'Show the script helpers, context, and an executable example.',
    [json_output()],
  );
  command('measure-source schema', 'Show a measure-source request schema.', [
    argument('operation', '[OPERATION]', choice(['create', 'script', 'run']), {
      default: 'create',
    }),
    json_output(),
  ]);
  command(
    'measure-source set-responsible',
    'Set who answers for a measure source from a JSON object.',
    [argument('source_id', '<SOURCE_ID>', text, {}), json_input(), json_output()],
  );
  command(
    'measure-source set-schedule',
    `Set the daily schedule of a measure source from JSON. ${daily_time}`,
    [argument('source_id', '<SOURCE_ID>', text, {}), json_input(), json_output()],
  );
  command('measure-source show', 'Show the configuration and script revisions of a source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source status', 'Show the collection health and current activity of a source.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_output(),
  ]);
  command('measure-source submit-script', 'Save a new script for a measure source from JSON.', [
    argument('source_id', '<SOURCE_ID>', text, {}),
    json_input(),
    json_output(),
  ]);

  group('page', 'Read, edit, and preview the pages of Managers and the Chief.', 'data');
  command('page edit', 'Replace a Manager or Chief page from a JSON object {page}.', [
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: "Edit this Manager's own page document.",
    }),
    option('chief', '--chief', boolean, {
      default: false,
      description: 'Edit the Chief page document.',
    }),
    json_input(),
    json_output(),
  ]);
  command(
    'page preview',
    'Render a Manager or Chief page as the owner sees it, as desktop and phone PNGs.',
    [
      option('manager_id', '--manager <MANAGER_ID>', text, {
        description: "Render this Manager's page.",
      }),
      option('chief', '--chief', boolean, {
        default: false,
        description: 'Render the Chief page.',
      }),
      option('out', '--out <DIR>', text, {
        description: 'Save the images in this folder. Default: TMPDIR.',
      }),
      json_output(),
    ],
  );
  command('page schema', 'Show the page edit envelope, document schema, and examples.', [
    json_output(),
  ]);
  command('page show', 'Read a saved Manager or Chief page and its page_revision.', [
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: "Read this Manager's own page document.",
    }),
    option('chief', '--chief', boolean, {
      default: false,
      description: 'Read the Chief page document.',
    }),
    json_output(),
  ]);

  group('simulator', 'Manage disposable simulators for a Mac Ticket.', 'worker');
  command('simulator clone', 'Clone a simulator for this Ticket and print its new UDID.', [
    argument('source', '<SOURCE_UDID>', text),
    json_output(),
  ]);

  group('preview', "Publish a Ticket's running application as a preview link.", 'supervisor');
  const preview_ticket = () =>
    option('ticket_id', '--ticket <TICKET_ID>', text, {
      required: true,
      description: 'The Ticket whose application this is.',
    });
  command('preview prepare', "Reserve a preview base path on the Ticket's machine.", [
    preview_ticket(),
    json_output(),
  ]);
  command('preview register', "Check the Ticket's loopback listener and return its link.", [
    preview_ticket(),
    option('port', '--port <INTEGER>', integer(1024, 65535), { required: true }),
    json_output(),
  ]);
  command('preview show', "Show the Ticket's current preview and its link.", [
    preview_ticket(),
    json_output(),
  ]);
  command('preview stop', "End the Ticket's preview and close its open requests.", [
    preview_ticket(),
    json_output(),
  ]);

  group('project', 'List, read, create, and change projects.', 'data');
  command('project create', 'Create one project.', [
    option('name', '--name <TEXT>', text, { description: 'Project display name.', required: true }),
    option('summary', '--summary <TEXT>', text, { description: 'Project summary text.' }),
    option('folder_path', '--folder-path <TEXT>', text, {
      description: 'Absolute project folder path.',
    }),
    option('repository_url', '--repository-url <TEXT>', text, {
      description: 'Git repository URL for Ticket checkouts.',
    }),
    option('default_branch', '--default-branch <TEXT>', text, {
      description: 'Default Git branch for Ticket checkouts.',
    }),
    json_output(),
  ]);
  command('project list', 'List projects.', [...page_inputs(), json_output()]);
  command('project set', 'Change one project field.', [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument(
      'field',
      '<FIELD>',
      choice(['colour', 'default-branch', 'folder-path', 'name', 'repository-url', 'summary']),
      {
        description: `For colour, use --value 1 to ${PROJECT_COLOURS} or --clear for the automatic colour.`,
      },
    ),
    ...text_input('value'),
    option('clear', '--clear', boolean, { default: false, description: 'Clear the field.' }),
    json_output(),
  ]);
  command('project show', 'Read one project or its summary.', [
    argument('project_id', '<PROJECT_ID>', text, {}),
    argument('part_names', '[PART_NAMES...]', text, {
      description: 'Parts to print: summary.',
    }),
    json_output(),
  ]);

  command('recap', 'Write your own recap: your Ticket, your Manager, or the Chief.', text_input(), {
    audience: 'everyone',
  });
  command(
    'review',
    'Show what waits on the owner, oldest first, as Review shows it.',
    [json_output()],
    {
      audience: 'supervisor',
    },
  );

  command('restart', 'Ask the foreground Panels supervisor to replace its application.', [], {
    audience: 'host',
  });
  group('message', 'Check the delivery of a message you sent.');
  command(
    'message status',
    'Show delivery status for a message ID from send-message.',
    [argument('message_id', '<MESSAGE_ID>', text, {}), json_output()],
    { audience: 'everyone' },
  );
  command(
    'send-message',
    'Send one message to the owner, the Chief, a Ticket, or a Manager.',
    [
      option('owner', '--owner', boolean, { default: false, description: 'Send to the owner.' }),
      option('chief', '--chief', boolean, {
        default: false,
        description: 'Send to the Chief of Staff.',
      }),
      option('ticket_id', '--ticket <TICKET_ID>', text, {
        description: "Send to a Ticket's Worker.",
      }),
      option('manager_id', '--manager <MANAGER_ID>', text, { description: 'Send to a Manager.' }),
      option('mode', '--mode <CHOICE>', choice(['queue', 'steer', 'send_now']), {
        default: 'steer',
        description: 'Steer into the running turn, queue behind it, or interrupt it.',
      }),
      option('files', '--file <PATH>', text, {
        description:
          'Attach a file to the message. Repeat for each file. The recipient reads the path in its prompt.',
        repeat: true,
      }),
      ...text_input(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command('serve', 'Start the Panels web server and its background work.', [], {
    audience: 'host',
  });

  const skill_change_help =
    "The owner can edit skills directly. The Chief must first get the owner's explicit approval in chat for the exact change. If the proposal changes, the Chief must ask again. The server checks roles and does not check consent. Workers and Managers can propose changes but cannot edit skills.";
  const skill_change_command = (
    path: string,
    summary: string,
    inputs: Parameters<CliCommand['addInputs']>[0],
  ) => command(path, summary + ' ' + skill_change_help, inputs).summary(summary);

  group('skill', skill_change_help, 'config').summary('Read and edit the managed skills.');
  skill_change_command('skill apply', 'Apply a reviewed skill manifest in one step.', [
    json_input(),
    json_output(),
  ]);
  command(
    'skill check',
    'Report every skill that names a command, Stage, or skill this build lacks.',
    [json_output()],
  );
  skill_change_command(
    'skill delete',
    'Delete a skill and its folder, unless a Worker type uses it.',
    [argument('name', '<NAME>', text, {}), json_output()],
  );
  skill_change_command('skill edit', "Change a skill's description or its Markdown body.", [
    argument('name', '<NAME>', text, {}),
    option('description', '--description <TEXT>', text, {
      description: 'The one-line description in the frontmatter.',
    }),
    ...text_input(),
    json_output(),
  ]);
  command('skill list', 'List the managed skill names.', [json_output()]);
  command('skill show', 'Print the Markdown body of a skill.', [
    argument('name', '<NAME>', text, {}),
    json_output(),
  ]);
  skill_change_command('skill write-file', "Write a supporting file inside a skill's folder.", [
    argument('name', '<NAME>', text, {}),
    argument('path', '<PATH>', text, {}),
    ...text_input(),
    json_output(),
  ]);

  group('stalls', 'Alarm on stalled Panels work.', 'host');
  command('stalls watchdog', 'Alarm once on each open stall and on a stale checker heartbeat.', [
    option('db_path', '--db <FILE>', readable_path('file', true), { required: true }),
    option('state_dir', '--state-dir <DIRECTORY>', readable_path('directory', false), {
      required: true,
    }),
  ]);

  group('ticket', 'Read, decide, create, and steer Tickets.', 'supervisor');
  command('ticket approve', 'Approve the pending proposal of a Ticket and set its next ceiling.', [
    TICKET_ID(),
    option('ceiling', '--ceiling <STAGE>', text, {
      description: 'The next ceiling. Not needed for the final approval.',
    }),
    option('holder', '--holder <HOLDER>', text, {
      description:
        'Choose owner or the direct supervisor (chief or the assigned Manager id). If Consequences comes next, the current eligible holder stays. Otherwise the caller is the default if eligible. If neither applies, name a holder.',
    }),
    option('note', '--note <TEXT>', text, {
      description: 'Include instructions for the Worker in the approval.',
    }),
    option('kickoff_title', '--kickoff-title <TEXT>', text, {
      description: 'Retitle the Ticket while approving its brief.',
    }),
    option('proposal_id', '--proposal-id <INTEGER>', integer(1), {
      description: 'The proposal you read. Default: the proposal parked now.',
    }),
    json_output(),
  ]);
  command('ticket assign', 'Move a Ticket to a Manager or to the Chief.', [
    TICKET_ID(),
    option('chief', '--chief', boolean, { default: false, description: 'Assign to the Chief.' }),
    option('manager_id', '--manager <MANAGER_ID>', text, {
      description: 'Assign to this active Manager.',
    }),
    json_output(),
  ]);
  command('ticket backlog', 'Defer automatic Worker steps and keep the work.', [
    TICKET_ID(),
    json_output(),
  ]);
  command('ticket block', 'Make a Ticket wait for another Ticket.', [
    TICKET_ID(),
    option('blocker_id', '--by <TICKET_ID>', text, {
      description: 'The Ticket it waits for.',
      required: true,
    }),
    json_output(),
  ]);
  command(
    'ticket create',
    'Create one Ticket from JSON. Workers must supply a Brief and name its reviewer.',
    [
      json_input(),
      option('machine_id', '--machine-id <MACHINE_ID>', text, {
        description: 'Destination from panels machine list. Default: the home.',
      }),
      json_output(),
    ],
  );
  command('ticket delete', 'Delete one Ticket permanently.', [
    TICKET_ID(),
    option('force', '--force', boolean, {
      default: false,
      description: 'Delete a Ticket that still looks running.',
    }),
    json_output(),
  ]);
  command('ticket edit', 'Change Ticket fields from a JSON object.', [
    argument('ticket_id', '[TICKET_ID]', text, { description: 'Default: your own Ticket.' }),
    json_input(),
    json_output(),
  ]);
  command(
    'ticket history',
    "Read the messages in a Ticket's Worker conversation.",
    [
      argument('ticket_id', '[TICKET_ID]', text, {
        envNames: ['PLAN_TICKET_ID'],
        description: 'Default: your own Ticket.',
      }),
      option('previous', '--previous', boolean, {
        default: false,
        description: 'Read the Worker conversation before the current one.',
      }),
      option('limit', '--limit <INTEGER>', integer(1, 100), { default: 30 }),
      option('before', '--before <INTEGER>', integer(), {
        description: 'Read the page before this sequence.',
      }),
      option('after', '--after <INTEGER>', integer(), {
        description: 'Read forward from this sequence.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'ticket list',
    'List live Tickets and what each needs. ' + TICKET_FIELDS,
    [
      option('machine_id', '--machine-id <ID>', text, {
        description: 'Only Tickets assigned to this machine.',
      }),
      option('unblocked', '--unblocked', boolean, {
        description: 'Only Tickets with blocked=false, regardless of needs.',
      }),
      option('manager', '--manager <MANAGER_ID>', text, {
        description: "Only this Manager's Tickets.",
      }),
      option('chief', '--chief', boolean, {
        default: false,
        description: "Only the Chief's own Tickets.",
      }),
      option('needs', '--needs <NEED>', choice([...TICKET_NEEDS]), {
        description: `Only Tickets with this need. Repeat for more: ${TICKET_NEEDS.join(', ')}.`,
        repeat: true,
      }),
      option('backlog', '--backlog', boolean, {
        default: false,
        description: 'Show backlogged Tickets instead.',
      }),
      option('done', '--done', boolean, {
        default: false,
        description: 'Show done Tickets instead.',
      }),
      option('all', '--all', boolean, {
        default: false,
        description: 'Show live, backlogged, and done Tickets.',
      }),
      option('worker_type', '--worker-type <TEXT>', text, {
        description: 'Only this Worker type. Repeat for more.',
        repeat: true,
      }),
      option('stage', '--stage <STAGE>', text, {
        description: 'Only this Stage. Repeat for more.',
        repeat: true,
      }),
      option('exclude_stage', '--exclude-stage <STAGE>', text, {
        description: 'Leave out this Stage. Repeat for more.',
        repeat: true,
      }),
      option('search', '--search <TEXT>', text, { description: 'Case-insensitive text search.' }),
      option('project', '--project <TEXT>', text, { description: 'Only this project name.' }),
      option('project_id', '--project-id <TEXT>', text, { description: 'Only this project id.' }),
      ...page_inputs(),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command(
    'ticket propose',
    'File the proposal for the current Stage of your own Ticket. Prints the Stage it was filed at.',
    text_input().concat([
      option('stage', '--stage <STAGE>', text, {
        description:
          'Refuse to file unless the Ticket is at this Stage, for example needs_implementation.',
      }),
      json_output(),
    ]),
    { audience: 'worker' },
  );
  command(
    'ticket recheck-worker-cleanup',
    'Recheck Worker cleanup without starting work or discarding evidence.',
    [TICKET_ID(), json_output()],
  );
  command('ticket request-recap', 'Ask a Ticket below you for a fresh recap.', [
    TICKET_ID(),
    json_output(),
  ]);
  command('ticket restart-worker', 'Restart the Worker of a Ticket, optionally on another model.', [
    TICKET_ID(),
    option('backend', '--backend <BACKEND>', text, { description: 'Backend to restart on.' }),
    option('model', '--model <MODEL>', text, { description: 'Model on that backend.' }),
    option('reasoning_effort', '--reasoning-effort <TEXT>', text, {
      description: 'Reasoning effort, for a model that takes one.',
    }),
    json_output(),
  ]);
  command('ticket resume', 'Resume automatic Worker steps under the existing gates.', [
    TICKET_ID(),
    json_output(),
  ]);
  command('ticket schema', 'Show the keys that ticket create and ticket edit accept.', [
    argument('operation', '[OPERATION]', choice(['create', 'edit']), {
      description: 'create or edit. Default: both.',
    }),
    json_output(),
  ]);
  command('ticket send-back', 'Send the pending proposal of a Ticket back with guidance.', [
    TICKET_ID(),
    ...text_input(),
    option('proposal_id', '--proposal-id <INTEGER>', integer(1), {
      description: 'The proposal you read. Default: the proposal parked now.',
    }),
    json_output(),
  ]);
  command(
    'ticket show',
    'Read a Ticket, or your own, as a header and its parts. ' + TICKET_FIELDS,
    [
      argument('ticket_id', '[TICKET_ID]', text, {
        description: 'A Ticket id (t_...). Default: your own Ticket.',
      }),
      argument('part_names', '[PART_NAMES...]', text, {
        description: 'Parts to print. Separate them by spaces or commas.',
      }),
      option('send_back', '--send-back', boolean, {
        description: 'Read the current send-back reason and its delivery status.',
      }),
      json_output(),
    ],
    { audience: 'everyone' },
  );
  command('ticket unblock', 'Stop a Ticket waiting for another Ticket.', [
    TICKET_ID(),
    option('blocker_id', '--by <TICKET_ID>', text, {
      description: 'The Ticket it waits for.',
      required: true,
    }),
    json_output(),
  ]);

  group('worker-type', skill_change_help, 'config').summary('Read and declare the Worker types.');
  command('worker-type delete', 'Remove a Worker type. Its Tickets keep their stages and skill.', [
    argument('worker_type', '<WORKER_TYPE>', text, {}),
    json_output(),
  ]);
  command('worker-type list', 'List the Worker types.', [json_output()]);
  skill_change_command(
    'worker-type save',
    'Save a Worker type from JSON and generate its specialist skill. Put the Brief stage and its result first. For edits, include the original worker-type show record as edited_from.',
    [json_input(), json_output()],
  );
  command(
    'worker-type show',
    'Print a Worker type. Keep this original record for edited_from when you save an edit.',
    [argument('worker_type', '<WORKER_TYPE>', text, {}), json_output()],
  );
  skill_change_command(
    'worker-type skill',
    "Change the description or Markdown body of a Worker type's skill.",
    [
      argument('worker_type', '<WORKER_TYPE>', text, {}),
      option('description', '--description <TEXT>', text, {
        description: 'The one-line description in the frontmatter.',
      }),
      ...text_input(),
      json_output(),
    ],
  );
  return root;
}
