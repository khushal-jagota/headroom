import { build_facts_batch } from '../conversation/record/data/rebuild_facts.ts';
import { belongs } from '../conversation/views/logic/layout.ts';
import { TIMELINE_TURN_BATCH } from '../conversation/views/configuration.ts';
import { Selection } from '../conversation/views/data/selection.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { expect, test } from 'vitest';
import type { ConversationEventKind } from '../conversation/events.ts';
import { ConversationAccess, ResolvedConversationStart } from '../conversation/contracts.ts';
import {
  conversation_event_payload_from_canonical_json,
  conversation_event_payload_to_canonical_json,
} from '../conversation/record/codec.ts';
import {
  ConversationStore,
  ConversationStorePrimitives,
} from '../conversation/record/data/store.ts';
import { read_status, type ViewStatusLiveOutput } from '../conversation/views/status.ts';
import { open_turn, read_page } from '../conversation/views/data/storage.ts';
import { conversation_view_changes, history_message_rows } from '../conversation/views/routes.ts';
import { in_focus } from '../conversation/views/logic/bodies.ts';
import { event_effect } from '../conversation/views/logic/effects.ts';
import { fixture as database_fixture } from './ticket_fixture.ts';

const owner = { kind: 'owner', id: 'owner' };
const events: [ConversationEventKind, unknown][] = [
  [
    'prompt',
    {
      sender_label: 'owner',
      content: [{ piece: 'text', text: 'Work' }],
      mode: 'queue',
      sender: owner,
    },
  ],
  [
    'tool_call_started',
    { tool_call_id: 't1', title: 'Read', tool_kind: 'read', detail: '{"file_path":"a.ts"}' },
  ],
  ['tool_call_finished', { tool_call_id: 't1', tool_call_status: 'completed', detail: 'contents' }],
  [
    'tool_call_started',
    { tool_call_id: 't2', title: 'Bash', tool_kind: 'execute', detail: '{"command":"ls"}' },
  ],
  ['tool_call_finished', { tool_call_id: 't2', tool_call_status: 'completed', detail: 'a.ts' }],
  [
    'message_to_owner',
    {
      content: [{ piece: 'text', text: 'Done' }],
      sender_label: 'agent',
      recipient: owner,
      sender: { kind: 'ticket', id: 'w' },
    },
  ],
  ['turn_ended', { ending: 'completed', error_summary: null }],
];

const BRIEF = 'Work ticket t_demo — Shorter header.';
function decision(decided_by: object, note: string | null, attachment_count = 0) {
  const who = (decided_by as { kind: string }).kind === 'owner' ? 'Khushal' : 'Chief';
  return {
    decision: 'send_back',
    field_label: 'Wireframe',
    proposal_id: 2,
    decided_by,
    decided_by_label: who,
    note,
    attachment_count,
    worker_text:
      `${who} sent back the Wireframe proposal #2` + (note ? ` with this note:\n${note}` : '.'),
  };
}
/** A Worker step opener whose words are its decisions' words, then the brief. */
function opener(decisions: ReturnType<typeof decision>[], files: object[] = []) {
  return {
    sender_label: 'loop',
    content: [
      {
        piece: 'text',
        text: [...decisions.map((each) => each.worker_text), BRIEF].join('\n\n'),
      },
      ...files,
    ],
    mode: 'queue',
    system_generated: true,
    ...(decisions.length ? { step_decisions: decisions } : {}),
  };
}

function projected(recorded: [ConversationEventKind, unknown][] = events, backend = 'codex') {
  const database = database_fixture();
  const store = new ConversationStorePrimitives(database, { integer_now: () => 100 });
  store.create_conversation(
    new ResolvedConversationStart({
      conversation_id: 'c',
      backend_key: parse_backend_instance_id(backend),
      model: 'm',
      reasoning_effort: null,
      role_materials: null,
      workspace_folder: '/w',
      access: ConversationAccess.full,
    }),
  );
  database.write((tx) => {
    recorded.forEach(([kind, payload], index) => {
      const sequence = index + 1;
      const encoded = JSON.stringify(payload);
      tx.run(
        'INSERT INTO conversation_events (conversation_id,sequence,kind,payload,created_at) VALUES (?,?,?,?,?)',
        ['c', sequence, kind, encoded, 100 + sequence],
      );
    });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
      recorded.length,
      'c',
    ]);
  });
  return database;
}

