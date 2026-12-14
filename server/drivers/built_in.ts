/** The one list of drivers this build carries. The only door into a driver package. */
import type { AnyAgentDriver } from './core/driver.ts';
import { default_instance_id_for_driver } from './core/identity.ts';
import { antigravity_driver } from './antigravity/driver.ts';
import { claude_driver } from './claude/driver.ts';
import { cline_driver } from './cline/driver.ts';
import { codex_driver } from './codex/driver.ts';
import { copilot_driver } from './copilot/driver.ts';
import { hermes_agent_driver } from './hermes_agent/driver.ts';
import { factory_droid_driver } from './factory_droid/driver.ts';
import { fx_driver } from './fx/driver.ts';
import { grok_build_driver } from './grok_build/driver.ts';
import { kilo_driver } from './kilo/driver.ts';
import { qoder_driver } from './qoder/driver.ts';
import { letta_driver } from './letta/driver.ts';
import { mastracode_driver } from './mastracode/driver.ts';
import { maki_driver } from './maki/driver.ts';
import { vibe_driver } from './vibe/driver.ts';
import { kimi_code_driver } from './kimi_code/driver.ts';
import { installed_acp_driver } from './installed_acp/driver.ts';
import { opencode_driver } from './opencode/driver.ts';
import { pi_driver } from './pi_coding_agent/driver.ts';
import { muse_driver } from './muse_code/driver.ts';
import { oh_my_pi_driver } from './oh_my_pi/driver.ts';

/** Card order and the order of the unknown-backend error detail. */
export const BUILT_IN_DRIVERS: readonly AnyAgentDriver[] = [
  codex_driver,
  claude_driver,
  antigravity_driver,
  opencode_driver,
  kilo_driver,
  qoder_driver,
  vibe_driver,
  hermes_agent_driver,
  grok_build_driver,
  copilot_driver,
  pi_driver,
  oh_my_pi_driver,
  muse_driver,
  fx_driver,
  kimi_code_driver,
  cline_driver,
  factory_droid_driver,
  letta_driver,
  mastracode_driver,
  maki_driver,
  installed_acp_driver,
];
/** The backend a conversation starts on when nothing chooses one. */
export const DEFAULT_BACKEND_INSTANCE_ID = default_instance_id_for_driver(codex_driver.driver_kind);
/** The default backend, with a model and effort it can run. */
export const DEFAULT_LAUNCH = {
  employee_backend: DEFAULT_BACKEND_INSTANCE_ID,
  employee_launch_model: 'gpt-6.1-sol',
  employee_launch_reasoning_effort: 'medium',
} as const;
