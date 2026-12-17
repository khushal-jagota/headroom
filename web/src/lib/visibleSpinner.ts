let observer: IntersectionObserver | undefined;

// CSS rotates the mark on the compositor. Pause it outside the scrollport.
export function visibleSpinner(node: HTMLElement, turning: boolean) {
  function stop() {
    observer?.unobserve(node);
    node.style.removeProperty("animation-play-state");
  }
  function update(active: boolean) {
    if (!active) return stop();
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        (entry.target as HTMLElement).style.animationPlayState = entry.isIntersecting ? "" : "paused";
      }
    });
    observer.observe(node);
  }
  update(turning);
  return { update, destroy: stop };
}
