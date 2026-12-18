import { conversationMotion } from '../surfaceMotion';
import { observeVisibleViewport, visibleViewport } from '../../keyboardViewport';
import { visibleHostBounds } from './geometry';
import { layoutChangesJump } from '../../artifactViewer.svelte';

/** The dock fires this on its host when `data-conversation-dock-transition` is removed, so a
 *  conversation that held work for the open wakes once, with the final geometry in place. */
export const DOCK_TRANSITION_END = 'conversation-dock-transition-end';

/** Reserve the dock row, and retain the reader's geometry beneath full conversation. */
export function conversationDock(host: HTMLElement): { destroy(): void } {
  let pane: HTMLElement | null = null;
  let composer: HTMLElement | null = null;
  let reader: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let state: string | undefined;
  let lastHeight = 0;
  let readerHeight = 0;
  let frame = 0;
  let hovered = false;
  let mousePoint: { x: number; y: number } | null = null;
  // Remember the press before outside dismissal can return an open pane to rest.
  let backgroundPress: { id: number; x: number; y: number } | null = null;
  function outsideInput(target: EventTarget | null): target is Element {
    return target instanceof Element && target.closest('[data-conversation-box]') === null;
  }
  function allowedBackground(target: EventTarget | null): target is Element {
    return outsideInput(target) && !!layer?.contains(target)
      && target.closest('button, a, input, textarea, select, [role="button"], [role="listbox"], [contenteditable="true"]') === null;
  }
  function press(event: PointerEvent): void {
    backgroundPress = event.isPrimary && event.button === 0
      && pane?.dataset.conversationState === 'rest' && allowedBackground(event.target)
      ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }
  function movePress(event: PointerEvent): void {
    if (backgroundPress && (event.pointerId !== backgroundPress.id
      || event.clientX !== backgroundPress.x || event.clientY !== backgroundPress.y)) backgroundPress = null;
  }
  function cancelPress(): void { backgroundPress = null; }
  function activateBackground(event: MouseEvent): void {
    const origin = backgroundPress;
    backgroundPress = null;
    if (!origin || event.button !== 0 || pane?.dataset.conversationState !== 'rest'
      || !allowedBackground(event.target)) return;
    // Reuse the pane's action, including the mounted composer and focus behavior.
    pane.querySelector<HTMLButtonElement>('[data-conversation-expand]')?.click();
  }
  const set = (name: string, value: number) => {
    const text = `${value}px`;
    if (host.style.getPropertyValue(name) !== text) host.style.setProperty(name, text);
  };
  function pointer(event: PointerEvent): void {
    movePress(event);
    if (!layer) return;
    mousePoint = event.pointerType === 'mouse' && event.type !== 'pointerleave' ? { x: event.clientX, y: event.clientY } : null;
    hovered = event.pointerType === 'mouse' && event.type !== 'pointerleave'
      && event.target instanceof Node && layer.contains(event.target)
      && outsideInput(event.target);
    host.toggleAttribute('data-conversation-dock-hover', hovered);
  }
  function endTransition(): void {
    host.removeAttribute('data-conversation-dock-transition');
    host.dispatchEvent(new CustomEvent(DOCK_TRANSITION_END, { bubbles: true }));
  }
  function releaseReader(): void {
    if (!reader) return;
    reader.style.removeProperty('height');
    reader.style.removeProperty('flex');
    reader.inert = false;
    reader.removeAttribute('aria-hidden');
  }
  function measure(): void {
    frame = 0;
    const nextPane = host.querySelector<HTMLElement>('[data-conversation-pane]');
    if (nextPane !== pane) { if (pane) sizes.unobserve(pane); pane = nextPane; if (pane) sizes.observe(pane); }
    const nextComposer = host.querySelector<HTMLElement>('[data-conversation-composer]');
    if (nextComposer !== composer) { if (composer) sizes.unobserve(composer); composer = nextComposer; if (composer) sizes.observe(composer); }
    reader = host.querySelector<HTMLElement>('.ticket-reading, .manager-reading');
    layer = pane?.closest<HTMLElement>('.conversation-layer') ?? null;
    const menuOpen = !!pane?.querySelector('.chat-menu, .chat-add-menu, .listbox-picker-panel, .chat-overflow-menu');
    let rect = host.getBoundingClientRect();
    let bounds = visibleHostBounds(rect, visibleViewport(menuOpen));
    const publish = (): void => {
      set('--conversation-visible-top', bounds.top);
      set('--conversation-visible-bottom', bounds.bottom);
      set('--conversation-visible-left', bounds.left);
      set('--conversation-visible-right', bounds.right);
      set('--conversation-visible-height', bounds.height);
    };
    publish();
    if (pane && layer) {
      const nextState = pane.dataset.conversationState;
      if (nextState !== state) {
        const previousState = state;
        const motion = conversationMotion(pane);
        const from = motion.active(layer) ? layer.getBoundingClientRect().height : lastHeight;
        const fromLine = parseFloat(getComputedStyle(layer, '::before').opacity);
        motion.cancel(layer);
        if (previousState !== undefined && reader && !reader.style.height) {
          reader.style.height = `${readerHeight || reader.getBoundingClientRect().height}px`;
          reader.style.flex = 'none';
        }
        state = nextState;
        host.dataset.conversationDockState = nextState ?? 'rest';
        // The state can change the host's own size (a phone hides its bottom bar while the
        // owner writes in the open conversation), so the destination is read after it.
        rect = host.getBoundingClientRect();
        bounds = visibleHostBounds(rect, visibleViewport(menuOpen));
        publish();
        if (reader) {
          reader.inert = nextState === 'opened';
          if (nextState === 'opened') reader.setAttribute('aria-hidden', 'true');
          else reader.removeAttribute('aria-hidden');
        }
        layer.style.removeProperty('height');
        const wanted = nextState === 'opened' ? bounds.height : layer.getBoundingClientRect().height;
        if (nextState !== 'opened') {
          const target = mousePoint ? document.elementFromPoint(mousePoint.x, mousePoint.y) : null;
          hovered = !!target && layer.contains(target) && outsideInput(target);
          host.toggleAttribute('data-conversation-dock-hover', hovered);
        }
        // Behind an artifact's fade the conversation returns to rest at once: the file covers it.
        if (previousState !== undefined && from > 0 && !layoutChangesJump()) {
          // Keep it bottom anchored throughout return. Rejoining the row is the final step.
          host.setAttribute('data-conversation-dock-transition', '');
          const movingLayer = layer;
          // v9 (14): the dock's top edge fades with the dock: out over the start of opening,
          // and in over the end of the return, so it never shows alone on a tall moving layer
          // and never arrives after the dock lands.
          const toLine = nextState === 'opened' ? 0 : 1;
          void motion.move(layer, progress => {
            movingLayer.style.height = `${from + (wanted - from) * progress}px`;
            movingLayer.style.setProperty('--conversation-dock-line', String(dockEdgeOpacity(fromLine, toLine, progress)));
          }, undefined, () => {
            movingLayer.style.removeProperty('height');
            movingLayer.style.removeProperty('--conversation-dock-line');
            endTransition();
            if (state !== 'opened') {
              const target = mousePoint ? document.elementFromPoint(mousePoint.x, mousePoint.y) : null;
              hovered = !!target && movingLayer.contains(target) && outsideInput(target);
              host.toggleAttribute('data-conversation-dock-hover', hovered);
            }
            if (state !== 'opened') releaseReader();
            schedule();
          });
        } else {
          layer.style.removeProperty('--conversation-dock-line');
          if (nextState !== 'opened') releaseReader();
        }
      }
      lastHeight = layer.getBoundingClientRect().height;
      // The page under a floating dock keeps this much room at its end, so its last line can
      // always scroll clear of the dock however tall a draft or an unread excerpt makes it.
      if (state !== 'opened' && !host.hasAttribute('data-conversation-dock-transition')) set('--conversation-layer-height', lastHeight);
      if (reader && state !== 'opened' && !host.hasAttribute('data-conversation-dock-transition')) readerHeight = reader.getBoundingClientRect().height;
    }
    if (composer) {
      const popupRoom = Math.max(0, composer.getBoundingClientRect().top - rect.top - bounds.top);
      set('--conversation-popup-height', popupRoom);
      const targetHeight = parseFloat(getComputedStyle(pane ?? composer).getPropertyValue('--conversation-target')) || 0;
      const gap = parseFloat(getComputedStyle(host).getPropertyValue('--space-6')) || 0;
      const menuOpen = composer.querySelector('.chat-menu') !== null;
      composer.toggleAttribute('data-conversation-composer-constrained', composer.scrollHeight > composer.clientHeight + 1 || (menuOpen && popupRoom < targetHeight + gap));
    }
  }
  function schedule(): void { if (!frame) frame = requestAnimationFrame(measure); }
  const sizes = new ResizeObserver(schedule);
  const children = new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' && record.attributeName === 'data-conversation-state')) {
      cancelAnimationFrame(frame); measure();
    } else schedule();
  });
  sizes.observe(host);
  children.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-state'] });
  host.addEventListener('pointerdown', press, true);
  host.addEventListener('click', activateBackground);
  window.addEventListener('pointermove', movePress, true);
  window.addEventListener('pointerup', movePress, true);
  window.addEventListener('pointercancel', cancelPress, true);
  host.addEventListener('pointerover', pointer);
  host.addEventListener('pointermove', pointer);
  host.addEventListener('pointerleave', pointer);
  const stopViewport = observeVisibleViewport(schedule);
  window.addEventListener('scroll', schedule, true);
  schedule();
  return { destroy() {
    cancelAnimationFrame(frame);
    if (pane && layer) conversationMotion(pane).cancel(layer);
    releaseReader();
    sizes.disconnect(); children.disconnect();
    host.removeEventListener('pointerdown', press, true);
    host.removeEventListener('click', activateBackground);
    window.removeEventListener('pointermove', movePress, true);
    window.removeEventListener('pointerup', movePress, true);
    window.removeEventListener('pointercancel', cancelPress, true);
    host.removeEventListener('pointerover', pointer);
    host.removeEventListener('pointermove', pointer);
    host.removeEventListener('pointerleave', pointer);
    stopViewport();
    window.removeEventListener('scroll', schedule, true);
    delete host.dataset.conversationDockState;
    endTransition();
  } };
}

/** v9 (14): how much of the dock's travel its top edge takes to fade. */
export const DOCK_EDGE_FADE_SHARE = 0.4;

/** The dock edge's opacity at a point of the dock's travel (`progress` 0..1, on the move
 *  spring). Fading out (opening), it runs over the first DOCK_EDGE_FADE_SHARE of the travel;
 *  fading in (returning to the dock), over the last, so it is fully there exactly when the
 *  dock lands. */
export function dockEdgeOpacity(fromLine: number, toLine: number, progress: number): number {
  const travelled = Math.min(1, Math.max(0, progress));
  const start = toLine < fromLine ? 0 : 1 - DOCK_EDGE_FADE_SHARE;
  const faded = Math.min(1, Math.max(0, (travelled - start) / DOCK_EDGE_FADE_SHARE));
  return fromLine + (toLine - fromLine) * faded;
}
