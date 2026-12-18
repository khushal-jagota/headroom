import { alignSpin, pauseSpin } from "./spinnerClock";

let observer: IntersectionObserver | undefined;

// CSS rotates the mark on the compositor. Pause it outside the scrollport, and put it back on the
// page's clock when it returns, so it turns in step with every other spinner (lib/spinnerClock.ts).
export function visibleSpinner(node: HTMLElement, turning: boolean) {
  function stop() {
    observer?.unobserve(node);
    alignSpin(node);
  }
  function update(active: boolean) {
    if (!active) return stop();
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) alignSpin(entry.target);
        else pauseSpin(entry.target);
      }
    });
    observer.observe(node);
  }
  update(turning);
  return { update, destroy: stop };
}
