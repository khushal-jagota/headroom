import { isMoving, move, release, type MotionValues } from "./motion/engine";

// Keep one live name, portrait and signal. A new choice retargets each spring in flight.
export function sidebarHeader(header: HTMLElement, { large, marked }: { large: boolean; marked: boolean }) {
  const name = header.querySelector<HTMLElement>(".item-name")!;
  const signal = header.querySelector<HTMLElement>(".signal")!;
  const goals = new Map<HTMLElement, MotionValues>();

  function place(node: HTMLElement, target: MotionValues, instant: boolean, frame = false) {
    const previous = goals.get(node);
    if (instant || !previous) release(node);
    else move(node, target, frame ? "frame" : "move", { from: isMoving(node) ? undefined : previous });
    goals.set(node, target);
    const { x, y, scale, height } = target;
    if (height !== undefined) node.style.height = height + "px";
    if (x !== undefined) node.style.transform = `translate(${x}px,${y}px) scale(${scale ?? 1})`;
  }

  let width = 0, textHeight = 0;
  function layout(instant: boolean) {
    width = header.clientWidth;
    if (!width) return;
    const portrait = header.querySelector<HTMLElement>(".rail-avatar");
    const stack = large && marked && width < 240;
    const small = width <= 290;
    const size = !large ? 52 : stack ? 72 : small ? 88 : 104;
    const x = !marked ? 0 : stack ? 12 : large ? size + 12 : 72;
    const available = width - (marked ? 0 : 12);
    const compactWidth = available - 72 - 30;
    if (stack) name.style.width = compactWidth + "px";
    const bend = marked && width < 240 && (!stack || name.offsetHeight === 24);
    name.style.width = available - x - (stack ? 12 : large ? 36 : 30) + "px";
    textHeight = name.offsetHeight;
    const height = stack ? 104 + textHeight : large ? Math.max(96, textHeight + 24) : Math.max(60, textHeight + 8);
    const px = !large || stack ? 12 : small ? 0 : 4;
    const py = stack ? 12 : large ? height - size + (small ? 8 : 12) : (height - size) / 2;
    if (large) header.style.setProperty("--art-height", height + "px");
    place(header, { height }, instant, width >= 240);
    if (portrait) place(portrait, { x: px, y: py, scale: size / 104 }, instant);
    place(signal, { x: available - (large ? 28 : 30), y: stack ? 36 : (height - 24) / 2 }, instant);
    name.toggleAttribute("data-bend", bend && textHeight === 24);
    if (name.hasAttribute("data-bend")) {
      release(name);
      goals.delete(name);
      name.style.transform = "";
    } else {
      place(name, { x, y: stack ? 92 : (height - textHeight) / 2 }, instant);
    }
  }

  const observer = new ResizeObserver(() => {
    if (header.clientWidth !== width || name.offsetHeight !== textHeight) layout(true);
  });
  observer.observe(header);
  observer.observe(name);
  layout(true);
  return {
    update(next: { large: boolean; marked: boolean }) {
      if (large === next.large && marked === next.marked) return;
      const instant = marked !== next.marked;
      ({ large, marked } = next);
      layout(instant);
    },
    destroy() {
      observer.disconnect();
      for (const node of goals.keys()) release(node);
    },
  };
}
