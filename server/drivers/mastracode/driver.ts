import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const mastracode_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('mastracode'),
  client: {
    label: 'MastraCode',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#258867',
  },
  manifest: {
    executable: { name: 'mastracode', override_environment_name: 'PLAN_MASTRACODE_EXECUTABLE' },
    home: {
      environment_name: 'MASTRA_APP_DATA_DIR',
      default_path: '~/.local/share/mastracode',
      isolated_directory_name: 'mastracode',
    },
    launcher_environment_names: ['PLAN_MASTRACODE_EXECUTABLE'],
    reserved_environment_prefixes: ['MASTRACODE_', 'MASTRA_'],
    cli_floor: {
      minimum_version: '0.52.1',
      feature: 'the MastraCode session and headless APIs',
      version_pattern: /^(\d+\.\d+\.\d+)$/,
    },
    status_recipe: {
      executable_name: 'mastracode',
      missing_binary_diagnosis:
        'Install MastraCode and put `mastracode` on PATH or set PLAN_MASTRACODE_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update MastraCode on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    sessions: {
      supportsModelSwitchInSession: false,
      requiresVerifiedResume: true,
      fixesDangerousModeAtStart: true,
    },
    turns: {
      supportsActiveSteering: false,
      requiresCancellationResult: true,
      wakesOnBackgroundCompletion: false,
    },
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
