import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const cline_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('cline'),
  client: {
    label: 'Cline',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#2863b8',
  },
  manifest: {
    executable: { name: 'cline', override_environment_name: 'PLAN_CLINE_EXECUTABLE' },
    home: {
      environment_name: 'CLINE_DIR',
      default_path: '~/.cline',
      isolated_directory_name: 'cline',
    },
    launcher_environment_names: ['PLAN_CLINE_EXECUTABLE'],
    reserved_environment_prefixes: ['CLINE_'],
    status_recipe: {
      executable_name: 'cline',
      missing_binary_diagnosis:
        'Install Cline and put `cline` on PATH or set PLAN_CLINE_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'cline auth',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Cline on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: { ...ACP_CHILD_CAPABILITIES.sessions, requiresVerifiedResume: true },
  },
  config: NO_DRIVER_CONFIG,
  models: { variant: (id) => id, version: () => [] },
  plan_selection_transition: ({ current, target }) =>
    current.model === target.model ? { type: 'apply_on_next_turn' } : { type: 'restart_session' },
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