// Focus keeps tool activity visible: its turn head counts the calls and opening that turn
// reaches them, while the Focus timeline itself stays free of tool rows.
test('Focus reaches a settled turn’s tool calls through its head', () => {
  // A final tool without a reply remains available to the Focus preview through Full.
  projected([...events.slice(0, 5), events[6]]).read((sql) => {
    expect(
      read_status(sql, 'c', 'focus', live, { running: false }).rest.latest_tool?.tool_call_id,
    ).toBe('t2');
  });
  projected().read((sql) => {
    const timeline = read_page(sql, 'c', 'focus');
    const turn = timeline.items.find((item) => item.kind === 'turn');
    expect(turn).toMatchObject({ kind: 'turn', tool_call_count: 2, settled: true });
    expect(timeline.items.some((item) => item.kind === 'work_group')).toBe(false);
    expect(
      timeline.items.some((item) => item.kind === 'row' && item.row_kind === 'tool_call'),
    ).toBe(false);

    const opened = read_page(sql, 'c', 'focus', { scope: { kind: 'turn', key: turn!.key } });
    const group = opened.items.find((item) => item.kind === 'work_group');
    expect(group).toMatchObject({ kind: 'work_group', entry_count: 2 });

    const run = read_page(sql, 'c', 'focus', { scope: { kind: 'work_group', key: group!.key } });
    expect(run.items.map((item) => item.kind === 'row' && item.row_kind)).toEqual([
      'tool_call',
      'tool_call',
    ]);
  });
});

test('Focus change frames carry tool calls only to an opened turn’s scopes', () => {
  projected().read((sql) => {
    const timeline = read_page(sql, 'c', 'focus');
    const turn = timeline.items.find((item) => item.kind === 'turn')!;
    const status = { stopped_without_ending: false } as Parameters<
      typeof conversation_view_changes
    >[5];
    const first = { sequence: 0, slot: 0 };
    const last = { sequence: events.length, slot: 1 };
    const changes = conversation_view_changes(
      sql,
      'c',
      'focus',
      0,
      [
        { scope: { kind: 'timeline', key: null }, first, last },
        { scope: { kind: 'turn', key: turn.key }, first, last },
      ],
      status,
    )!;
    const [timelineKeys, turnKeys] = changes.scope_changes.map((change) => change.item_keys);
    expect(timelineKeys.some((key) => key.startsWith('work:'))).toBe(false);
    expect(timelineKeys).not.toContain('e2');
    expect(turnKeys.some((key) => key.startsWith('work:'))).toBe(true);
  });
});

// Full opens a settled turn whole from its first page, with no request per turn or run.
// The live-change door must agree with that page, or a change lands where nothing is drawn.
test('Full’s timeline holds a settled turn whole, and its change frames agree', () => {
  const narration = (text: string): [ConversationEventKind, unknown] => [
    'agent_message',
    { content: [{ piece: 'text', text }] },
  ];
  const history: typeof events = [
    events[0],
    narration('Looking'),
    events[1],
    events[2],
    events[3],
    ['tool_call_finished', { tool_call_id: 't2', tool_call_status: 'failed', detail: 'boom' }],
    narration('One more'),
    [
      'tool_call_started',
      { tool_call_id: 't3', title: 'Grep', tool_kind: 'search', detail: '{"pattern":"x"}' },
    ],
    ['tool_call_finished', { tool_call_id: 't3', tool_call_status: 'completed', detail: 'x' }],
    ...events.slice(5),
  ];
  const database = projected(history);
  database.read((sql) => {
    const timeline = read_page(sql, 'c', 'full');
    expect(timeline.items.map((item) => item.key)).toEqual([
      'e1',
      'turn:e1',
      'e2',
      'work:e3',
      'e7',
      'work:e8',
      'e8',
      'e10',
      'e11',
    ]);
    expect(timeline.items.find((item) => item.key === 'work:e3')).toMatchObject({
      entry_count: 2,
      settled: true,
      call_summary: {
        kinds: [
          { kind: 'read', count: 1 },
          { kind: 'execute', count: 1 },
        ],
        failed_count: 1,
      },
    });
    // A run of one call is drawn as its call, so it needs no summary.
    expect(timeline.items.find((item) => item.key === 'work:e8')).not.toHaveProperty(
      'call_summary',
    );
    expect(read_page(sql, 'c', 'focus').items.map((item) => item.key)).toEqual([
      'e1',
      'turn:e1',
      'e10',
    ]);

    const status = { stopped_without_ending: false } as Parameters<
      typeof conversation_view_changes
    >[5];
    const range = {
      scope: { kind: 'timeline' as const, key: null },
      first: { sequence: 0, slot: 0 },
      last: { sequence: 11, slot: 1 },
    };
    const changes = conversation_view_changes(sql, 'c', 'full', 0, [range], status)!;
    expect(new Set(changes.scope_changes[0].item_keys)).toEqual(
      new Set(timeline.items.map((item) => item.key)),
    );
  });

  // Reuse the same history one event at a time. Compare an uninterrupted
  // subscriber with a new reader, including the failed call and turn end.
  const growing = projected([]);
  const tails = new Map<string, ReturnType<typeof open_turn>>();
  let now = 100;
  const store = new ConversationStore(growing, { integer_now: () => ++now });
  const live_history = history.slice();
  live_history.splice(4, 0, [
    'prompt',
    {
      mode: 'steer',
      sender_label: 'owner',
      sender_message_id: 'steer',
      sender: owner,
      content: [{ piece: 'text', text: 'Keep the originals' }],
    },
  ]);
  live_history.forEach(([kind, payload], after) => {
    store.append_events('c', [
      conversation_event_payload_from_canonical_json(kind, JSON.stringify(payload)),
    ]);
    growing.read((sql) => {
      for (const lens of ['focus', 'full'] as const) {
        const view = new Selection(sql, 'c', tails.get(lens));
        const current = read_status(sql, 'c', lens, live, { running: true }, view);
        const fresh = read_status(sql, 'c', lens, live, { running: true });
        expect(current).toEqual(fresh);
        expect(conversation_view_changes(sql, 'c', lens, after, [], current, view)).toEqual(
          conversation_view_changes(sql, 'c', lens, after, [], fresh),
        );
        tails.set(lens, open_turn(view, lens));
      }
    });
  });
});

