import { tick } from "svelte";
import { move } from "./engine";
import { springMotion } from "./mode";

/** A row that opens into a card: the fold below it grows to its content and closes to nothing,
 *  on the move spring. Pressed again halfway, it turns around from where it is. */
export function fold(node: HTMLElement, options: { open: boolean; onclosed?: () => void }) {
  if (!springMotion()) return {};
  let open = options.open;
  let onclosed = options.onclosed;
  node.dataset.springFold = "";
  if (!open) move(node, { height: 0, opacity: 0 }, "move", { from: { height: 0, opacity: 0 }, hold: true });
  return {
    async update(next: { open: boolean; onclosed?: () => void }) {
      onclosed = next.onclosed;
      if (next.open === open) return;
      open = next.open;
      if (open) {
        await tick();
        if (!open) return;
        const inner = node.firstElementChild as HTMLElement | null;
        move(node, { height: inner?.scrollHeight ?? 0, opacity: 1 }, "move");
      } else {
        void move(node, { height: 0, opacity: 0 }, "move", { hold: true }).finished.then(() => { if (!open) onclosed?.(); });
      }
    },
  };
}
