import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const maki_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('maki'),
  client: {
    label: 'Maki',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#14856b',
  },
  manifest: {
    executable: { name: 'maki', override_environment_name: 'PLAN_MAKI_EXECUTABLE' },
    home: {
      environment_name: 'PLAN_MAKI_CONFIG_ROOT',
      default_path: '~/.config',
      isolated_directory_name: 'maki',
      skills_directory: 'maki/skills',
    },
    launcher_environment_names: ['PLAN_MAKI_EXECUTABLE'],
    reserved_environment_prefixes: ['MAKI_'],
    status_recipe: {
      executable_name: 'maki',
      missing_binary_diagnosis: 'Install Maki and put `maki` on PATH.',
      identity_arguments: null,
      login_command: 'maki auth login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Maki on the machine that runs it.',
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