// The one Focus rule decides every client's Focus, so each kind it adds or keeps out is
// pinned here, at the rule, rather than through each lens.
// Each case is [kind, payload, subagent, Focus shows it, Team shows it].
test('Focus and Team seeks in both directions match a full walk of the visibility fixtures', () => {
  const chief = { kind: 'chief', id: 'chief' };
  const cases: [ConversationEventKind, object, boolean, boolean, boolean?][] = [
    ['command_reply', { reply_text: 'Compacted.' }, false, true],
    [
      'prompt',
      {
        sender_label: 'Chief',
        content: [{ piece: 'text', text: 'x' }],
        mode: 'queue',
        sender: chief,
      },
      false,
      false,
      true,
    ],
    // Worker step openers: Focus shows the owner's decisions with a note, and no brief.
    ['prompt', opener([decision(owner, 'Make it one line.')]), false, true],
    ['prompt', opener([decision(chief, 'Make it one line.')]), false, false],
    ['prompt', opener([decision(owner, null)]), false, false],
    ['prompt', opener([]), false, false],
    [
      'prompt',
      { sender_label: 'Panels', content: [{ piece: 'text', text: 'x' }], mode: 'queue' },
      false,
      false,
    ],
    [
      'message_to_agent',
      {
        sender_label: 'w',
        content: [{ piece: 'text', text: 'x' }],
        sender: { kind: 'ticket', id: 'w' },
        recipient: chief,
      },
      false,
      false,
      true,
    ],
    [
      'proposal_filed',
      { ticket_id: 't_demo', ticket_title: 'Shorter header', field_label: 'Brief' },
      false,
      false,
      true,
    ],
    [
      'proposal_decided',
      {
        ticket_id: 't_demo',
        ticket_title: 'Shorter header',
        field_label: 'Wireframe',
        decision: 'approve',
      },
      false,
      false,
      true,
    ],
    ['safety_check_refused', { tool_call_id: 't', tool_name: 'Bash', reason: null }, false, true],
    ['background_task_started', { task_id: 'b', task_description: 'Watch' }, false, true],
    [
      'background_task_ended',
      { task_id: 'b', task_description: 'Watch', task_status: 'completed' },
      false,
      true,
    ],
    [
      'tool_call_started',
      { tool_call_id: 't', title: 'Task', tool_kind: 'other', detail: null },
      true,
      true,
    ],
    [
      'tool_call_started',
      { tool_call_id: 't', title: 'Read', tool_kind: 'read', detail: null },
      false,
      false,
    ],
    ['model_changed', { model: 'm', reasoning_effort: null }, false, false],
    ['agent_message', { content: [{ piece: 'text', text: 'Commentary' }] }, false, false],
    [
      'token_usage',
      { input_tokens: 10, output_tokens: 5, cached_input_tokens: 2, cost_usd: 0.01 },
      false,
      false,
    ],
    ['context_compacted', {}, false, false],
    [
      'prompt',
      { sender_label: 'owner', content: [{ piece: 'text', text: 'Legacy' }], mode: 'queue' },
      false,
      true,
    ],
  ];
  // Team is Focus plus what agents said to each other and what this agent decided. A decision
  // it received, in a Worker step opener, keeps Focus's rule.
  for (const [kind, values, subagent, shown, team = shown] of cases) {
    const payload = conversation_event_payload_from_canonical_json(kind, JSON.stringify(values));
    expect([kind, in_focus(payload, subagent)]).toEqual([kind, shown]);
    const effect = event_effect(payload, subagent);
    expect([kind, effect.focus_visible, effect.team_visible]).toEqual([kind, shown, team]);
  }
  // Put each kind beyond two silent batches. A shortcut that drops a newly
  // visible kind must disagree with the unfiltered walk in both directions.
  const gap = Array.from({ length: TIMELINE_TURN_BATCH * 2 + 1 }, () => events[6]);
  const isolated: typeof events = [...gap];
  for (const [kind, value] of cases) isolated.push([kind, value], ...gap);
  for (const event of [
    ...events,
    ['turn_ended', { ending: 'failed', error_summary: 'Stopped' }] as (typeof events)[number],
  ])
    isolated.push(event, ...gap);
  projected(isolated, 'claude').read((sql) => {
    const view = new Selection(sql, 'c');
    for (const lens of ['focus', 'team'] as const)
      for (const older of [true, false]) {
        const walk = (seek: boolean) => {
          const keys: string[] = [];
          for (const segment of view.segments(
            older ? view.latest : 1,
            older,
            seek ? lens : undefined,
          ))
            for (const item of segment.candidates)
              if (belongs(segment, item, lens, { kind: 'timeline', key: null }, false))
                keys.push(item.key);
          return keys;
        };
        expect(walk(true)).toEqual(walk(false));
      }
  });
});

