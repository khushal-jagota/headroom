import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ConversationAccess, ResolvedConversationStart } from '../../conversation/contracts.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { LettaChild } from './child.ts';

// Risk: Dangerous mode reaches Letta Code only through its launch arguments, and no test launched
// Letta Code before. A scripted peer stands in for the CLI, so Letta Code itself never runs.
const PEER = `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('0.34.103 (Letta Code)');
  process.exit(0);
}
appendFileSync(process.env.LETTA_CONFIG_DIR + '/launches.jsonl', JSON.stringify(args) + '\\n');
const model = args[args.indexOf('--model') + 1];
const init = { type: 'system', subtype: 'init', agent_id: 'agent-local-peer', conversation_id: 'local-conv-peer', model };
process.stdout.write(JSON.stringify(init) + '\\n');
process.stdin.resume();
`;

test('Letta Code starts unrestricted only while Dangerous mode is on', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'letta-peer-'));
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const worker_supervision = uncontained_worker_supervision(one_shot_children);
  try {
    writeFileSync(join(folder, 'peer.mjs'), PEER);
    const executable = join(folder, 'letta');
    writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${folder}/peer.mjs" "$@"\n`);
    chmodSync(executable, 0o755);
    const host = {
      environment: { LETTA_CONFIG_DIR: folder, PATH: process.env.PATH },
      panels_server_url: 'http://127.0.0.1:9',
      child_processes,
      one_shot_children,
      worker_supervision,
      executable,
    };
    const launch = async (conversation_id: string, dangerous_mode: boolean) => {
      const resolved_start = new ResolvedConversationStart({
        conversation_id,
        backend_key: parse_backend_instance_id('letta'),
        model: 'ollama/peer',
        reasoning_effort: null,
        role_materials: null,
        workspace_folder: folder,
        access: ConversationAccess.full,
        dangerous_mode,
      });
      const child = new LettaChild(
        host,
        {
          resolved_start,
          event_sink: { report: async () => {} },
          message_files: {} as ConversationMessageFiles,
        },
        join(folder, 'records'),
      );
      try {
        await child.start(resolved_start, { vendor_session_cursor: null });
      } finally {
        await child.stop();
      }
    };
    await launch('off', false);
    await launch('on', true);
    const modes = readFileSync(join(folder, 'launches.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const args = JSON.parse(line) as string[];
        return args[args.indexOf('--permission-mode') + 1];
      });
    expect(modes).toEqual(['standard', 'unrestricted']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
