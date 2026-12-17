import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import {
  BackendSpawnFailed,
  type BackendChildFactory,
} from '../../conversation/backends/contracts.ts';
import { is_record } from '../../core/records.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { StatusProbeContext } from '../core/status.ts';
import { cline_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.CLINE_DIR ? [['CLINE_DIR', env.CLINE_DIR]] : [];
}

const sign_in_help = 'Run `cline auth` on this machine with Cline, Cline Pass or ChatGPT.';

function sign_in_error(error: unknown) {
  return error instanceof RequestError &&
    error.code === -32000 &&
    error.message.startsWith('Authentication required: Call authenticate')
    ? sign_in_help
    : null;
}

const catalog: AcpCatalog = {
  driver: cline_driver,
  launch_args: ['--acp'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Cline offered no models. Check the provider in `cline auth`.'],
      });
    const entries = option.options.flatMap((o) => ('value' in o ? [o] : o.options));
    return answer({
      models: entries.map(({ value, name }) => model({ model_id: value, display_name: name })),
      default_model_id: option.currentValue,
      complete: true,
    });
  },
};

// Cline opens the provider during session/load. A later model change can update
// the ACP reply while the next provider request still uses the default model.
function child_factory(host: Omit<ExecutorDriverHost, 'home'>, root?: string): BackendChildFactory {
  return (options) => {
    const selected = options.resolved_start.model;
    return create_acp_child_factory(
      {
        label: cline_driver.client.label,
        requires_sign_in: sign_in_error,
        session_models(response) {
          const models = is_record(response) && response.models;
          if (!is_record(models) || models.currentModelId !== selected)
            throw new BackendSpawnFailed(
              `Cline could not select ${selected}. Refresh Backends and choose an available model.`,
            );
          return { current: selected, ids: [selected] };
        },
        launch() {
          const overrides = configuration(host.environment);
          overrides.push(['CLINE_MODEL', selected], ['PLAN_SERVER_URL', host.panels_server_url]);
          if (root) overrides.push(worker_process_root_environment(root));
          return {
            argv: acp_command(catalog, host.executable),
            environment_overrides: overrides,
            inherited_environment: host.environment,
          };
        },
      },
      host,
    )(options);
  };
}

function cline_catalog(
  host: Pick<ExecutorDriverHost, 'environment' | 'child_processes'> | null,
  custody?: ExecutorCatalogCustody,
) {
  const { status, shutdown } = create_catalog(catalog, host, custody);
  return {
    shutdown,
    status: {
      ...status,
      async probe(context: StatusProbeContext) {
        const card = await status.probe(context);
        return card.identity?.status === 'unauthenticated'
          ? { ...card, diagnoses: [sign_in_help] }
          : card;
      },
    },
  };
}

export const executor: ExecutorDriver = {
  child_factory,
  catalog: cline_catalog,
};

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = cline_driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = cline_catalog(host.test_mode || backend_io_is_test() ? null : host);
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