// The order matters. The record can land before the machine
// reports its call. A subagent leaving its run is layout state no other test reaches.
test('a send-message call stands behind its record, and a subagent stands alone', () => {
  const bash = (id: string, command: string) =>
    [
      'tool_call_started',
      {
        tool_call_id: id,
        title: 'Bash',
        tool_kind: 'execute',
        detail: JSON.stringify({ command }),
      },
    ] as [ConversationEventKind, unknown];
  const finished = (id: string, tool_call_status = 'completed') =>
    ['tool_call_finished', { tool_call_id: id, tool_call_status, detail: null }] as [
      ConversationEventKind,
      unknown,
    ];
  const sent = {
    content: [{ piece: 'text', text: 'Holding the PR' }],
    sender_label: 'w',
    sender: { kind: 'ticket', id: 'w' },
    recipient: { kind: 'chief', id: 'chief' },
  };
  const database = projected(
    [
      [
        'prompt',
        {
          sender_label: 'owner',
          content: [{ piece: 'text', text: 'x' }],
          mode: 'queue',
          sender: owner,
        },
      ],
      ['tool_call_started', { tool_call_id: 'r1', title: 'Read', tool_kind: 'read', detail: null }],
      bash('s1', "panels send-message --chief <<'EOF'\nHolding the PR\nEOF"),
      ['message_to_agent', sent],
      finished('s1'),
      ['message_to_agent', { ...sent, delivery_failure: 'backend_did_not_start' }],
      bash('s2', 'echo hi | panels send-message --chief'),
      finished('s2', 'failed'),
      bash('s3', 'panels send-message --bogus'),
      finished('s3', 'failed'),
      bash('g1', 'grep -rn "panels send-message" docs'),
      [
        'tool_call_started',
        { tool_call_id: 'a1', title: 'Agent', tool_kind: 'other', detail: null },
      ],
      ['tool_call_started', { tool_call_id: 'r2', title: 'Read', tool_kind: 'read', detail: null }],
    ],
    'claude',
  );
  database.read((sql) => {
    // Shown calls and their runs: s1 hid after its record, s2 before it; s3 reached no
    // record, and a search for the words is no send. The subagent a1 is in no run.
    expect(
      [...new Selection(sql, 'c').segments(1, false)].flatMap((s) =>
        [...s.rows.values()]
          .filter((r) => r.row_kind === 'tool_call')
          .map(({ sequence, work_group_key }) => ({ sequence, work_group_key })),
      ),
    ).toEqual([
      { sequence: 2, work_group_key: 'work:e2' },
      { sequence: 9, work_group_key: 'work:e9' },
      { sequence: 11, work_group_key: 'work:e9' },
      { sequence: 12, work_group_key: null },
      { sequence: 13, work_group_key: 'work:e13' },
    ]);
    const rows = (lens: 'focus' | 'full') =>
      read_page(sql, 'c', lens).items.flatMap((item) =>
        item.kind === 'row' && item.row_kind !== 'tool_call' ? [item.row_kind] : [item.key],
      );
    // Focus: the owner's message and the subagent. Messages between agents and the steps
    // stay in Full.
    expect(rows('focus')).toEqual(['prompt', 'turn:e1', 'e12']);
    expect(rows('full')).toContain('message_to_agent');
  });
});

test('a queued message taken back to edit leaves no row; a plain discard keeps its row', () => {
  const discarded = (extra: object) =>
    conversation_event_payload_from_canonical_json(
      'prompt_discarded',
      JSON.stringify({
        sender_label: 'owner',
        content: [{ piece: 'text', text: 'Queued' }],
        sender: owner,
        ...extra,
      }),
    );
  const edited = discarded({ withdrawn_for_edit: true });
  // The mark survives the record, so a reload draws no ghost either.
  const stored = conversation_event_payload_to_canonical_json(edited);
  expect(JSON.parse(stored).withdrawn_for_edit).toBe(true);
  expect(
    event_effect(conversation_event_payload_from_canonical_json('prompt_discarded', stored))
      .row_kind,
  ).toBeNull();
  const removed = discarded({});
  expect(JSON.parse(conversation_event_payload_to_canonical_json(removed))).not.toHaveProperty(
    'withdrawn_for_edit',
  );
  expect(event_effect(removed).row_kind).toBe('prompt_discarded');
});

