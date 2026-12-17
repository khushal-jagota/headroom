import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const grok_build_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('grok_build'),
  client: {
    label: 'Grok Build',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#a1a1aa',
  },
  manifest: {
    executable: { name: 'grok', override_environment_name: 'PLAN_GROK_EXECUTABLE' },
    home: {
      environment_name: 'GROK_HOME',
      default_path: '~/.grok',
      isolated_directory_name: 'grok',
    },
    launcher_environment_names: ['PLAN_GROK_EXECUTABLE'],
    reserved_environment_prefixes: ['GROK_'],
    cli_floor: {
      minimum_version: '2.0.0',
      feature: 'the unified CLI (grok --version must show [unified])',
      version_pattern: /^grok (\d+\.\d+\.\d+) .*\[unified\]$/,
    },
    status_recipe: {
      executable_name: 'grok',
      missing_binary_diagnosis:
        'Install the unified Grok Build CLI and put `grok` on PATH or set PLAN_GROK_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'grok login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Grok Build on the machine that runs it.',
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
