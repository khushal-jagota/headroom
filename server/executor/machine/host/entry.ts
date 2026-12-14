/** Production bindings use the invocation's existing stores and process owners. */
import { MachineServerLink } from '../../../server_link/machine.ts';
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import { SHUTDOWN_GRACE_SECONDS, SHUTDOWN_HARD_SECONDS } from '../../../lifecycle/configuration.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import type { LoadedExecutorDriver } from '../adapters.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import { MACHINE_RUNTIME_UPDATE_EXIT_CODE } from '../configuration.ts';
import { MachineUpdateController, create_update_session } from '../updates/controller.ts';
import { failure_detail } from '../failure_detail.ts';
import { MachineHostService } from './service.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import type { UsageTranscriptSource } from '../../../conversation/usage/contracts.ts';
import { driver_transcript_sources } from '../../../conversation/usage/driverTranscriptSources.ts';
import { UsageService } from '../../../conversation/usage/UsageService.ts';
import type { MachineHostBindings, MachineHostOptions } from './contracts.ts';

export function production_bindings(
  configuration: MachineHostOptions,
  environment: Readonly<NodeJS.ProcessEnv>,
  drivers: readonly LoadedExecutorDriver[],
  replacing: () => void = () => {},
  transcript_sources: readonly UsageTranscriptSource[] = [],
): MachineHostBindings {
  return {
    adapters: (owners) =>
      create_machine_adapter_host({
        ...owners,
        drivers,
        get panels_server_url() {
          return new MachineServerLink(configuration.paths.root, configuration.panels_server_url)
            .current_url;
        },
        environment,
        executable_path: (name) => backend_executable_path(name, environment),
      }),
    catalog: (host, owners, on_failure, client) =>
      create_machine_catalog({
        host,
        ...owners,
        on_failure,
        resolve_backend_secret: (id) => client.backend_secret(id),
        recorded_usage: machine_recorded_usage(configuration, transcript_sources),
      }),
    updates: (context) =>
      new MachineUpdateController({
        paths: context.paths,
        runner: context.runner,
        presence: { identity: context.identity, leased: () => context.presence.leased() },
        outbox: context.outbox,
        files: context.update_files,
        authentication_headers: () => context.client.authentication_headers(),
        runtime: context.runtime,
        session_factory: () =>
          create_update_session(context.client.server_url, {
            ...configuration.http,
            server_link: context.client.server_link,
          }),
        request_exit: () => {
          replacing();
          context.request_exit(MACHINE_RUNTIME_UPDATE_EXIT_CODE);
        },
        on_failure: context.on_failure,
      }),
  };
}

/** This machine's own transcripts, scanned here. Its scan cache lives beside the machine's state. */
function machine_recorded_usage(
  configuration: MachineHostOptions,
  transcript_sources: readonly UsageTranscriptSource[],
): UsageService {
  const state_directory = join(configuration.paths.root, 'usage');
  mkdirSync(state_directory, { recursive: true });
  return new UsageService(
    state_directory,
    transcript_sources.flatMap(({ provider, source }) =>
      source.home_directories.map((dir) => ({
        provider,
        dir,
        kind: source.kind,
        parser_module: source.parser_module,
      })),
    ),
  );
}

export async function run_machine_service(
  configuration: MachineHostOptions,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<number> {
  let service: MachineHostService | undefined;
  let interrupted: number | undefined;
  const interrupt = (code: number) => {
    interrupted ??= code;
    service?.request_exit(code);
  };
  const sigint = () => interrupt(130),
    sigterm = () => interrupt(143);
  const options = () => ({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  // The fixed supervisor swaps runtimes only on the update exit code. Once the swap is
  // saved, failed or unfinished cleanup of this runtime cannot keep it. The next runtime
  // stops leftover Workers by their launchd job or cgroup.
  let forced: ReturnType<typeof setTimeout> | undefined;
  const replacing = () => {
    forced ??= setTimeout(
      () => process.exit(MACHINE_RUNTIME_UPDATE_EXIT_CODE),
      SHUTDOWN_HARD_SECONDS * 1000,
    );
  };
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  try {
    service = await MachineHostService.open(
      configuration,
      production_bindings(
        configuration,
        environment,
        await load_executor_drivers(BUILT_IN_DRIVERS, configuration.executor_id),
        replacing,
        await driver_transcript_sources(BUILT_IN_DRIVERS, environment),
      ),
      options(),
    );
    if (interrupted !== undefined) {
      service.request_exit(interrupted);
      await service.settled();
      return interrupted;
    }
    return await service.run();
  } catch (error) {
    if (forced === undefined) throw error;
    console.error('Executor cleanup failed before its replacement:', failure_detail(error));
    return MACHINE_RUNTIME_UPDATE_EXIT_CODE;
  } finally {
    try {
      if (service) {
        try {
          await service.stop(options());
        } finally {
          await service.settled();
        }
      }
    } catch (error) {
      if (forced === undefined) throw error;
    } finally {
      // A handle that outlives this return still cannot hold the exit.
      forced?.unref();
      process.removeListener('SIGINT', sigint);
      process.removeListener('SIGTERM', sigterm);
    }
  }
}
