/* The seams: the dark ground of the Stage, seen in the gaps between the sidebar's cards and round
 * the page. Their colour says where you are (DESIGN.md, "Character in the frame"):
 *   - a Manager's page takes its project's colour, and a Ticket its Manager's project (or its own,
 *     with no Manager). The server numbers each project's colour (server/projects), so the gutters,
 *     sidebar marks and charts all paint the same one;
 *   - the Chief of Staff keeps its own yellow, and Review is the needs-you accent;
 *   - every other page leaves the ground as it is.
 * A move crossfades from one colour to the next; only Review pulses. The colours, strengths and
 * timings are tokens in assets/tokens.css. StageSeams.svelte draws them. */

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

/** What Review asks of the seams: a pulse as each card lands, and blue on its final page.
 *  The Stage's StageSeams registers itself as the one receiver; with no Stage (a phone), the
 *  calls do nothing. */
export type SeamMoments = {
  pulse(colour: string, delayMs: number): void;
  finalPage(state: FinalSeams, animate: boolean): void;
};

let receiver: SeamMoments | null = null;
// The final page's state, kept here so a Stage that arrives later still draws it.
let finalPageState: FinalSeams = null;

export function receiveSeamMoments(moments: SeamMoments): () => void {
  receiver = moments;
  if (finalPageState) moments.finalPage(finalPageState, false);
  return () => { if (receiver === moments) receiver = null; };
}

export const seamMoments: SeamMoments = {
  pulse: (colour, delayMs) => receiver?.pulse(colour, delayMs),
  finalPage: (state, animate) => {
    if (state === finalPageState) return;
    finalPageState = state;
    receiver?.finalPage(state, animate);
  },
};
