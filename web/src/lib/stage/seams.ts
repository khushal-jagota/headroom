/* The seams: the dark ground of the Stage, seen in the gaps between the sidebar's cards and round
 * the page. Their colour is the project of the thing you are looking at (DESIGN.md, "Character in
 * the frame"), at its deep step (DESIGN.md, "Colour steps"):
 *   - a Manager's page and a Ticket take their project's colour (a Ticket's project is its
 *     Manager's); a Ticket with no project, which only the Chief can have, takes the Chief's gold.
 *     The server numbers each project's colour (server/projects), so the gutters, sidebar marks
 *     and charts all paint the same one;
 *   - the Chief of Staff is All projects, its gold;
 *   - Review's base page keeps its blue, each Review card takes its project's colour, and the final
 *     page holds Review's blue at its lit step while new cards wait;
 *   - every other page leaves the ground as it is.
 * One owner moves them: StageSeams.svelte. Callers give intents only, never a timing or a flag:
 * the place's colour (BoardRoute), and what Review shows (reviewSeams.show). The rule: every change
 * of colour or step crossfades over --seam-crossfade, and a Review card that lands after another
 * card also pulses in its colour. The first paint, and reduced motion, show at once. seamTarget and
 * reviewCardLanded below are that owner's decision. The colours and timings are tokens in
 * assets/tokens.css. */

/** A colour's steps, darkest first (DESIGN.md, "Colour steps"). Each is a token: --<colour>-<step>. */
export type ColourStep = "deep" | "rest" | "lit" | "fill" | "light";

/** A colour is named by the start of its step tokens in assets/tokens.css. A colour belongs to
 *  no one kind of thing: the Chief takes gold, Review steel, and each project a numbered colour. */
export const CHIEF_COLOUR = "colour-gold";
export const REVIEW_COLOUR = "colour-steel";
export const GREY_COLOUR = "colour-grey";

/** One step of a colour, as CSS. */
export function colourStep(colour: string, step: ColourStep): string {
  return `var(--${colour}-${step})`;
}

/** The step Review's pulse rises to as a card lands, from the card's deep step and back. */
export const SEAM_PULSE_STEP: ColourStep = "rest";

export type SeamProject = { id: string; colour: number };

/** A project's colour: the number the server gives each project (server/projects). Null when the
 *  project is not known yet. */
export function projectSeamColour(projectId: string | null | undefined, projects: readonly SeamProject[] | undefined): string | null {
  const project = projectId ? projects?.find((item) => item.id === projectId) : undefined;
  return project ? numberedColour(project.colour) : null;
}

/** A numbered colour, as the server numbers them (server/projects). */
export function numberedColour(colour: number): string {
  return `colour-${colour}`;
}

/** The seam colour of a thing in a project: its project's colour, or the Chief's gold (All
 *  projects) when it has none. Null while its project's colour is not known. */
export function seamColourOf(projectId: string | null, projects: readonly SeamProject[] | undefined): string | null {
  return projectId === null ? CHIEF_COLOUR : projectSeamColour(projectId, projects);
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

/** The one pulse's opacity keyframes: up to full over its in, held, then down over its out. */
export function pulseKeyframes(timing: PulseTiming): Keyframe[] {
  const peak = 1;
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

/** What Review shows, its one intent to the seams: a card (its key, and its colour, null while
 *  the colour is not known), its final page with new cards waiting or with nothing new (skipped
 *  cards are not new), or nothing when Review is not on screen. */
export type ReviewSeamView =
  | { card: string; colour: string | null }
  | { final: "new" | "quiet" }
  | null;

/** What the seams settle on: one step of a colour. A null colour is the ground as it is. */
export type SeamTarget = { colour: string | null; step: ColourStep };

/** The seams' colour and step for a place and what Review shows: Review's view stands in for the
 *  place while there is one. Null keeps the colour on screen: a card whose colour is not known
 *  yet. */
export function seamTarget(place: string | null, review: ReviewSeamView): SeamTarget | null {
  if (!review) return { colour: place, step: "deep" };
  if ("final" in review) return { colour: REVIEW_COLOUR, step: review.final === "new" ? "lit" : "deep" };
  return review.colour ? { colour: review.colour, step: "deep" } : null;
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
