import { tick } from "svelte";
import { isMoving, move } from "./engine";

/** A row that opens into a card: the fold below it grows to its content and closes to nothing,
 *  on the move spring. Pressed again halfway, it turns around from where it is.
 *
 *  A fold the reader opened follows its content until it closes. Rows that arrive after it
 *  opened, such as a list that loads behind its placeholder, grow it from where it is, at the
 *  speed it has, so it never stops at the placeholder's height and then jumps. A change of width
 *  only re-wraps the content, so a fold at rest follows that at once. A fold that was open when
 *  the page came does not watch: it keeps still while the page loads. */
export function fold(node: HTMLElement, options: { open: boolean; onclosed?: () => void }) {
  let open = options.open;
  let onclosed = options.onclosed;
  const inner = () => node.firstElementChild as HTMLElement | null;
  const measure = () => {
    const box = inner();
    return { width: box?.offsetWidth ?? 0, height: box?.scrollHeight ?? 0 };
  };
  let seen = { width: 0, height: 0 };
  if (!open) move(node, { height: 0, opacity: 0 }, "move", { from: { height: 0, opacity: 0 }, hold: true });

  let sizes: ResizeObserver | null = null;
  function watch(): void {
    const box = inner();
    if (sizes || !box || typeof ResizeObserver === "undefined") return;
    sizes = new ResizeObserver(() => {
      const now = measure();
      const before = seen;
      seen = now;
      if (!open || now.height === before.height) return;
      if (!isMoving(node) && now.width !== before.width) return;
      move(node, { height: now.height }, "move", isMoving(node) ? {} : { from: { height: before.height } });
    });
    sizes.observe(box);
  }
  function unwatch(): void {
    sizes?.disconnect();
    sizes = null;
  }

  return {
    async update(next: { open: boolean; onclosed?: () => void }) {
      onclosed = next.onclosed;
      if (next.open === open) return;
      open = next.open;
      if (open) {
        await tick();
        if (!open) return;
        seen = measure();
        watch();
        move(node, { height: seen.height, opacity: 1 }, "move");
      } else {
        unwatch();
        void move(node, { height: 0, opacity: 0 }, "move", { hold: true }).finished.then(() => { if (!open) onclosed?.(); });
      }
    },
    destroy() {
      unwatch();
    },
  };
}
