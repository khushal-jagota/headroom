import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const letta_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('letta'),
  client: {
    label: 'Letta Code',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#d97745',
  },
  manifest: {
    executable: { name: 'letta', override_environment_name: 'PLAN_LETTA_EXECUTABLE' },
    home: {
      environment_name: 'LETTA_CONFIG_DIR',
      default_path: '~/.letta',
      isolated_directory_name: 'letta',
    },
    launcher_environment_names: ['PLAN_LETTA_EXECUTABLE', 'OLLAMA_BASE_URL'],
    reserved_environment_prefixes: ['LETTA_'],
    cli_floor: {
      minimum_version: '0.34.98',
      feature: 'Local headless sessions with identity before input',
      version_pattern: /^(\d+\.\d+\.\d+) \(Letta Code\)$/,
    },
    status_recipe: {
      executable_name: 'letta',
      missing_binary_diagnosis:
        'Install Letta Code and put `letta` on PATH or set PLAN_LETTA_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Letta Code on the machine that runs it.',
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
