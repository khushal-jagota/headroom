/* The seams: the dark ground of the Stage, seen in the gaps between the sidebar's cards and round
 * the page. Their colour is the project of the thing you are looking at (DESIGN.md, "Character in
 * the frame"):
 *   - a Manager's page and a Ticket take their project's colour (a Ticket's project is its
 *     Manager's); a Ticket with no project, which only the Chief can have, takes the Chief's yellow.
 *     The server numbers each project's colour (server/projects), so the gutters, sidebar marks
 *     and charts all paint the same one;
 *   - the Chief of Staff is All projects, its yellow;
 *   - Review's base page keeps its blue, each Review card takes its project's colour, and the final
 *     page holds a stronger blue;
 *   - every other page leaves the ground as it is.
 * One owner moves them: StageSeams.svelte. Callers give intents only, never a timing or a flag:
 * the place's colour (BoardRoute), and what Review shows (reviewSeams.show). The rule: every change
 * of colour or strength crossfades on the colour spring (lib/motion), and a Review card that lands after
 * another card also pulses in its colour. The first paint, and reduced motion, show at once.
 * seamTarget and reviewCardLanded below are that owner's decision. The colours, strengths and
 * timings are tokens in assets/tokens.css. */

export const SEAM_CHIEF = "var(--seam-chief)";
export const SEAM_REVIEW = "var(--seam-review)";

export type SeamProject = { id: string; colour: number };

/** A project's colour as a token: the number the server gives each project (server/projects).
 *  Null when the project is not known yet. */
export function projectSeamColour(projectId: string | null | undefined, projects: readonly SeamProject[] | undefined): string | null {
  const project = projectId ? projects?.find((item) => item.id === projectId) : undefined;
  return project ? projectColourToken(project.colour) : null;
}

/** The token for a project colour number. */
export function projectColourToken(colour: number): string {
  return `var(--seam-project-${colour})`;
}

/** The seam colour of a thing in a project: its project's colour, or the Chief's yellow (All
 *  projects) when it has none. Null while its project's colour is not known. */
export function seamColourOf(projectId: string | null, projects: readonly SeamProject[] | undefined): string | null {
  return projectId === null ? SEAM_CHIEF : projectSeamColour(projectId, projects);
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

/** How the one pulse goes: the curve of its out. The pulse is its own beat, not a move, so it
 *  keeps its own curve here rather than a spring. */
export const PULSE_OUT_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";

/** The one pulse's opacity keyframes: up to its peak over its in, held, then down over its out. */
export function pulseKeyframes(timing: PulseTiming, peak: number): Keyframe[] {
  return [
    { opacity: 0, easing: "ease-out" },
    { opacity: peak, offset: timing.in / timing.total, easing: "linear" },
    { opacity: peak, offset: (timing.in + timing.hold) / timing.total, easing: PULSE_OUT_EASING },
    { opacity: 0 },
  ];
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** What Review shows, its one intent to the seams: a card (its key, and its colour, null while
 *  the colour is not known), its final page with new cards waiting or with nothing new (skipped
 *  cards are not new), or nothing when Review is not on screen. */
export type ReviewSeamView =
  | { card: string; colour: string | null }
  | { final: "new" | "quiet" }
  | null;

/** What the seams settle on: a colour mixed into the ground by a mix token. A null colour is the
 *  ground as it is. */
export type SeamTarget = { colour: string | null; mix: string };

/** The seams' colour and strength for a place and what Review shows: Review's view stands in for
 *  the place while there is one. Null keeps the colour on screen: a card whose colour is not
 *  known yet. */
export function seamTarget(place: string | null, review: ReviewSeamView): SeamTarget | null {
  if (!review) return { colour: place, mix: "--seam-tint" };
  if ("final" in review) return { colour: SEAM_REVIEW, mix: review.final === "new" ? "--seam-final-new" : "--seam-final-idle" };
  return review.colour ? { colour: review.colour, mix: "--seam-tint" } : null;
}

/** The colour to pulse in when a Review card lands after another card, after Approve or Skip for
 *  example; null otherwise. The first card after the final page, one reached from another page,
 *  and a card whose colour is not known yet only crossfade. */
export function reviewCardLanded(previous: ReviewSeamView, next: ReviewSeamView): string | null {
  if (!previous || !next || !("card" in previous) || !("card" in next)) return null;
  return next.card !== previous.card ? next.colour : null;
}

function sameView(a: ReviewSeamView, b: ReviewSeamView): boolean {
  if (!a || !b) return a === b;
  if ("final" in a) return "final" in b && a.final === b.final;
  return "card" in b && a.card === b.card && a.colour === b.colour;
}

// What Review shows, kept here so a Stage that arrives later draws it. With no Stage (a phone),
// nothing reads it.
let reviewView: ReviewSeamView = null;
const listeners = new Set<(view: ReviewSeamView) => void>();

/** Review's intent to the seams. StageSeams reads it and decides everything else. */
export const reviewSeams = {
  show(view: ReviewSeamView): void {
    if (sameView(view, reviewView)) return;
    reviewView = view;
    for (const listener of listeners) listener(view);
  },
  current(): ReviewSeamView {
    return reviewView;
  },
  subscribe(listener: (view: ReviewSeamView) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
