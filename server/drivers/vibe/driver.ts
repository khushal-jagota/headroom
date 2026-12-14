import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const vibe_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('vibe'),
  client: {
    label: 'Mistral Vibe',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#ef6415',
  },
  manifest: {
    executable: { name: 'vibe-acp', override_environment_name: 'PLAN_VIBE_EXECUTABLE' },
    home: {
      environment_name: 'VIBE_HOME',
      default_path: '~/.vibe',
      isolated_directory_name: 'vibe',
    },
    launcher_environment_names: ['PLAN_VIBE_EXECUTABLE'],
    reserved_environment_prefixes: ['VIBE_'],
    status_recipe: {
      executable_name: 'vibe-acp',
      missing_binary_diagnosis: 'Install Mistral Vibe and put `vibe-acp` on PATH.',
      identity_arguments: null,
      login_command: 'vibe --setup',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Mistral Vibe on the machine that runs it.',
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
