import { default_instance_id_for_driver } from '../core/identity.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  ConversationAccess,
  ConversationRoleMaterials,
  ResolvedConversationStart,
} from '../../conversation/contracts.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { AcpLauncher } from '../acp/client.ts';
import type { ExecutorCatalogCustody, ExecutorDriverHost } from '../core/executor.ts';
import type { StatusProbeContext } from '../core/status.ts';
import { installed_acp_driver } from './driver.ts';
import { configured_agent } from './runtime.ts';

test('a saved agent selects only the local command, despite project, Ticket and remote inputs', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-selection-'));
  const launch = vi.spyOn(AcpLauncher.prototype, 'start').mockRejectedValue(new Error('captured'));
  try {
    const config = {
      name: 'Local',
      executable: process.execPath,
      args: ['one argument', 'literal $HOME'],
    };
    expect(() => configured_agent('one', { ...config, executable: './agent' })).toThrow();
    const local = configured_agent('one', config);
    const other = configured_agent('two', config);
    const host = {
      environment: {},
      executable: '/remote',
      panels_server_url: 'http://127.0.0.1:9',
    } as ExecutorDriverHost;
    const card = await local
      .catalog(host, {} as ExecutorCatalogCustody)
      .status.probe({} as StatusProbeContext);
    expect(JSON.stringify(card)).not.toContain(config.executable);
    expect(JSON.stringify(card)).not.toContain(config.args[0]);
    const decoy = JSON.stringify({ executable: '/project', args: ['changed'] });
    writeFileSync(join(folder, 'installed-acp.json'), decoy);
    const start = new ResolvedConversationStart({
      backend_key: default_instance_id_for_driver(installed_acp_driver.driver_kind),
      conversation_id: 'private',
      model: card.default_model_id!,
      reasoning_effort: null,
      workspace_folder: folder,
      access: ConversationAccess.full,
      role_materials: new ConversationRoleMaterials({
        role_text: decoy,
        identity_environment_variables: [['PLAN_CONVERSATION_ID', 'private']],
      }),
    });
    const run = (driver: typeof local, request: ResolvedConversationStart) =>
      driver
        .child_factory(host)({
          resolved_start: request,
          event_sink: { report: async () => {} },
          message_files: {} as ConversationMessageFiles,
        })
        .start(request, { vendor_session_cursor: null });
    await expect(run(other, start)).rejects.toThrow('unavailable');
    await expect(run(local, { ...start, model: decoy })).rejects.toThrow('unavailable');
    await expect(
      run(local, {
        ...start,
        role_materials: { role_text: '', identity_environment_variables: [['PATH', folder]] },
      }),
    ).rejects.toThrow('environment override');
    expect(launch).not.toHaveBeenCalled();
    await expect(run(local, start)).rejects.toThrow('captured');
    expect(launch.mock.calls[0]![0].argv).toEqual([process.execPath, ...config.args]);
  } finally {
    launch.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
});
