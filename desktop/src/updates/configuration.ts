export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const NO_WINDOW_DELAY_MS = 10 * 60 * 1000;
/** While the server needs a newer app, check again and repeat a dismissed dialog after this interval. */
export const BLOCKED_RETRY_MS = 10 * 60 * 1000;
/** A waiting Mac candidate is refreshed sooner than the idle feed. */
export const WAITING_CHECK_INTERVAL_MS = 10 * 60 * 1000;
export const RUN_POLL_MS = 2_000;
// A lost install reply can leave us without the server's own deadline.
export const SERVER_REPLY_TIMEOUT_MS = 5 * 60 * 1000;