test('a resend folds the refused message it sends again away, in both lenses', () => {
  const words = {
    sender_label: 'owner',
    content: [{ piece: 'text', text: 'Retry' }],
    sender: owner,
  };
  const database = projected([
    [
      'prompt_delivery_refused',
      {
        ...words,
        mode: 'send_now',
        sender_message_id: 'a',
        refusal_reason: 'write_to_backend_failed',
      },
    ],
    ['prompt', { ...words, mode: 'queue', sender_message_id: 'b', reconciles_sequence: 1 }],
  ]);
  // A history page can end before the retry. Only the later page shows a message.
  expect(history_message_rows({ database }, 'c', [{ sequence: 1 }])).toEqual({});
  expect(history_message_rows({ database }, 'c', [{ sequence: 2 }])).toEqual({ 2: 'prompt' });
  database.read((sql) => {
    for (const lens of ['focus', 'full'] as const) {
      const kinds = read_page(sql, 'c', lens).items.flatMap((item) =>
        item.kind === 'row' ? [item.row_kind] : [],
      );
      expect(kinds).not.toContain('prompt_refused');
    }
  });
});

const live: ViewStatusLiveOutput = {
  runtime_epoch: 'test',
  output: () => null,
  status: () => [0, null, 0],
  latest_tool_id: () => null,
  progress: () => null,
  read_chunk: () => {
    throw new Error('No live output');
  },
};

test('Focus times overlapping background tasks through cancellation on their own turn', () => {
  const check = { task_id: 'check', task_description: 'Check tests' };
  const build = { task_id: 'build', task_description: 'Build package' };
  const first: [ConversationEventKind, unknown][] = [
    [
      'prompt',
      {
        sender_label: 'owner',
        text: 'Delegate the check',
        mode: 'queue',
        sender: owner,
        sent_at_unix_milliseconds: 100750,
      },
    ],
    ['background_task_started', check],
    ['background_task_started', build],
    ['turn_ended', { ending: 'failed', error_summary: 'Earlier failure' }],
  ];
  const cancelled: [ConversationEventKind, unknown] = [
    'background_task_ended',
    { ...build, task_status: 'cancelled' },
  ];
  const timing = (rows: typeof first) =>
    projected(rows).read(
      (sql) => read_status(sql, 'c', 'focus', live, { running: false }).rest.background_work,
    );
  // A reused ID belongs to the nearest start, not both rows.
  projected([...first, ['background_task_started', build], cancelled]).read((sql) => {
    const tasks = read_page(sql, 'c', 'full').items.filter(
      (i) => i.kind === 'row' && i.row_kind === 'background_task_started',
    );
    expect(tasks).toMatchObject([
      { body: { value: { task_status: null } } },
      { body: { value: { task_status: null } } },
      { body: { value: { task_status: 'cancelled' } } },
    ]);
  });
  // A task that preceded the prompt belongs to no turn.
  expect(
    timing([['background_task_started', build], first[0], first[3], cancelled]),
  ).toBeUndefined();
  // Losing the task without an end row must not invent a finish time.
  expect(timing(first)).toBeUndefined();
  first.push(['background_task_ended', { ...check, task_status: 'completed' }]);
  // Concurrent tasks share one interval. Cancellation ends it at the last event.
  expect(timing([...first, cancelled])).toEqual({
    key: 'turn:e1',
    started_at_unix_milliseconds: 100750,
    duration_seconds: 5,
    hidden_in_focus: false,
  });
  const withBuild = (rows: typeof first) => {
    const db = projected(rows);
    db.write((tx) =>
      tx.run("INSERT INTO conversation_background_tasks VALUES ('c','build','Build package')"),
    );
    return db;
  };
  withBuild(first).read((sql) => {
    const status = read_status(sql, 'c', 'focus', live, { running: false });
    expect(status.activity).toBe('background');
    expect(status.rest.background_work).toMatchObject({ key: 'turn:e1', duration_seconds: null });
  });

  const next: typeof first = [
    ...first,
    ['agent_turn_started', { turn_number: 2, reason: "Sub-agent 'Check tests' finished" }],
  ];
  withBuild(next).read((sql) => {
    const status = read_status(sql, 'c', 'focus', live, { running: true });
    expect(status.rest.latest_turn?.started_at_unix_milliseconds).toBe(106000);
    expect(status.rest.background_work).toBeUndefined();
  });
  // Even after the second turn settles, the old build belongs to the first.
  expect(
    timing([...next, ['turn_ended', { ending: 'completed', error_summary: null }], cancelled]),
  ).toMatchObject({ key: 'turn:e1', duration_seconds: 7 });
});

