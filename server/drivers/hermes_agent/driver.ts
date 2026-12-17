import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const hermes_agent_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('hermes_agent'),
  client: {
    label: 'Hermes Agent',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#aa6026',
  },
  manifest: {
    executable: { name: 'hermes', override_environment_name: 'PLAN_HERMES_EXECUTABLE' },
    home: {
      environment_name: 'HERMES_HOME',
      default_path: '~/.hermes',
      isolated_directory_name: 'hermes',
    },
    launcher_environment_names: ['PLAN_HERMES_EXECUTABLE'],
    reserved_environment_prefixes: ['HERMES_'],
    status_recipe: {
      executable_name: 'hermes',
      missing_binary_diagnosis: 'Install Hermes Agent and put `hermes` on PATH.',
      identity_arguments: null,
      login_command: 'hermes setup',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Hermes Agent on the machine that runs it.',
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
