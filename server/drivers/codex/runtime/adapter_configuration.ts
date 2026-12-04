import type { ThreadStartParams } from './protocol.ts';

/** Shared permission policy for thread start/resume and every ordinary turn. */
export const CODEX_PERMISSION_DEFAULTS: Pick<
  ThreadStartParams,
  'approvalPolicy' | 'approvalsReviewer' | 'sandbox'
> = {
  approvalPolicy: 'never',
  approvalsReviewer: 'user',
  sandbox: 'danger-full-access',
};

/** Python adapter policy and the current Panels handshake identity. */
export const CLIENT_NAME = 'panels';
export const CLIENT_TITLE = 'Panels';
export const CLIENT_VERSION = '2.0.0';
export const INITIALIZE_CAPABILITIES = { experimentalApi: true } as const;
export const TOOL_CALL_DETAIL_MAXIMUM_CHARACTERS = 4096;
export const TOOL_CALL_TITLE_MAXIMUM_CHARACTERS = 200;
export const CANCEL_SETTLING_TIMEOUT_SECONDS = 15;
export const STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS = 8192;

export const ASK_WITHDRAWAL_TIMEOUT_SECONDS = 2;
