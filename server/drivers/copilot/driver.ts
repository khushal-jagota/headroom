import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const copilot_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('copilot'),
  client: {
    label: 'GitHub Copilot CLI',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#6741b8',
  },
  manifest: {
    executable: { name: 'copilot', override_environment_name: 'PLAN_COPILOT_EXECUTABLE' },
    home: {
      environment_name: 'COPILOT_HOME',
      default_path: '~/.copilot',
      isolated_directory_name: 'copilot',
    },
    launcher_environment_names: [
      'PLAN_COPILOT_EXECUTABLE',
      'COPILOT_OFFLINE',
      'COPILOT_PROVIDERS_CONFIG',
      'COPILOT_MODEL',
    ],
    reserved_environment_prefixes: ['COPILOT_'],
    status_recipe: {
      executable_name: 'copilot',
      missing_binary_diagnosis: 'Install GitHub Copilot CLI and put `copilot` on PATH.',
      identity_arguments: null,
      login_command: 'copilot login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update GitHub Copilot CLI on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: ACP_CHILD_CAPABILITIES,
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
