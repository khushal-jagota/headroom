import { configuration, sign_in_error } from './configuration.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
import { opencode_driver } from './driver.ts';
import { create_catalog } from './catalog.ts';

function child_factory(
  host: Pick<
    ExecutorDriverHost,
    'executable' | 'panels_server_url' | 'environment' | 'child_processes' | 'worker_supervision'
  >,
  root?: string,
) {
  const overrides = configuration(host.environment);
  overrides.push(['PLAN_SERVER_URL', host.panels_server_url]);
  if (root) overrides.push(worker_process_root_environment(root));
  return create_acp_child_factory(
    {
      label: 'OpenCode',
      // This release runs the prompt service in the server created by the acp command.
      // See the source links in the shared ACP README. Other agents need their own proof.
      turn_ends_with_process: (agent) => agent.name === 'OpenCode' && agent.version === '1.19.6',
      launch: () => ({
        argv: [host.executable, 'acp'],
        environment_overrides: overrides,
        inherited_environment: host.environment,
      }),
      requires_sign_in: sign_in_error,
    },
    host,
  );
}

export const executor: ExecutorDriver = {
  child_factory,
  catalog: (host, custody) => create_catalog(host, custody),
};

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = opencode_driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const catalog = create_catalog(host.test_mode || backend_io_is_test() ? null : host);
  return {
    instance_id: input.instance_id,
    driver_kind,
    capabilities,
    plan_selection_transition,
    supervises_local_launches: true,
    child_factory: child_factory({ ...host, executable }, host.worker_process_root),
    status: catalog.status,
    dispose: catalog.shutdown,
  };
}
