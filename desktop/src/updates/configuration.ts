export const DESKTOP_UPDATE_HOST = 'update';
export const DESKTOP_UPDATE_URL = `panels://${DESKTOP_UPDATE_HOST}/`;
/** Give the bundled page time to paint without letting a broken renderer block recovery. */
export const UPDATE_PAGE_READY_MS = 2_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const NO_WINDOW_DELAY_MS = 10 * 60 * 1000;
/** While the server needs a newer app, check again and repeat a dismissed dialog after this interval. */
export const BLOCKED_RETRY_MS = 10 * 60 * 1000;
/** A waiting Mac candidate is refreshed sooner than the idle feed. */
export const WAITING_CHECK_INTERVAL_MS = 10 * 60 * 1000;
export const RUN_POLL_MS = 2_000;
// Bound lost replies and machine waits that have no server deadline.
export const UPDATE_WAIT_MS = 5 * 60 * 1000;
// A press can outlive a lost reply, but never authorizes an indefinite install.
export const CONFIRMATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
