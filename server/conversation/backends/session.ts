import type { BackendChild } from './contracts.ts';
import { SessionContinuityFailed } from './contracts.ts';
import { normalized_failure_summary } from './failure_summary.ts';

/** Drivers check saved state before launch, or inside start when the agent supplies evidence. */
export async function check_session_continuity(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (cause) {
    const reason = cause instanceof Error ? normalized_failure_summary(cause.message) : null;
    throw new SessionContinuityFailed(
      'Panels could not verify the original conversation. ' + (reason ?? 'No message was sent.'),
      { cause },
    );
  }
}

export async function start_session(
  child: BackendChild,
  start: Parameters<BackendChild['start']>[0],
  options: Parameters<BackendChild['start']>[1],
): Promise<void> {
  const cursor = options.vendor_session_cursor;
  if (cursor !== null && child.check_resume)
    await check_session_continuity(() => child.check_resume!(start, cursor));
  await child.start(start, options);
}
