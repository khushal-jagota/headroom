/** Decorative only. Status colors and destructive actions have their own tokens. */
const inks = ["green", "blue", "grape", "berry", "ochre"] as const;

export function chooseInk(element: HTMLElement): void {
  const ink = inks[Math.floor(Math.random() * inks.length)];
  element.style.setProperty("--action-color", `var(--action-${ink})`);
}

/** Entering a child icon or label must not recolor the control under the pointer. */
export function colorOnEntry(event: PointerEvent): void {
  if (!(event.target instanceof Element)) return;
  const item = event.target.closest<HTMLElement>(
    ".worker-row, .ticket-row, .disclosure-band > summary, .worker-steps > summary, .button--ghost, [data-send-back], .reviewer, .settings-row--link, .command-row",
  );
  if (!item || (event.relatedTarget instanceof Node && item.contains(event.relatedTarget))) return;
  chooseInk(item);
}
