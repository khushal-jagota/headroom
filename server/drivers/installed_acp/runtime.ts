import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { is_record } from '../../core/records.ts';
import { model } from '../../conversation/snapshot/catalogs/readers.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import type { ExecutorDriver } from '../core/executor.ts';

const config_path = '/etc/panels/installed-acp.json';

// A remote start can carry role identity, never process or interpreter settings.
const identity_names = new Set([
  'PLAN_ACTOR',
  'PLAN_CONVERSATION_ID',
  'PLAN_TICKET_ID',
  'PLAN_MANAGER_ID',
  'PLAN_LAUNCH_TOKEN',
  'PLAN_TICKET_WORKSPACE_MANAGED',
  'PLAN_TICKET_PROJECT_ID',
  'PLAN_TICKET_ARTIFACTS_DIR',
  'PLAN_EXECUTOR_ROOT',
  'PLAN_EXECUTOR_CHILD_ID',
  'PLAN_EXECUTOR_CAPABILITY',
  'PLAN_EXECUTOR_SOURCE_INCARNATION',
  'PLAN_WORKER_PROCESS_ROOT',
  'PLAN_NATIVE_SKILLS_DIR',
  'XCODE_XCCONFIG_FILE',
]);

// Only the executor reads this file. No start, project or environment value supplies its path.
export function machine_agent(machine_id: string): ExecutorDriver | null {
  try {
    for (const path of ['/etc/panels', config_path]) {
      const info = lstatSync(path);
      if (
        info.uid !== 0 ||
        (path === config_path ? !info.isFile() : !info.isDirectory()) ||
        (info.mode & 0o022) !== 0
      )
        throw new Error('Unsafe agent configuration');
    }
    return configured_agent(machine_id, JSON.parse(readFileSync(config_path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('Check the owner, permissions and contents of /etc/panels/installed-acp.json.');
    return null;
  }
}

export function configured_agent(machine_id: string, value: unknown): ExecutorDriver {
  if (!is_record(value)) throw new Error('Expected an installed agent configuration.');
  const { name, executable, args = [] } = value;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.includes('\0') ||
    !Array.isArray(args) ||
    !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))
  )
    throw new Error('Invalid installed agent configuration.');
  const argv = [executable, ...args];
  // The picker requires a model id. Bind the default to this machine even for identical names.
  const id = createHash('sha256')
    .update(JSON.stringify([machine_id, name]))
    .digest('hex');
  const available = () => {
    try {
      accessSync(executable, constants.X_OK);
      return statSync(executable).isFile();
    } catch {
      return false;
    }
  };
  const missing = name + ' is unavailable. Check the installed agent on this machine.';
  return {
    child_factory(host) {
      return create_acp_child_factory(
        {
          label: name,
          use_agent_defaults: true,
          launch(start) {
            if (start.model !== id || start.reasoning_effort !== null || !available())
              throw new Error(missing);
            if (
              start.role_materials?.identity_environment_variables.some(
                ([key]) => !identity_names.has(key),
              )
            )
              throw new Error('Unexpected environment override for the installed agent.');
            return {
              argv,
              inherited_environment: host.environment,
              environment_overrides: [['PLAN_SERVER_URL', host.panels_server_url]],
            };
          },
        },
        host,
      );
    },
    catalog() {
      return {
        status: {
          version_detects_upgrade: false,
          async probe() {
            const installed = available();
            return {
              installed,
              executable_path: null,
              version: null,
              identity: null,
              available_models: installed ? [model({ model_id: id, display_name: name })] : [],
              default_model_id: installed ? id : null,
              reasoning_effort_options: [],
              default_reasoning_effort: null,
              update_advisory: null,
              diagnoses: installed ? [] : [missing],
              models_complete: installed,
            };
          },
        },
      };
    },
  };
}
