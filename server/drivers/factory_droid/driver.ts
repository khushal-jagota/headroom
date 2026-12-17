import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const factory_droid_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('factory_droid'),
  client: {
    label: 'Factory Droid',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#ef732b',
  },
  manifest: {
    executable: { name: 'droid', override_environment_name: 'PLAN_DROID_EXECUTABLE' },
    home: {
      environment_name: 'FACTORY_HOME_OVERRIDE',
      default_path: '~',
      isolated_directory_name: 'droid',
      skills_directory: '.factory/skills',
    },
    launcher_environment_names: ['PLAN_DROID_EXECUTABLE'],
    reserved_environment_prefixes: ['DROID_', 'FACTORY_'],
    status_recipe: {
      executable_name: 'droid',
      missing_binary_diagnosis:
        'Install Factory Droid and put `droid` on PATH or set PLAN_DROID_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'droid',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Factory Droid on the machine that runs it.',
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
