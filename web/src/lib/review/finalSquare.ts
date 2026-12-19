import type { AvatarsResponse } from "../../../../server/managers/contracts";

export function squarePortrait({ managers, chief }: AvatarsResponse, visit: number) {
  const active = managers.filter((manager) => !manager.settled);
  return active.length ? active[visit % active.length].avatar : chief.avatar;
}

/** Measure the painted silhouette once at rest. The transparent margins vary by character. */
export function fitPortrait(canvas: HTMLCanvasElement) {
  const edge = canvas.width;
  const pixels = canvas.getContext("2d")!.getImageData(0, 0, edge, edge).data;
  let left = edge, right = 0, top = edge, bottom = 0;
  for (let y = 0; y < edge; y++) {
    for (let x = 0; x < edge; x++) {
      if (pixels[4 * (y * edge + x) + 3] < 28) continue;
      left = Math.min(left, x); right = Math.max(right, x + 1);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
  }
  const scale = 80 / Math.max(right - left, bottom - top);
  canvas.style.width = `${edge * scale}%`;
  canvas.style.left = `${50 - (left + right) * scale / 2}%`;
  canvas.style.top = `${50 - (top + bottom) * scale / 2}%`;
}

/** Keep the print in the margins of the centered column, clear of the actual text and dock.
 * Measure relative to the final page so the deck's entrance does not shift the square. */
export function placeSquare(square: HTMLElement, page: HTMLElement, spot: number, full: number) {
  const layer = square.parentElement!;
  const hero = page.querySelector<HTMLElement>(".review-final-hero")!;
  const column = hero.querySelector<HTMLElement>(".column")!;
  const headline = column.querySelector("h2")!;
  const dock = page.querySelector<HTMLElement>(".review-final-dock")!;
  const gap = 24, inset = 12, minimum = 80;

  function layout() {
    const width = layer.clientWidth, height = layer.clientHeight;
    const frame = page.getBoundingClientRect();
    const content = column.getBoundingClientRect();
    const margin = (width - frame.width) / 2;
    const gutter = margin + parseFloat(getComputedStyle(column).paddingLeft);
    const dockTop = height - dock.offsetHeight;
    let right = content.left;
    for (const item of column.querySelectorAll("h2 span, button, .review-final-error")) {
      const range = document.createRange();
      range.selectNodeContents(item);
      const lines = item.matches("h2 span") ? range.getClientRects() : item.getClientRects();
      for (const line of lines) right = Math.max(right, line.right);
    }
    const room = width - margin - (right - content.left) - gap;
    let size = full, x = 0, y = 0;

    function aboveOrBelow(left: boolean) {
      const start = inset;
      const above = Math.min(headline.getBoundingClientRect().top - frame.bottom + height - gap, dockTop - inset) - start;
      const below = frame.bottom - content.bottom - dock.offsetHeight - gap - inset;
      const useTop = above >= minimum || above >= below;
      size = Math.floor(Math.min(full, useTop ? above : below, width / 2));
      x = left ? -.2 * size : width - .8 * size;
      y = useTop ? start : dockTop - inset - size;
    }

    if (spot === 0) {
      if (gutter >= full * .8 + gap) { x = -.2 * size; y = height * .38; }
      else aboveOrBelow(true);
    } else if (spot === 4 && gutter >= full * .8 + gap) {
      x = width - .8 * size;
      y = height - .8 * size;
    } else {
      const cropped = spot === 3 || spot === 4;
      size = Math.floor(Math.min(full, cropped ? room / .8 : room - inset, dockTop - inset * 2));
      if (size < minimum) aboveOrBelow(spot === 2);
      else {
        x = cropped ? width - .8 * size : width - size - Math.min(spot === 1 ? 200 : 140, room - size);
        const lowest = dockTop - inset - size;
        const preferred = spot === 1 ? 84 : spot === 2 ? height - 112 - size : spot === 3 ? height * .3 : lowest;
        y = Math.max(inset, Math.min(preferred, lowest));
      }
    }
    square.style.visibility = size < minimum || y + size * .8 > height ? "hidden" : "visible";
    square.style.width = square.style.height = `${size}px`;
    square.style.left = `${Math.round(x)}px`;
    square.style.top = `${Math.round(y)}px`;
  }

  const resize = new ResizeObserver(layout);
  for (const element of [layer, hero, column, headline, dock]) resize.observe(element);
  const changes = new MutationObserver(layout);
  changes.observe(column, { childList: true, characterData: true, subtree: true });
  hero.addEventListener("scroll", layout);
  document.fonts.addEventListener("loadingdone", layout);
  layout();
  return () => {
    resize.disconnect();
    changes.disconnect();
    hero.removeEventListener("scroll", layout);
    document.fonts.removeEventListener("loadingdone", layout);
  };
}
