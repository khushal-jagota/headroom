import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { turn_scoped_selection_transition } from '../core/selection.ts';

export const pi_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('pi_coding_agent'),
  client: {
    label: 'Pi',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#d97745',
  },
  manifest: {
    executable: { name: 'pi', override_environment_name: 'PLAN_PI_EXECUTABLE' },
    home: {
      environment_name: 'PI_CODING_AGENT_DIR',
      default_path: '~/.pi/agent',
      isolated_directory_name: 'pi',
    },
    launcher_environment_names: ['PLAN_PI_EXECUTABLE'],
    reserved_environment_prefixes: ['PI_'],
    cli_floor: {
      minimum_version: '1.1.0',
      feature: 'Pi RPC with cancellation status on agent_settled',
      version_pattern: /^(\d+\.\d+\.\d+)$/,
    },
    status_recipe: {
      executable_name: 'pi',
      missing_binary_diagnosis: 'Install Pi and put `pi` on PATH or set PLAN_PI_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: null,
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Pi on the machine that runs it.',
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
