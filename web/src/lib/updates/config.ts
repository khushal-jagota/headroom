/** Recovery cadence also drives the truthful local connection deadline. */
export const UPDATE_RECOVERY_POLL_MS = 3_000;
/** A fresh unchanged status can clear an unconfirmed press after this grace period. */
export const UPDATE_STARTING_LIMIT_MS = 15_000;
/** A committed update is announced briefly in the sidebar. */
export const UPDATE_CONFIRMATION_MS = 8_000;
/** One probe of the server while the connection recovers gives up after this long. */
export const CONNECTION_PROBE_TIMEOUT_MS = 5_000;
/** The take-over holds Updated this long before it hands back to the page. */
export const UPDATE_DONE_HOLD_MS = 1_900;
