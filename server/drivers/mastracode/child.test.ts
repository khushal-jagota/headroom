import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { TurnEnded } from '../../conversation/backends/contracts.ts';
import {
  ConversationAccess,
  PromptDeliveryMode,
  ResolvedConversationStart,
} from '../../conversation/contracts.ts';
import { text_message_content } from '../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { MastraChild } from './child.ts';

// Risk: Dangerous mode reaches MastraCode only through the bridge's launch arguments, its yolo
// state and the policy it hands runMC. No test launched MastraCode before. A scripted SDK stands
// in for the npm package, so MastraCode itself never runs.
const SDK = `
import { appendFileSync } from 'node:fs';
const log = (value) => appendFileSync(process.env.MASTRA_APP_DATA_DIR + '/sdk.jsonl', JSON.stringify(value) + '\\n');
export const autoApprovePolicy = {
  onToolApproval: () => 'approve',
  onSuspension: (event) => event.toolName === 'ask_user' ? { resumeData: 'best judgment' } : { resumeData: 'Yes' },
};
export const denyPolicy = { onToolApproval: () => 'deny', onSuspension: () => ({ abort: true }) };
export async function createMastraCode(options) {
  let state = { ...options.initialState }, resource = null, model = null;
  log({ initial_yolo: options.initialState.yolo });
  const session = {
    thread: { create: async () => {}, getId: () => 'thread-1', getById: async () => null, switch: async () => {} },
    model: { switch: async (value) => { model = value; }, get: () => model },
    state: { set: async (value) => { state = { ...state, ...value }; log({ yolo: state.yolo }); }, get: () => state },
    identity: { getResourceId: () => resource },
    abort() {},
  };
  const controller = {
    listAvailableModels: async () => [{ id: 'peer/model', hasApiKey: true }],
    setResourceId: async (_session, value) => { resource = value.resourceId; },
  };
  return { controller, session };
}
export function runMC({ policy, thread }) {
  log({
    tool: policy.onToolApproval({ type: 'tool_approval_required' }),
    access: policy.onSuspension({ toolName: 'request_access', suspendPayload: {} }),
    question: policy.onSuspension({ toolName: 'ask_user', suspendPayload: {} }),
  });
  return {
    async *[Symbol.asyncIterator]() { yield { type: 'agent_start' }; },
    result: Promise.resolve({ status: 'completed', finishReason: 'complete', threadId: thread.id, text: 'done' }),
  };
}
`;

test('MastraCode runs with yolo and approves tools only while Dangerous mode is on', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'mastracode-peer-'));
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const worker_supervision = uncontained_worker_supervision(one_shot_children);
  try {
    const package_root = join(folder, 'mastracode');
    mkdirSync(join(package_root, 'dist'), { recursive: true });
    writeFileSync(
      join(package_root, 'package.json'),
      JSON.stringify({
        name: 'mastracode',
        version: '0.52.1',
        main: 'dist/index.mjs',
        bin: { mastracode: 'dist/cli.js' },
      }),
    );
    writeFileSync(join(package_root, 'dist', 'cli.js'), '');
    writeFileSync(join(package_root, 'dist', 'index.mjs'), SDK);
    const host = {
      environment: { MASTRA_APP_DATA_DIR: folder, PATH: process.env.PATH },
      panels_server_url: 'http://127.0.0.1:9',
      child_processes,
      one_shot_children,
      worker_supervision,
      executable: join(package_root, 'dist', 'cli.js'),
    };
    const run_one_turn = async (conversation_id: string, dangerous_mode: boolean) => {
      const resolved_start = new ResolvedConversationStart({
        conversation_id,
        backend_key: parse_backend_instance_id('mastracode'),
        model: 'peer/model',
        reasoning_effort: null,
        role_materials: null,
        workspace_folder: folder,
        access: ConversationAccess.full,
        dangerous_mode,
      });
      const ended: TurnEnded[] = [];
      const child = new MastraChild(
        host,
        {
          resolved_start,
          event_sink: {
            report: async (_token, event) => {
              if (event instanceof TurnEnded) ended.push(event);
            },
          },
          message_files: {} as ConversationMessageFiles,
        },
        join(folder, 'records'),
      );
      try {
        await child.start(resolved_start, { vendor_session_cursor: null });
        const content = text_message_content('work');
        await child.write_prompt({ conversation_id, turn_number: 1 }, content, {
          sender_label: 'Owner',
          sender_content: content,
          mode: PromptDeliveryMode.queue,
          selection_change: null,
        });
        await vi.waitFor(() => expect(ended.map((event) => event.ending)).toEqual(['completed']));
      } finally {
        await child.stop();
      }
    };
    await run_one_turn('off', false);
    await run_one_turn('on', true);
    expect(
      readFileSync(join(folder, 'sdk.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { initial_yolo: false },
      { yolo: false },
      { tool: 'deny', access: { abort: true }, question: { abort: true } },
      { initial_yolo: true },
      { yolo: true },
      // A question is not a permission. It still aborts, as it does with Dangerous mode off.
      { tool: 'approve', access: { resumeData: 'Yes' }, question: { abort: true } },
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
