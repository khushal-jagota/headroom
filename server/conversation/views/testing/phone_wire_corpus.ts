/**
 * What the iPhone app receives, from the server's own code: one event of every conversation
 * event kind goes through the real projection, and every page and status the phone can read
 * of it is written out. The phone test decodes this file, so a server shape that the phone
 * cannot read fails there. `phone_wire_corpus.test.ts` fails when this file is out of date,
 * and `tools/write_phone_wire_fixture.ts` writes it again.
 */
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import type { Database } from '../../../core/database/index.ts';
import { ConversationAccess, ResolvedConversationStart } from '../../contracts.ts';
import type { ConversationEventKind } from '../../events.ts';
import {
  message_content_json_entries,
  message_content_from_stored,
} from '../../message_content.ts';
import { ConversationStorePrimitives } from '../../record/data/store.ts';
import { encode_wire, read_page } from '../data/storage.ts';
import { CONVERSATION_VIEW_LENSES } from '../contracts.ts';
import { read_status, type ViewStatusLiveOutput } from '../status.ts';

export const PHONE_WIRE_FIXTURE_PATH = 'ios/PanelsTests/Fixtures/conversation-wire.json';

const owner = { kind: 'owner', id: 'owner' };
const chief = { kind: 'chief', id: 'chief' };
const image = {
  piece: 'image',
  stored_file_id: 'f-img',
  media_type: 'image/png',
  file_name: 'shot.png',
  width: 1206,
  height: 2622,
};
const file = {
  piece: 'file',
  stored_file_id: 'f-doc',
  media_type: 'application/pdf',
  file_name: 'notes.pdf',
  byte_count: 2048,
};
const video = {
  piece: 'file',
  stored_file_id: 'f-vid',
  media_type: 'video/mp4',
  file_name: 'clip.mp4',
  byte_count: 99999,
  width: 1080,
  height: 1920,
};
const text = (value: string) => [{ piece: 'text', text: value }];
const prompt = (value: string, extra: object = {}) => ({
  content: text(value),
  sender_label: 'You',
  mode: 'queue',
  sender_message_id: 'm-' + value.replace(/\W/g, ''),
  sent_at_unix_milliseconds: 1000,
  sender: owner,
  ...extra,
});

