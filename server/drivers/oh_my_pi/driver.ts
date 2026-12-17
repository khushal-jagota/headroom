import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const oh_my_pi_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('oh_my_pi'),
  client: {
    label: 'Oh My Pi',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#0d8278',
  },
  manifest: {
    executable: { name: 'omp', override_environment_name: 'PLAN_OMP_EXECUTABLE' },
    home: {
      environment_name: 'PLAN_OMP_HOME',
      default_path: '~/.omp/agent',
      isolated_directory_name: 'omp',
    },
    launcher_environment_names: ['PLAN_OMP_EXECUTABLE'],
    reserved_environment_prefixes: ['OMP_'],
    status_recipe: {
      executable_name: 'omp',
      missing_binary_diagnosis:
        'Install Oh My Pi and put `omp` on PATH or set PLAN_OMP_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Oh My Pi on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: { ...ACP_CHILD_CAPABILITIES.sessions, requiresVerifiedResume: true },
  },
  config: NO_DRIVER_CONFIG,
  models: { variant: (id) => id, version: () => [] },
  plan_selection_transition: acp_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
