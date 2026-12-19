import scene from "./storybook/scene.js";
import grain from "./storybook/grain.png";

// Match SidebarScene.swift. Only the stable id determines a Manager's print.
export function sceneFor(id: string) {
  return (
    1 +
    new TextEncoder()
      .encode(id)
      .reduce((value, byte) => (value * 31 + byte) % 7, 0)
  );
}

export function printScene(el: HTMLElement, index: number) {
  el.style.setProperty("--grain", `url("${grain}")`);
  const observer = new ResizeObserver(() => {
    const w = el.clientWidth,
      h = el.clientHeight;
    // The SVG contains only internal shapes and numeric dimensions.
    if (w && h) el.innerHTML = scene(w, h, index);
  });
  observer.observe(el);
  return {
    destroy() {
      observer.disconnect();
    },
  };
}
