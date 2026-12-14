import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const opencode_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('opencode'),
  client: {
    label: 'OpenCode',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#78716c',
  },
  manifest: {
    executable: { name: 'opencode', override_environment_name: 'PLAN_OPENCODE_EXECUTABLE' },
    home: {
      environment_name: 'OPENCODE_CONFIG_DIR',
      default_path: '~/.config/opencode',
      isolated_directory_name: 'opencode',
    },
    launcher_environment_names: ['PLAN_OPENCODE_EXECUTABLE', 'OPENCODE_CONFIG'],
    reserved_environment_prefixes: ['OPENCODE_'],
    status_recipe: {
      executable_name: 'opencode',
      missing_binary_diagnosis: 'Install OpenCode and put `opencode` on PATH.',
      identity_arguments: null,
      login_command: 'opencode auth login',
      registry_package_name: 'opencode-ai',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update OpenCode on the machine that runs it.',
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
