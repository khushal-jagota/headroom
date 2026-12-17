import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensure_cli_compatible } from '../../conversation/backends/cli_compatibility.ts';
import {
  error_text,
  normalized_failure_summary,
} from '../../conversation/backends/failure_summary.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { MODEL_CATALOG_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { expand_path } from '../../environments/paths.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import type { DriverStatus } from '../core/status.ts';
import { pi_driver as driver } from './driver.ts';
import { PiChild, pi_environment } from './child.ts';
import { PiRpc, type PiModel } from './rpc.ts';

type Host = Omit<ExecutorDriverHost, 'home'>;
const key = (item: PiModel) => item.provider + '/' + item.id;

async function discover(
  host: Host,
  executable: string,
  signal: AbortSignal,
  stop: () => StopOptions | undefined,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-pi-'));
  let owned: OwnedProcess | undefined;
  try {
    const environment = pi_environment(host.environment, null);
    await ensure_cli_compatible(driver.driver_kind, executable, {
      children: host.one_shot_children,
      environment,
      working_directory: cwd,
      signal,
    });
    signal.throwIfAborted();
    owned = await spawn_owned_process(
      [
        executable,
        '--mode',
        'rpc',
        '--no-session',
        '--no-extensions',
        '--no-context-files',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '--no-mcp',
      ],
      {
        working_directory: cwd,
        environment,
        child_processes: host.child_processes,
        on_created: (child) => {
          owned = child;
        },
      },
    );
    const rpc = new PiRpc(
      owned,
      () => {},
      () => {},
    );
    const { models } = await rpc.request('get_available_models', {}, signal);
    if (!models.length)
      return answer({
        diagnoses: [
          'Pi offered no models. Run /login in Pi or configure a provider on this machine.',
        ],
      });
    const { model: selected } = await rpc.request('get_state', {}, signal);
    return answer({
      models: models.map((item) =>
        model({ model_id: key(item), display_name: item.name + ' (' + item.provider + ')' }),
      ),
      default_model_id:
        selected && models.some((item) => key(item) === key(selected)) ? key(selected) : null,
      complete: true,
    });
  } finally {
    try {
      await owned?.stop(stop());
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}

function catalog(host: Host | null, custody?: ExecutorCatalogCustody) {
  const closing = new AbortController();
  const reads = new Set<Promise<unknown>>();
  let stop: StopOptions | undefined;
  const status: DriverStatus = {
    version_detects_upgrade: true,
    probe: (context) =>
      probe_card(
        {
          ...driver,
          read_identity: null,
          async read_catalog({ executable_path }) {
            if (!host) return answer();
            const signals = [
              closing.signal,
              AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000),
            ];
            if (context.signal) signals.push(context.signal);
            const run = (cancel?: AbortSignal) =>
              discover(
                host,
                executable_path,
                AbortSignal.any(cancel ? [...signals, cancel] : signals),
                () => stop ?? custody?.stop_options(),
              );
            const read = custody ? custody.probe(run) : run();
            reads.add(read);
            try {
              return await read;
            } catch (error) {
              return answer({
                diagnoses: [
                  'Pi could not list models. ' + normalized_failure_summary(error_text(error)),
                ],
              });
            } finally {
              reads.delete(read);
            }
          },
        },
        context,
      ),
  };
  return {
    status,
    async shutdown(options?: StopOptions) {
      stop = options;
      closing.abort();
      await Promise.allSettled(reads);
    },
  };
}

function child_factory(host: Host, root?: string): BackendChildFactory {
  return (options) => new PiChild(host, options, root);
}

export const executor: ExecutorDriver = { child_factory, catalog };

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = catalog(host.test_mode || backend_io_is_test() ? null : local);
  return {
    instance_id: input.instance_id,
    driver_kind,
    capabilities,
    plan_selection_transition,
    supervises_local_launches: true,
    child_factory: child_factory(local, host.worker_process_root),
    status: models.status,
    dispose: models.shutdown,
  };
}
