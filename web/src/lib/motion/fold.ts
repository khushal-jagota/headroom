import { tick } from "svelte";
import { isMoving, move } from "./engine";

/** A row that opens into a card: the fold below it grows to its content and closes to nothing,
 *  on the move spring. Pressed again halfway, it turns around from where it is.
 *
 *  A fold the reader opened follows its content. Rows that arrive after it opened, such as a
 *  list that loads behind its placeholder, grow it from where it is, at the speed it has, so it
 *  never stops at the placeholder's height and then jumps. A fold that was open when the page
 *  came keeps still while the page loads, and a change of width only re-wraps the content: the
 *  fold follows both at once. */
export function fold(node: HTMLElement, options: { open: boolean; onclosed?: () => void }) {
  let open = options.open;
  let onclosed = options.onclosed;
  const inner = () => node.firstElementChild as HTMLElement | null;
  let seen = { width: 0, height: 0 };
  let opened = false;
  const measure = () => {
    const box = inner();
    return { width: box?.offsetWidth ?? 0, height: box?.scrollHeight ?? 0 };
  };
  if (!open) move(node, { height: 0, opacity: 0 }, "move", { from: { height: 0, opacity: 0 }, hold: true });
  else seen = measure();

  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    const now = measure();
    const before = seen;
    seen = now;
    if (!open || now.height === before.height) return;
    if (!isMoving(node) && (!opened || now.width !== before.width)) return;
    move(node, { height: now.height }, "move", isMoving(node) ? {} : { from: { height: before.height } });
  });
  const watch = () => { const box = inner(); if (box) sizes?.observe(box); };
  watch();

  return {
    async update(next: { open: boolean; onclosed?: () => void }) {
      onclosed = next.onclosed;
      if (next.open === open) return;
      open = next.open;
      if (open) {
        await tick();
        if (!open) return;
        opened = true;
        watch();
        seen = measure();
        move(node, { height: seen.height, opacity: 1 }, "move");
      } else {
        void move(node, { height: 0, opacity: 0 }, "move", { hold: true }).finished.then(() => { if (!open) onclosed?.(); });
      }
    },
    destroy() {
      sizes?.disconnect();
    },
  };
}