// A prompted turn no longer supplies every turn boundary. Prove the new start opens
// its own projected turn so status can name it and tools cannot attach to the old turn.
test('an agent-started turn owns its work and keeps background task history', () => {
  // The launch settles before its link arrives. A later outcome must replace
  // that launch on the live tail and on a fresh page, across the turn boundary.
  const link = { task_id: 'archive', run_id: 'run', task_description: 'Check tests' };
  const linked = projected(
    [
      events[0],
      [
        'tool_call_started',
        { title: 'Agent', tool_kind: 'other', tool_call_id: 'call', detail: null },
      ],
      [
        'tool_call_finished',
        { tool_call_id: 'call', tool_call_status: 'completed', detail: 'Launched' },
      ],
      ['background_task_started', link],
      ['turn_ended', { ending: 'completed' }],
      ['agent_turn_started', { turn_number: 2, reason: 'Reply' }],
      ['background_task_started', { ...link, tool_call_id: 'call' }],
      ['background_task_ended', { ...link, task_status: 'failed' }],
    ],
    'claude',
  );
  const check_link = () =>
    linked.read((sql) => {
      for (const lens of ['focus', 'full'] as const) {
        const status = read_status(sql, 'c', lens, live, { running: true });
        const changes = conversation_view_changes(sql, 'c', lens, 5, [], status)!;
        expect(changes.removed_keys).toEqual(expect.arrayContaining(['e2', 'e4']));
        expect(changes.status.background_tasks).toEqual([]);
        for (const items of [changes.upserts, read_page(sql, 'c', lens).items]) {
          expect(
            items.filter(
              (item) =>
                item.kind === 'row' &&
                (item.row_kind === 'tool_call' || item.row_kind.startsWith('background_')),
            ),
          ).toMatchObject([
            { key: 'e7', body: { value: { launches_subagent: true, task_status: 'failed' } } },
          ]);
        }
      }
    });
  check_link();
  linked.write((tx) => build_facts_batch(tx, 'c'));
  check_link();
  // Legacy launches and tasks can have identical descriptions. An absent
  // link must preserve both rows, even alongside a later run of the same task.
  const legacy = { task_id: link.task_id, task_description: link.task_description };
  const resumed = { ...link, run_id: 'second' };
  projected(
    [
      events[0],
      [
        'tool_call_started',
        {
          title: 'Agent',
          tool_kind: 'other',
          tool_call_id: 'old',
          detail: '{"description":"Check tests"}',
        },
      ],
      [
        'tool_call_finished',
        { tool_call_id: 'old', tool_call_status: 'completed', detail: 'Launched' },
      ],
      ['background_task_started', legacy],
      ['turn_ended', { ending: 'completed' }],
      ['background_task_ended', { ...legacy, task_status: 'completed' }],
      ['background_task_started', { ...link, tool_call_id: 'next' }],
      // Both orders in the same turn must keep the linked row. The next
      // turn settles each run separately, even with identical descriptions.
      ['background_task_started', link],
      ['background_task_started', resumed],
      ['background_task_started', { ...resumed, tool_call_id: 'resumed' }],
      ['turn_ended', { ending: 'completed' }],
      ['background_task_ended', { ...link, task_status: 'failed' }],
      ['background_task_ended', { ...resumed, task_status: 'completed' }],
    ],
    'claude',
  ).read((sql) => {
    for (const lens of ['focus', 'full'] as const) {
      const rows = read_page(sql, 'c', lens).items.filter(
        (item) =>
          item.kind === 'row' &&
          (item.row_kind === 'tool_call' || item.row_kind.startsWith('background_')),
      );
      expect(rows).toMatchObject([
        { key: 'e2', body: { value: { kind: 'tool_call', launches_subagent: true } } },
        { key: 'e4', body: { value: { launches_subagent: false, task_status: 'completed' } } },
        { key: 'e7', body: { value: { launches_subagent: true, task_status: 'failed' } } },
        { key: 'e10', body: { value: { launches_subagent: true, task_status: 'completed' } } },
      ]);
    }
  });
  const database = projected([
    ['prompt', { sender_label: 'owner', text: 'Delegate the check', mode: 'queue', sender: owner }],
    ['background_task_started', { task_id: 'task-1', task_description: 'Check tests' }],
    ['turn_ended', { ending: 'failed', error_summary: 'Earlier failure' }],
    [
      'background_task_ended',
      { task_id: 'task-1', task_description: 'Check tests', task_status: 'completed' },
    ],
    ['agent_turn_started', { turn_number: 2, reason: "Sub-agent 'Check tests' finished" }],
    [
      'tool_call_started',
      { tool_call_id: 't3', title: 'Read result', tool_kind: 'read', detail: null },
    ],
  ]);
  database.read((sql) => {
    const status = read_status(sql, 'c', 'focus', live, { running: true });
    expect(status).toMatchObject({
      turn_key: 'turn:e5',
      turn_running: true,
      rest: { last_boundary_failed: false },
    });
    const focus = read_page(sql, 'c', 'focus');
    expect(
      focus.items.find((item) => item.kind === 'row' && item.row_kind === 'agent_turn_started'),
    ).toMatchObject({
      body: {
        kind: 'inline',
        value: { kind: 'agent_turn_started', reason: "Sub-agent 'Check tests' finished" },
      },
    });
    expect(focus.items.find((item) => item.key === 'turn:e5')).toMatchObject({
      kind: 'turn',
      settled: false,
      started_at_unix_milliseconds: 105000,
      tool_call_count: 1,
    });
    // The task is one row in both lenses: its ending settles the row its start drew.
    for (const lens of ['focus', 'full'] as const)
      expect(
        read_page(sql, 'c', lens)
          .items.filter((item) => item.kind === 'row' && item.row_kind.startsWith('background_'))
          .map((item) => [item.key, item.kind === 'row' && item.body]),
      ).toMatchObject([
        ['e2', { value: { kind: 'background_task_started', task_status: 'completed' } }],
      ]);
    expect(new Selection(sql, 'c').latestTurn('full')?.key).toBe('turn:e5');
  });
});

