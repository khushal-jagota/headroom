/** Every place outside a driver's own package that names it, and the stage that removes it. */
import type { DriverImportAllowance, DriverNameAllowance } from './check_driver_names.ts';

export const DRIVER_NAME_ALLOWANCES: readonly DriverNameAllowance[] = [
  {
    path: 'server/drivers/oh_my_pi/runtime.ts',
    driver_kind: 'pi_coding_agent',
    reason:
      'Oh My Pi also reads PI_CODING_AGENT_DIR. Its child receives its own home in that variable.',
    until: 'Permanent',
  },
  {
    path: 'web/src/lib/usage/usageProviders.ts',
    driver_kind: 'grok_build',
    reason:
      'Historical grok usage keeps its label even without a Grok Build driver in the registry.',
    until: 'Permanent',
  },
  {
    path: 'server/environments/registry/store.ts',
    driver_kind: 'hermes_agent',
    reason:
      'The retired hermes_home field identifies obsolete environment manifests that require fresh preparation.',
    until: 'Permanent',
  },
  {
    path: 'server/tools/smoke/codex_peer.ts',
    driver_kind: 'codex',
    reason: 'The smoke drives a scripted Codex app-server peer.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/antigravity/runtime/allowance_usage.ts',
    driver_kind: 'claude',
    reason:
      "Google's Antigravity quota has a 'Claude and GPT' model-family window. That is the model vendor's family name, not the claude driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/antigravity/runtime/transcript_parser.ts',
    driver_kind: 'claude',
    reason:
      'agy records the Claude models Google serves by name and numeric model id, and the parser maps them to pricing names. These are model names, not the claude driver.',
    until: 'Permanent',
  },
  {
    path: 'server/files/logic/paths.ts',
    driver_kind: 'claude',
    reason:
      "The Chief's home has a .claude folder that the file route must never serve. It is a folder name on disk, not driver behavior.",
    until: 'Permanent',
  },
];
export const DRIVER_IMPORT_ALLOWANCES: readonly DriverImportAllowance[] = [];
