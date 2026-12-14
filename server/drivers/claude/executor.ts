import { ClaudeUsageAdapter } from './runtime/allowance_usage.ts';
/** Claude on an executor machine: its Agent SDK launch and its model list probe. */
import { conversation_settings } from '../core/environment.ts';
import { claude_manifest } from './manifest.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import { create_claude_backend_child_factory } from './runtime/adapter.ts';
import { ClaudeModelCatalogUnavailable } from './runtime/contracts.ts';
import {
  probe_claude_model_catalog,
  ClaudeModelCatalogUnavailable as NativeClaudeUnavailable,
} from './runtime/model_catalog.ts';
import {
  claude_auth_paths,
  create_claude_status,
  read_claude_auth_freshness,
} from './runtime/status.ts';
import { read_claude_usage } from './runtime/usage.ts';

export const claude_executor: ExecutorDriver = {
  child_factory(host) {
    return create_claude_backend_child_factory(
      {
        claude_executable: host.executable,
        environment_overrides: [
          ...conversation_settings(host.environment, claude_manifest),
          ['PLAN_SERVER_URL', host.panels_server_url],
        ],
      },
      {
        child_processes: host.child_processes,
        one_shot_children: host.one_shot_children,
        worker_supervision: host.worker_supervision,
      },
    );
  },
  catalog(host, custody) {
    const auth_paths = host.home === null ? null : claude_auth_paths(host.home, host.environment);
    return {
      allowance_usage: new ClaudeUsageAdapter({
        read_usage: (options) =>
          custody.probe((signal) =>
            read_claude_usage(host.executable, host.one_shot_children, {
              signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
              stop_options: () => custody.stop_options(),
              environment: host.environment,
            }),
          ),
        now: () => new Date(),
      }),
      status: create_claude_status({
        catalog: (executable) =>
          custody.probe(async (signal) => {
            try {
              return await probe_claude_model_catalog(executable, host.one_shot_children, {
                signal,
                stop_options: () => custody.stop_options(),
                environment: host.environment,
              });
            } catch (error) {
              if (error instanceof NativeClaudeUnavailable)
                throw new ClaudeModelCatalogUnavailable(error.message, { cause: error });
              throw error;
            }
          }),
        read_freshness: auth_paths === null ? null : () => read_claude_auth_freshness(auth_paths),
      }),
    };
  },
};