const EVENTS: [ConversationEventKind, object][] = [
  [
    'prompt',
    prompt('First with files', { content: [...text('First with files'), image, file, video] }),
  ],
  ['agent_turn_started', { reason: 'Scheduled check', turn_number: 1 }],
  ['agent_message', { content: text('Commentary') }],
  [
    'tool_call_started',
    { tool_call_id: 'tc1', title: 'Run tests', tool_kind: 'execute', detail: 'npm test' },
  ],
  ['tool_call_finished', { tool_call_id: 'tc1', tool_call_status: 'completed', detail: 'ok' }],
  ['tool_call_started', { tool_call_id: 'tc2', title: 'Read', tool_kind: 'read', detail: null }],
  ['tool_call_finished', { tool_call_id: 'tc2', tool_call_status: 'failed', detail: null }],
  [
    'plan_updated',
    {
      entries: [
        { text: 'Step one', status: 'completed' },
        { text: 'Step two', status: 'in_progress' },
        { text: 'Step three', status: 'pending' },
      ],
    },
  ],
  [
    'permission_asked',
    {
      ask_id: 'ask1',
      title: 'Allow write?',
      detail: 'file a.txt',
      reason: 'needs edit',
      options: [
        { option_id: 'o1', label: 'Allow', option_kind: 'allow_once' },
        { option_id: 'o2', label: 'Deny', option_kind: 'reject_once' },
      ],
    },
  ],
  [
    'permission_answered',
    { ask_id: 'ask1', option_id: 'o1', fate: 'saved', answer_id: 'an1', operation_id: 'op1' },
  ],
  ['answer_applied', { answer_id: 'an1' }],
  [
    'user_input_requested',
    {
      request_id: 'ui1',
      questions: [
        {
          question_id: 'q1',
          header: 'Pick',
          question: 'Which one?',
          multi_select: false,
          allow_other: true,
          options: [
            { label: 'A', description: 'first' },
            { label: 'B', description: 'second' },
          ],
        },
        {
          question_id: 'q2',
          header: 'More',
          question: 'Any more?',
          multi_select: true,
          allow_other: false,
          options: [{ label: 'X', description: 'x' }],
        },
      ],
    },
  ],
  [
    'user_input_answered',
    {
      request_id: 'ui1',
      fate: 'applied',
      answer_id: 'an2',
      operation_id: 'op2',
      answers: { q1: { answers: ['A'], attachments: [image] }, q2: { answers: ['X'] } },
    },
  ],
  ['model_changed', { model: 'gpt-x', reasoning_effort: 'high' }],
  [
    'token_usage',
    {
      context_input_tokens: 1200,
      input_tokens: 1000,
      output_tokens: 200,
      cached_input_tokens: 50,
      cost_usd: 0.0123,
    },
  ],
  ['context_compacted', {}],
  ['safety_check_refused', { tool_call_id: 'tc3', tool_name: 'shell', reason: 'blocked' }],
  ['command_reply', { reply_text: 'Command output' }],
  ['system_notice', { notice_text: 'Notice text' }],
  ['ticket_created', { ticket_id: 't_abc', title: 'New ticket' }],
  [
    'proposal_filed',
    { ticket_id: 't_abc', ticket_title: 'New ticket', field_label: 'What Changes' },
  ],
  [
    'proposal_decided',
    {
      ticket_id: 't_abc',
      ticket_title: 'New ticket',
      field_label: 'Brief',
      decision: 'send_back',
    },
  ],
  ['background_task_started', { task_id: 'bg1', task_description: 'Long job' }],
  [
    'background_task_ended',
    { task_id: 'bg1', task_description: 'Long job', task_status: 'completed' },
  ],
  ['background_task_started', { task_id: 'bg2', task_description: 'Still running' }],
  [
    'credential_request',
    {
      request: {
        kind: 'credential_request',
        request_id: 'cr1',
        name: 'API key',
        provider: 'Example',
        use: 'deploy',
        auth_kind: 'header',
        header_name: 'X-Key',
        fields: null,
        help: 'Paste it',
        help_url: 'https://example.com',
        replacement: { credential_id: 'c0', name: 'Old', revision: 2 },
        state: 'saved',
        credential: {
          id: 'c1',
          reference: { scheme: 'local', name: 'key' },
          auth_kind: 'header',
          revision: 3,
        },
        delivery: { attempt_id: 'at1', status: 'injected', refusal_reason: null },
      },
    },
  ],
  [
    'credential_request',
    {
      request: {
        kind: 'credential_request',
        request_id: 'cr2',
        name: 'Login',
        provider: 'Example',
        use: 'login',
        auth_kind: 'fields',
        header_name: null,
        fields: [
          { name: 'user', file: false },
          { name: 'cert', file: true },
        ],
        help: null,
        help_url: null,
        replacement: null,
        state: 'pending',
        credential: null,
        delivery: null,
      },
    },
  ],
  [
    'message_to_owner',
    {
      content: [...text('Message to owner'), image],
      sender: { kind: 'ticket', id: 't_abc' },
      recipient: owner,
      sender_label: 'Worker',
      sender_message_id: 'mo1',
      sent_at_unix_milliseconds: 2000,
    },
  ],
  [
    'message_to_agent',
    {
      content: text('Holding the PR'),
      sender: { kind: 'ticket', id: 't_abc' },
      recipient: chief,
      sender_label: 'Worker',
      delivery_failure: null,
    },
  ],
  ['agent_message', { content: text('Final answer') }],
  ['turn_ended', { ending: 'completed', error_summary: null, automatic_compaction_result: null }],
  [
    'prompt_delivery_refused',
    {
      ...prompt('Refused one'),
      mode: 'steer',
      refusal_reason: 'backend_cannot_steer',
      refusal_detail: 'cannot steer',
    },
  ],
  ['prompt_delivery_uncertain', { ...prompt('Uncertain one'), failure_detail: 'lost' }],
  [
    'prompt_discarded',
    { ...prompt('Discarded one'), suppression_reason: 'edited', withdrawn_for_edit: true },
  ],
  [
    'prompt',
    prompt('From chief', {
      sender: chief,
      sender_label: 'Chief',
      recipient: { kind: 'ticket', id: 't_abc' },
    }),
  ],
  ['explicit_reply_missing', { prompt_sender: chief }],
  ['agent_message', { content: text('Reply then failure') }],
  [
    'turn_ended',
    { ending: 'failed', error_summary: 'Backend crashed', automatic_compaction_result: null },
  ],
  ['prompt', prompt('Third')],
  [
    'tool_call_started',
    { tool_call_id: 'tc4', title: 'Unfinished', tool_kind: 'execute', detail: 'sleep' },
  ],
  [
    'user_input_requested',
    {
      request_id: 'ui2',
      questions: [
        {
          question_id: 'q3',
          header: 'H',
          question: 'Dead ask?',
          multi_select: false,
          allow_other: false,
          options: [],
        },
      ],
    },
  ],
  ['user_input_failed', { request_id: 'ui2', detail: 'expired' }],
  [
    'turn_ended',
    { ending: 'interrupted', error_summary: null, automatic_compaction_result: 'not_compacted' },
  ],
  ['prompt', prompt('Fourth, still running')],
  ['agent_message', { content: text('Working on it') }],
  // A Worker step opener: the owner's send-back with a picture, the Chief's approval, the brief.
  [
    'prompt',
    {
      content: [
        ...text(
          'Khushal sent back the Plan proposal #2 with this note:\nShorter, please.\n\n' +
            'Chief approved the Wireframe proposal.\n\nWork ticket t_abc — the brief.',
        ),
        image,
      ],
      sender_label: 'loop',
      mode: 'steer',
      sender_message_id: 'm-opener',
      sender: null,
      system_generated: true,
      step_decisions: [
        {
          decision: 'send_back',
          field_label: 'Plan',
          proposal_id: 2,
          decided_by: owner,
          decided_by_label: 'Khushal',
          note: 'Shorter, please.',
          attachment_count: 1,
          worker_text: 'Khushal sent back the Plan proposal #2 with this note:\nShorter, please.',
        },
        {
          decision: 'approve',
          field_label: 'Wireframe',
          proposal_id: 1,
          decided_by: chief,
          decided_by_label: 'Chief',
          note: null,
          attachment_count: 0,
          worker_text: 'Chief approved the Wireframe proposal.',
        },
      ],
    },
  ],
];

