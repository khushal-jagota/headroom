import { isMoving, move, release, type MotionValues } from "./motion/engine";

// Keep one live name, portrait and signal. A new choice retargets each spring in flight.
export function sidebarHeader(header: HTMLElement, { large, marked, title }: { large: boolean; marked: boolean; title: string }) {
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

  // Use the final position while the name moves between compact and large layouts.
  const range = document.createRange();
  function protectTitle(x: number, y: number) {
    range.selectNodeContents(name);
    const text = range.getBoundingClientRect();
    const right = x + text.width;
    if (right < width - 80 && text.height <= 24) {
      header.style.removeProperty("--print-mask");
      return;
    }
    const top = y + text.top - name.getBoundingClientRect().top;
    const bottom = top + text.height;
    const px = (x: number) => Math.round(x) + "px";
    const vertical = `linear-gradient(to bottom, black ${px(top - 9)}, transparent ${px(top + 1)}, transparent ${px(bottom - 1)}, black ${px(bottom + 9)})`;
    const horizontal = `linear-gradient(to right, black ${px(x - 16)}, rgba(0,0,0,.24) ${px(x - 1)}, rgba(0,0,0,.24) ${px(right + 1)}, black ${px(right + 17)})`;
    header.style.setProperty("--print-mask", vertical + ", " + horizontal);
  }

  let width = 0, textHeight = 0;
  function layout(instant: boolean) {
    width = header.clientWidth;
    if (!width) return;
    const portrait = header.querySelector<HTMLElement>(".rail-avatar");
    const small = width <= 290;
    const inlineSize = small ? 88 : 104;
    let stack = large && marked && width < 240;
    if (large && marked && !stack) {
      // min-content excludes emergency breaks, so the longest word sets the width.
      name.style.width = "min-content";
      stack = name.offsetWidth > width - inlineSize - 12 - 36;
    }
    header.toggleAttribute("data-stacked", stack);
    const size = !large ? 52 : stack ? 72 : inlineSize;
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
    if (large && marked && !stack) protectTitle(x, (height - textHeight) / 2);
    else header.style.removeProperty("--print-mask");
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
  document.fonts.ready.then(() => { if (header.isConnected) layout(true); });
  return {
    update(next: { large: boolean; marked: boolean; title: string }) {
      if (large === next.large && marked === next.marked && title === next.title) return;
      const instant = marked !== next.marked;
      ({ large, marked, title } = next);
      layout(instant);
    },
    destroy() {
      observer.disconnect();
      for (const node of goals.keys()) release(node);
    },
  };
}
