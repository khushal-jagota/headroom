/* The seams: the dark ground of the Stage, seen in the gaps between the sidebar's cards and round
 * the page. Their colour is the project of the thing you are looking at (DESIGN.md, "Character in
 * the frame"):
 *   - a Manager's page and a Ticket take their project's colour (a Ticket's project is its
 *     Manager's); a Ticket with no project, which only the Chief can have, takes the Chief's yellow;
 *   - the Chief of Staff is All projects, its yellow;
 *   - Review's base page keeps its blue, and each Review card takes its project's colour;
 *   - every other page leaves the ground as it is.
 * A move crossfades from one colour to the next. Only Review pulses: a card that lands after another
 * card pulses in its own colour. The colours, strengths and timings are tokens in assets/tokens.css.
 * StageSeams.svelte draws them. */

/** The number of project colours (--seam-project-1 to --seam-project-7 in tokens.css). */
export const SEAM_PROJECT_COLOURS = 7;

export const SEAM_CHIEF = "var(--seam-chief)";
export const SEAM_REVIEW = "var(--seam-review)";

export type SeamProject = { id: string; created_at: number };

/** A project's seam colour: the next colour in the order projects were made (ties by id), so a
 *  new project never moves another's. Past the seventh project the list starts again. Null when
 *  the project is not known yet. */
export function projectSeamColour(projectId: string | null | undefined, projects: readonly SeamProject[] | undefined): string | null {
  if (!projectId || !projects) return null;
  const ordered = [...projects].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const at = ordered.findIndex((project) => project.id === projectId);
  return at < 0 ? null : `var(--seam-project-${(at % SEAM_PROJECT_COLOURS) + 1})`;
}

/** The seam colour of a thing in a project: its project's colour, or the Chief's yellow (All
 *  projects) when it has none. Null while its project's colour is not known. */
export function seamColourOf(projectId: string | null, projects: readonly SeamProject[] | undefined): string | null {
  return projectId === null ? SEAM_CHIEF : projectSeamColour(projectId, projects);
}

/** Review pulses only when a card lands after another card, after Approve or Skip for example.
 *  Each argument is the card on screen (its key), or null for Review's base page or for no page
 *  yet: the first card after the base page, or one reached from another page, crossfades only. */
export function reviewCardPulses(previousCard: string | null, card: string | null): boolean {
  return previousCard !== null && card !== null && card !== previousCard;
}

export type PulseTiming = { in: number; hold: number; out: number; total: number };

function milliseconds(value: string): number {
  const number = parseFloat(value);
  if (!Number.isFinite(number)) return 0;
  return value.trim().endsWith("ms") ? number : number * 1000;
}

/** A duration token in milliseconds. */
export function tokenMilliseconds(name: string, element: Element = document.documentElement): number {
  return milliseconds(getComputedStyle(element).getPropertyValue(name));
}

/** The one pulse, read from the tokens (--pulse-in, --pulse-hold, --pulse-out). */
export function pulseTiming(element: Element = document.documentElement): PulseTiming {
  const timing = {
    in: tokenMilliseconds("--pulse-in", element),
    hold: tokenMilliseconds("--pulse-hold", element),
    out: tokenMilliseconds("--pulse-out", element),
  };
  return { ...timing, total: timing.in + timing.hold + timing.out };
}

/** The one pulse's opacity keyframes: up to its peak over its in, held, then down over its out. */
export function pulseKeyframes(timing: PulseTiming, peak: number): Keyframe[] {
  return [
    { opacity: 0, easing: "ease-out" },
    { opacity: peak, offset: timing.in / timing.total, easing: "linear" },
    { opacity: peak, offset: (timing.in + timing.hold) / timing.total, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
    { opacity: 0 },
  ];
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Review's final page in the seams: not shown, shown with nothing new (--seam-final-idle), or
 *  shown with new cards waiting (--seam-final-new). Skipped cards are not new. */
export type FinalSeams = null | "quiet" | "new";

/** What Review asks of the seams: the colour of the card on screen, a pulse as a card lands after
 *  another, and blue on its final page. The Stage's StageSeams registers itself as the one
 *  receiver; with no Stage (a phone), the calls do nothing. */
export type SeamMoments = {
  /** The card's colour stands in for the place's while it shows; null gives the place's back. */
  card(colour: string | null): void;
  pulse(colour: string, delayMs: number): void;
  finalPage(state: FinalSeams, animate: boolean): void;
};

let receiver: SeamMoments | null = null;
// Review's card colour and final page, kept here so a Stage that arrives later still draws them.
let cardColourState: string | null = null;
let finalPageState: FinalSeams = null;

export function receiveSeamMoments(moments: SeamMoments): () => void {
  receiver = moments;
  if (cardColourState) moments.card(cardColourState);
  if (finalPageState) moments.finalPage(finalPageState, false);
  return () => { if (receiver === moments) receiver = null; };
}

export const seamMoments: SeamMoments = {
  card: (colour) => {
    if (colour === cardColourState) return;
    cardColourState = colour;
    receiver?.card(colour);
  },
  pulse: (colour, delayMs) => receiver?.pulse(colour, delayMs),
  finalPage: (state, animate) => {
    if (state === finalPageState) return;
    finalPageState = state;
    receiver?.finalPage(state, animate);
  },
};
