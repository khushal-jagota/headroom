/** The real Codex catalog, saved login, sign-in and allowance usage, and their one shutdown. */
import type { Database } from '../../../core/database/contracts.ts';
import type { OwnedOneShotChildren, OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import type {
  CodexLoginRejectionMemory,
  CodexLoginStanding,
  CodexModelCatalogSource,
} from './contracts.ts';
import type { BackendUsageAdapter } from '../../../conversation/backend_usage/contracts.ts';
import type { DriverSignInController } from '../../core/sign_in.ts';
import { SignInUnavailable } from '../../core/sign_in.ts';
import { create_durable_codex_login_rejection } from './login_rejection.ts';
import {
  SubprocessBackendProbeEnvironment,
  backend_io_is_test,
} from '../../../conversation/snapshot/environment.ts';
import { CodexUsageAdapter } from './allowance_usage.ts';
import { CodexModelCatalogUnavailable } from './contracts.ts';
import { codex_manifest } from '../manifest.ts';
import { codex_home, read_stored_codex_login } from './login.ts';
import { CodexSignInService } from './login_session.ts';
import { probe_codex_model_catalog } from './model_catalog.ts';
import { read_codex_rate_limits } from './usage.ts';
import {
  ModelCatalogCleanupFailed,
  retry_model_catalog_cleanup,
} from '../../../conversation/backends/catalog_cleanup.ts';

export function read_codex_login_standing(
  rejection: CodexLoginRejectionMemory | null,
  home?: string,
): CodexLoginStanding {
  const stored = read_stored_codex_login(home);
  const generation = stored.generation;
  const rejected = rejection?.applies_to(generation) ?? false;
  return {
    stored,
    generation,
    rejected,
    everything_a_card_reads({ now }) {
      return [
        generation,
        rejected,
        stored.present,
        stored.readable,
        stored.access_token_has_expired({ now }),
      ];
    },
  };
}
export interface CodexProviderContext {
  environment?: Readonly<NodeJS.ProcessEnv>;
  database: Database;
  now(): Date;
  one_shot_children: OwnedOneShotChildren;
  child_processes: OwnedChildProcesses;
}
export interface CodexProviders {
  readonly catalog: CodexModelCatalogSource;
  readonly read_login_standing: () => CodexLoginStanding;
  readonly sign_in: DriverSignInController;
  readonly allowance_usage: BackendUsageAdapter;
  /** Stops reads, the sign-in and the own environment. May be called again. */
  dispose(): Promise<void>;
}
export function create_codex_providers(context: CodexProviderContext): CodexProviders {
  // The instance calls this only after its independent test-mode refusal.
  const environment = new SubprocessBackendProbeEnvironment(
    context.one_shot_children,
    context.environment,
  );
  const rejection = create_durable_codex_login_rejection(context.database, context.now);
  const probes = new Map<AbortController, Promise<unknown>>();
  const failed_cleanup = new Set<ModelCatalogCleanupFailed>();
  const cleanup_history = new Set<unknown>();
  let services: Promise<PromiseSettledResult<void>[]> | undefined;
  let closed = false;
  const home = codex_home(context.environment);
  const sign_in = new CodexSignInService({
    environment: context.environment,
    home,
    child_processes: context.child_processes,
    resolve_argv: async () => {
      if (backend_io_is_test())
        throw new SignInUnavailable('Production sign-in is unavailable in tests.');
      // The card's own executable rule.
      const executable = environment.executable_path(codex_manifest.executable.name);
      return executable === null ? null : [executable, 'app-server'];
    },
    remembered_login_rejection: rejection,
    read_login: (home) => {
      if (backend_io_is_test())
        throw new SignInUnavailable('Production sign-in is unavailable in tests.');
      return read_stored_codex_login(home);
    },
    now: context.now,
  });
  return {
    catalog: async (executable) => {
      if (closed) throw new CodexModelCatalogUnavailable('Codex model discovery is shut down.');
      if (backend_io_is_test())
        throw new CodexModelCatalogUnavailable(
          'Production catalog reads are unavailable in tests.',
        );
      const controller = new AbortController();
      const operation = probe_codex_model_catalog(executable, {
        environment: context.environment,
        signal: controller.signal,
        child_processes: context.child_processes,
      });
      probes.set(controller, operation);
      try {
        return await operation;
      } catch (error) {
        if (error instanceof ModelCatalogCleanupFailed) failed_cleanup.add(error);
        throw error;
      } finally {
        probes.delete(controller);
      }
    },
    read_login_standing() {
      if (backend_io_is_test()) throw new Error('Production login reads are unavailable in tests.');
      return read_codex_login_standing(rejection, home);
    },
    sign_in: {
      read: () => sign_in.read(),
      start: () => sign_in.start(),
      cancel: (session_id) => sign_in.cancel(session_id),
    },
    allowance_usage: new CodexUsageAdapter({
      executable_path: (name) => environment.executable_path(name),
      now: context.now,
      read_codex_rate_limits: async (executable, options) => {
        if (closed) throw new Error('Codex usage is shut down.');
        if (backend_io_is_test())
          throw new Error('Production usage reads are unavailable in tests.');
        const controller = new AbortController();
        const signal = options.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        const operation = read_codex_rate_limits(
          executable,
          { ...options, signal },
          { child_processes: context.child_processes, environment: context.environment },
        );
        probes.set(controller, operation);
        try {
          return await operation;
        } finally {
          probes.delete(controller);
        }
      },
    }),
    async dispose() {
      closed = true;
      const stopped = new CodexModelCatalogUnavailable('Codex providers stopped at shutdown.');
      for (const controller of probes.keys()) controller.abort(stopped);
      services ??= Promise.allSettled([
        Promise.resolve().then(() => sign_in.shutdown()),
        Promise.resolve().then(() => environment.shutdown()),
      ]);
      const probe_results = await Promise.allSettled([...probes.values()]);
      for (const result of probe_results)
        if (result.status === 'rejected' && result.reason instanceof ModelCatalogCleanupFailed)
          failed_cleanup.add(result.reason);
      // The shared one-shot barrier can need the failed client's close retry.
      await retry_model_catalog_cleanup(
        failed_cleanup,
        cleanup_history,
        services.then((results) => [
          ...results,
          ...probe_results.filter(
            (result) => result.status === 'rejected' && result.reason !== stopped,
          ),
        ]),
      );
    },
  };
}