const no_live_output: ViewStatusLiveOutput = {
  runtime_epoch: 'epoch',
  output: () => null,
  read_chunk: () => {
    throw new Error('the corpus has no live output');
  },
  status: () => [0, null, 0] as const,
  latest_tool_id: () => null,
  progress: () => null,
} as unknown as ViewStatusLiveOutput;

/** Every document of the corpus, keyed by what it is. The database must be empty and private. */
export function phone_wire_corpus(database: Database): Record<string, unknown> {
  const conversation_id = 'corpus';
  new ConversationStorePrimitives(database, { integer_now: () => 100 }).create_conversation(
    new ResolvedConversationStart({
      conversation_id,
      backend_key: parse_backend_instance_id('codex'),
      model: 'm',
      reasoning_effort: null,
      role_materials: null,
      workspace_folder: '/w',
      access: ConversationAccess.full,
    }),
  );
  database.write((tx) => {
    EVENTS.forEach(([kind, payload], index) => {
      const encoded = JSON.stringify(payload);
      const sequence = index + 1;
      tx.run(
        'INSERT INTO conversation_events (conversation_id,sequence,kind,payload,created_at) VALUES (?,?,?,?,?)',
        [conversation_id, sequence, kind, encoded, 100 + index],
      );
    });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
      EVENTS.length,
      conversation_id,
    ]);
  });
  const corpus: Record<string, unknown> = {};
  const wire = (value: unknown) => JSON.parse(encode_wire(value)) as unknown;
  database.read((sql) => {
    for (const lens of CONVERSATION_VIEW_LENSES) {
      for (const stopped of [false, true])
        corpus[`page:${lens}:timeline:stopped=${stopped}`] = wire(
          read_page(sql, conversation_id, lens, { stopped }),
        );
      const scopes = new Map<string, { kind: 'turn' | 'work_group'; key: string }>();
      for (const either of CONVERSATION_VIEW_LENSES)
        for (const item of read_page(sql, conversation_id, either).items)
          if (item.kind === 'turn' || item.kind === 'work_group')
            scopes.set(`${item.kind}:${item.key}`, { kind: item.kind, key: item.key });
      for (const [name, scope] of scopes)
        corpus[`page:${lens}:${name}`] = wire(read_page(sql, conversation_id, lens, { scope }));
      for (const running of [true, false, null])
        corpus[`status:${lens}:running=${running}`] = wire(
          read_status(sql, conversation_id, lens, no_live_output, {
            running,
            permission_ids: ['ask1'],
            input_ids: ['ui1'],
          }),
        );
    }
  });
  // A held prompt carries its words in the shape the configuration route writes.
  corpus['held_prompts'] = [text('Plain words'), [...text('Words and a file'), file]].map(
    (content, index) => ({
      held_prompt_id: `held-${index}`,
      sender_message_id: `held-message-${index}`,
      ...message_content_json_entries(message_content_from_stored({ content })),
    }),
  );
  return corpus;
}
