import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { turn_scoped_selection_transition } from '../core/selection.ts';

export const muse_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('muse_code'),
  client: {
    label: 'Muse Code',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#3267db',
  },
  manifest: {
    executable: { name: 'muse', override_environment_name: 'PLAN_MUSE_EXECUTABLE' },
    // Muse resolves its own directory below the XDG configuration root.
    home: {
      environment_name: 'PLAN_MUSE_CONFIG_ROOT',
      default_path: '~/.config',
      isolated_directory_name: 'muse',
      skills_directory: 'muse/skills',
    },
    launcher_environment_names: ['PLAN_MUSE_EXECUTABLE', 'MUSE_AUTH_PATH'],
    reserved_environment_prefixes: ['MUSE_'],
    status_recipe: {
      executable_name: 'muse',
      missing_binary_diagnosis:
        'Install Muse Code and put `muse` on PATH or set PLAN_MUSE_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'muse login',
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Muse Code on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    sessions: { supportsModelSwitchInSession: true, requiresVerifiedResume: true },
    turns: {
      supportsActiveSteering: false,
      requiresCancellationResult: true,
      wakesOnBackgroundCompletion: false,
    },
  },
  config: NO_DRIVER_CONFIG,
  models: { variant: (id) => id, version: () => [] },
  plan_selection_transition: turn_scoped_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
