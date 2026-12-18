import type { Options } from '@anthropic-ai/claude-agent-sdk';

/** Shared by full-access Workers, Managers, and Chief on new and resumed children. */
export const CLAUDE_PERMISSION_MODE: Options['permissionMode'] = 'bypassPermissions';

export const CLAUDE_SDK_MAX_BUFFER_SIZE = 4 * 1024 * 1024;
export const CLAUDE_STEER_ADMISSION_TIMEOUT_SECONDS = 5;
export const CLAUDE_PROCESSED_TOOL_USE_ID_LIMIT = 256;
// Per process and per collection. Live tasks are never evicted.
export const CLAUDE_BACKGROUND_HISTORY_LIMIT = 1024;
export const CLAUDE_STEER_SETTLEMENT_TIMEOUT_SECONDS = 15;
export const CLAUDE_CANCEL_QUEUED_TIMEOUT_SECONDS = 5;
export const CLAUDE_APPLY_REASONING_EFFORT_TIMEOUT_SECONDS = 5;
export const CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS = 5;
export const CLAUDE_PROCESS_CLOSE_TIMEOUT_SECONDS = 5;
export const STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS = 8192;
