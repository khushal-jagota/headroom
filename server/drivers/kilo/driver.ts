import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const kilo_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('kilo'),
  client: {
    label: 'Kilo Code',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#e6c430',
  },
  manifest: {
    executable: { name: 'kilo', override_environment_name: 'PLAN_KILO_EXECUTABLE' },
    home: {
      environment_name: 'KILO_CONFIG_DIR',
      default_path: '~/.config/kilo',
      isolated_directory_name: 'kilo',
    },
    launcher_environment_names: ['PLAN_KILO_EXECUTABLE', 'KILO_CONFIG'],
    reserved_environment_prefixes: ['KILO_'],
    status_recipe: {
      executable_name: 'kilo',
      missing_binary_diagnosis: 'Install Kilo Code and put `kilo` on PATH.',
      identity_arguments: null,
      login_command: 'kilo auth login',
      registry_package_name: '@kilocode/cli',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Kilo Code on the machine that runs it.',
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
