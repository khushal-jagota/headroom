/* The Stage's tunable numbers that the scripts use. Lengths that CSS can hold are tokens in
 * assets/tokens.css (--stage-card-height and its neighbours). */

/** A top line's place shortens, with an ellipsis, down to this width before any action folds. */
export const TOP_LINE_PLACE_MIN_WIDTH_PX = 140;

/** The gap between a top line's place and its actions (12px, the line's flex gap). */
export const TOP_LINE_GAP_PX = 12;

/** The page's name joins the place once its large title has passed this far under the line. */
export const TOP_LINE_NAME_CLEARANCE_PX = 18;

/** The pause before a control with a key names itself and its key, as macOS shows a button's name. */
export const TOOLTIP_DELAY_MS = 600;
