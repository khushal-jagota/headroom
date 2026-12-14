import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const fx_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('fx'),
  client: {
    label: 'fx',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#356bc4',
  },
  manifest: {
    executable: { name: 'fx', override_environment_name: 'PLAN_FX_EXECUTABLE' },
    home: {
      environment_name: 'FX_HOME',
      default_path: '~/.fx',
      isolated_directory_name: 'fx',
    },
    launcher_environment_names: ['PLAN_FX_EXECUTABLE'],
    reserved_environment_prefixes: ['FX_'],
    status_recipe: {
      executable_name: 'fx',
      missing_binary_diagnosis:
        'Install the fx.sh coding agent and put `fx` on PATH or set PLAN_FX_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'fx login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update fx on the machine that runs it.',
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
