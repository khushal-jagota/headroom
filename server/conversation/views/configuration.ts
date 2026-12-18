/** Initial selected-view bounds. Measure before changing these limits. */
export const HISTORY_PAGE_ITEMS = 100;
export const HISTORY_PAGE_BODY_BYTES = 128 * 1024;
export const BODY_CHUNK_BYTES = 64 * 1024;
export const SUBSCRIBER_CHANGE_LIMIT = 128;
export const SUBSCRIBER_BYTE_LIMIT = 512 * 1024;
export const TOOL_DETAIL_CHARACTERS = 1024;
export const SENT_BEFORE_ROW_LIMIT_MILLISECONDS = 300000;
export const SENT_AFTER_ROW_LIMIT_MILLISECONDS = 2000;
export const REST_EXCERPT_CHARACTERS = 120;
export const OWNER_MESSAGE_PREVIEW_CHARACTERS = 720;
export const STATUS_INLINE_BODY_BYTES = 4096;
// Fetch several complete turns per timeline seek. Single-row and status reads start with one.
export const TIMELINE_TURN_BATCH = 34;
