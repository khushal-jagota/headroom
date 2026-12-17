import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const kimi_code_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('kimi_code'),
  client: {
    label: 'Kimi Code CLI',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#3979fb',
  },
  manifest: {
    executable: { name: 'kimi', override_environment_name: 'PLAN_KIMI_EXECUTABLE' },
    home: {
      environment_name: 'KIMI_CODE_HOME',
      default_path: '~/.kimi-code',
      isolated_directory_name: 'kimi-code',
    },
    launcher_environment_names: ['PLAN_KIMI_EXECUTABLE'],
    reserved_environment_prefixes: ['KIMI_'],
    cli_floor: {
      minimum_version: '2.9.0',
      feature:
        'ACP turn errors from Kimi Code CLI. Replace legacy Kimi CLI with @moonshot-ai/kimi-code',
      version_pattern: /^(\d+\.\d+\.\d+)$/,
    },
    status_recipe: {
      executable_name: 'kimi',
      missing_binary_diagnosis:
        'Install Kimi Code CLI 2.9.0 or later and put `kimi` on PATH or set PLAN_KIMI_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'kimi login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Kimi Code CLI on the machine that runs it.',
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
