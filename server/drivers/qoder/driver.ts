import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const qoder_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('qoder'),
  client: {
    label: 'Qoder CLI',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#18a878',
  },
  manifest: {
    executable: { name: 'qoder', override_environment_name: 'PLAN_QODER_EXECUTABLE' },
    home: {
      environment_name: 'QODER_CONFIG_DIR',
      default_path: '~/.qoder',
      isolated_directory_name: 'qoder',
    },
    launcher_environment_names: ['PLAN_QODER_EXECUTABLE'],
    reserved_environment_prefixes: ['QODER_'],
    status_recipe: {
      executable_name: 'qoder',
      missing_binary_diagnosis: 'Install Qoder CLI and put `qoder` on PATH.',
      identity_arguments: null,
      login_command: 'qoder login',
      registry_package_name: '@qoder-ai/qodercli',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Qoder CLI on the machine that runs it.',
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