// Messages between agents and decisions follow their own Focus rules. No turn line moves:
// a turn that only agents spoke in keeps its line, and a decision adds none.
test('decisions split from their Worker brief, keep through storage, and every turn keeps its Focus line', () => {
  const chief = { kind: 'chief', id: 'chief' };
  const worker = { kind: 'ticket', id: 'w' };
  const image = {
    piece: 'image',
    stored_file_id: 'f1',
    media_type: 'image/png',
    file_name: 'a.png',
  };
  const file = {
    piece: 'file',
    stored_file_id: 'f2',
    media_type: 'text/plain',
    file_name: 'b.txt',
    byte_count: 3,
  };
  const ended: [ConversationEventKind, unknown] = [
    'turn_ended',
    { ending: 'completed', error_summary: null },
  ];
  const sent = (recipient: object): [ConversationEventKind, unknown] => [
    'message_to_agent',
    {
      content: [{ piece: 'text', text: 'Is 44 px enough?' }],
      sender_label: 'w',
      sender: worker,
      recipient,
    },
  ];
  const database = projected([
    // 1-3: the Chief's question opens a turn in which only agents speak.
    [
      'prompt',
      {
        sender_label: 'Chief',
        content: [{ piece: 'text', text: 'Yes.' }],
        mode: 'queue',
        sender: chief,
        recipient: worker,
      },
    ],
    sent(chief),
    ended,
    // 4-5: a send-back from the owner and an approval from the Chief, with a file each.
    [
      'prompt',
      opener([decision(owner, 'Make it one line.', 1), decision(chief, null, 1)], [image, file]),
    ],
    ended,
    // 6-7: an opener recorded before decisions were recorded, with a picture.
    ['prompt', opener([], [image])],
    ended,
  ]);
  database.read((sql) => {
    const keys = (lens: 'focus' | 'team' | 'full') =>
      read_page(sql, 'c', lens).items.flatMap((item) =>
        item.kind === 'work_group' ? [] : [item.key],
      );
    // The first turn keeps its line in Focus, though its rows leave. The decision row is a row
    // of its turn, so that turn ends with its line after it. The opener with no decision
    // draws nothing in Focus, so its turn draws no line and no gap.
    expect(keys('focus')).toEqual(['turn:e1', 'e4', 'turn:e4']);
    // Team brings the agents' messages back, keeps every turn line where Focus has it, and
    // shows a received decision as Focus does. Its live changes admit the same rows.
    expect(keys('team')).toEqual(['e1', 'turn:e1', 'e2', 'e4', 'turn:e4']);
    const changed = conversation_view_changes(
      sql,
      'c',
      'team',
      0,
      [
        {
          scope: { kind: 'timeline', key: null },
          first: { sequence: 0, slot: 0 },
          last: { sequence: 7, slot: 1 },
        },
      ],
      { stopped_without_ending: false } as Parameters<typeof conversation_view_changes>[5],
    )!;
    expect(changed.scope_changes[0].item_keys.sort()).toEqual(keys('team').sort());
    expect(keys('full')).toEqual([
      'e1',
      'turn:e1',
      'e2',
      'e3',
      'e4',
      'turn:e4',
      'e5',
      'e6',
      'turn:e6',
      'e7',
    ]);
    const body = (sequence: number) => {
      const item = read_page(sql, 'c', 'full').items.find((each) => each.key === `e${sequence}`);
      return item?.kind === 'row' && item.body.kind === 'inline' ? item.body.value : null;
    };
    expect(body(4)).toMatchObject({
      kind: 'prompt',
      worker_step: {
        decisions: [
          {
            decision: 'send_back',
            field_label: 'Wireframe',
            decided_by: owner,
            decided_by_label: 'Khushal',
            note: 'Make it one line.',
            attachments: [{ piece: 'image', stored_file_id: 'f1' }],
            in_focus: true,
          },
          {
            decided_by: chief,
            note: null,
            attachments: [{ piece: 'file', stored_file_id: 'f2' }],
            in_focus: false,
          },
        ],
        brief: BRIEF,
        brief_attachments: [],
      },
    });
    // An old opener is all brief, its note and picture included.
    expect(body(6)).toMatchObject({
      worker_step: {
        decisions: [],
        brief: BRIEF,
        brief_attachments: [{ piece: 'image', stored_file_id: 'f1' }],
      },
    });
  });
  // A steer whose delivery is uncertain is sent again later from its stored record. The
  // record must keep the opener's decisions, or the resent opener shows as a plain brief.
  const values = { ...opener([decision(owner, 'Make it one line.')]), mode: 'steer' };
  for (const kind of ['prompt', 'prompt_delivery_uncertain'] as const) {
    const stored = conversation_event_payload_to_canonical_json(
      conversation_event_payload_from_canonical_json(kind, JSON.stringify(values)),
    );
    expect(JSON.parse(stored).step_decisions).toEqual(values.step_decisions);
  }
});

