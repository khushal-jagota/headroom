/** Things that arrive and leave: Svelte `in:` and `out:` transitions, and dialogs, on the springs.
 *  The caller says where the thing comes from or goes to; the engine says how. */
import type { TransitionConfig } from "svelte/transition";
import { isMoving, move, release, type MotionValues } from "./engine";
import type { SpringName } from "./springs";

/** Where a sheet or a menu waits while it is away: a little above, a little smaller, unseen. */
export const SHEET_AWAY: MotionValues = { opacity: 0, y: -6, scale: 0.985 };
/** Where a popover or a small card waits: a few pixels off, unseen. */
export const POP_AWAY: MotionValues = { opacity: 0, y: 4 };

function rest(away: MotionValues): MotionValues {
  const values: MotionValues = {};
  for (const key of Object.keys(away) as (keyof MotionValues)[]) values[key] = key === "x" || key === "y" ? 0 : 1;
  return values;
}

/** `in:arrive={{ from }}`: the node comes from `from` to where CSS puts it. */
export function arrive(node: Element, { from = POP_AWAY, spring = "move", delay = 0 }: { from?: MotionValues; spring?: SpringName; delay?: number } = {}): TransitionConfig {
  return { duration: move(node, rest(from), spring, { from: isMoving(node) ? undefined : from, delay }).duration };
}

/** `out:leave={{ to }}`: the node goes to `to`, from wherever it is, and stays there until Svelte
 *  removes it. */
export function leave(node: Element, { to = POP_AWAY, spring = "state" }: { to?: MotionValues; spring?: SpringName } = {}): TransitionConfig {
  return { duration: move(node, to, spring, { hold: true }).duration };
}

const closing = new WeakMap<HTMLDialogElement, number>();

/** Open a dialog (modal unless asked) and bring it and its backdrop in on the move spring. If it
 *  is still closing, it turns back from where it is. */
export function openDialog(dialog: HTMLDialogElement, { away = SHEET_AWAY, modal = true }: { away?: MotionValues; modal?: boolean } = {}): void {
  const turning = closing.has(dialog);
  closing.delete(dialog);
  if (!dialog.open) {
    if (modal) dialog.showModal();
    else dialog.show();
  }
  move(dialog, rest(away), "move", turning ? {} : { from: away });
  move(dialog, { opacity: 1 }, "move", turning ? { pseudoElement: "::backdrop" } : { pseudoElement: "::backdrop", from: { opacity: 0 } });
}

/** Take a dialog away on the move spring, then close it. Resolves true once it has closed, or
 *  false if it was opened again on the way. */
export function closeDialog(dialog: HTMLDialogElement, { away = SHEET_AWAY }: { away?: MotionValues } = {}): Promise<boolean> {
  if (!dialog.open) return Promise.resolve(true);
  const turn = (closing.get(dialog) ?? 0) + 1;
  closing.set(dialog, turn);
  move(dialog, { opacity: 0 }, "move", { pseudoElement: "::backdrop", hold: true });
  return move(dialog, away, "move", { hold: true }).finished.then(() => {
    if (closing.get(dialog) !== turn) return false;
    closing.delete(dialog);
    dialog.close();
    release(dialog);
    return true;
  });
}

/** Whether the dialog is on its way out. */
export function dialogClosing(dialog: HTMLDialogElement): boolean {
  return closing.has(dialog);
}