// Risk: a lens draws a turn's rows but not its line, so a gap between turns says nothing.
// Web and iPhone both draw a gap where the turn changes, and both read these pages, so the
// pages must carry a turn's line wherever they carry a row of it.
test('every lens that draws a row of a turn draws that turn’s line, for every ending', () => {
  const ended = (ending: string): [ConversationEventKind, unknown] => [
    'turn_ended',
    { ending, error_summary: ending === 'failed' ? 'Rate limited' : null },
  ];
  const subagent = (id: string): [ConversationEventKind, unknown][] => [
    ['tool_call_started', { tool_call_id: id, title: 'Agent', tool_kind: 'other', detail: null }],
    ['background_task_started', { task_id: `task-${id}`, task_description: id, tool_call_id: id }],
    ['tool_call_finished', { tool_call_id: id, tool_call_status: 'completed', detail: 'started' }],
  ];
  const step = opener([]);
  const chief = {
    sender_label: 'Chief',
    content: [{ piece: 'text', text: 'Go' }],
    mode: 'queue',
    sender: { kind: 'chief', id: 'chief' },
  };
  const woken = (reason: string): [ConversationEventKind, unknown] => [
    'agent_turn_started',
    { turn_number: 1, reason },
  ];
  const database = projected(
    [
      // An owner's turn that answers.
      ...events,
      // A step turn that only starts a subagent: the gap that stood alone in Focus.
      ['prompt', step],
      ...subagent('a'),
      ['agent_message', { content: [{ piece: 'text', text: 'Note' }] }],
      ended('completed'),
      // A step turn that draws nothing in Focus or Team: no line and no gap there.
      ['prompt', step],
      ['agent_message', { content: [{ piece: 'text', text: 'Note' }] }],
      ended('completed'),
      // A turn the agent started when a subagent finished, then one that was stopped.
      [
        'background_task_ended',
        { task_id: 'task-a', task_description: 'a', task_status: 'completed' },
      ],
      woken('Background task "a" completed'),
      ...subagent('b'),
      ended('completed'),
      woken('Background task "b" completed'),
      ended('interrupted'),
      // A Chief's turn that failed.
      ['prompt', chief],
      ...subagent('c'),
      ended('failed'),
    ],
    'claude',
  );
  database.read((sql) => {
    for (const lens of ['focus', 'team', 'full'] as const) {
      const items = read_page(sql, 'c', lens).items;
      const turns = new Set(items.flatMap((item) => (item.kind === 'turn' ? [item.key] : [])));
      for (const item of items) {
        if (item.kind !== 'row') continue;
        // A row that opens a turn belongs to it; a row between turns belongs to none.
        const opens = item.row_kind === 'prompt' || item.row_kind === 'agent_turn_started';
        const turn = item.turn_key ?? (opens ? `turn:e${item.order.sequence}` : null);
        if (turn !== null)
          expect(turns, `${lens}: ${item.key} draws without its turn's line`).toContain(turn);
      }
      // The step turn that drew nothing in the lens has no line there.
      expect(turns.has('turn:e14'), lens).toBe(lens === 'full');
      // Live changes admit the same turns as the page.
      const changed = conversation_view_changes(
        sql,
        'c',
        lens,
        0,
        [
          {
            scope: { kind: 'timeline', key: null },
            first: { sequence: 0, slot: 0 },
            last: { sequence: 99, slot: 1 },
          },
        ],
        { stopped_without_ending: false } as Parameters<typeof conversation_view_changes>[5],
      )!;
      const live = changed.scope_changes[0].item_keys.filter((key) => key.startsWith('turn:'));
      expect(live.sort(), lens).toEqual([...turns].sort());
    }
  });
});
