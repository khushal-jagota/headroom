import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationMotion, fadeConversationExit, collapseConversationRow, CONVERSATION_MOVE_MS } from '../src/lib/conversation/surfaceMotion';

afterEach(() => vi.unstubAllGlobals());
function rig(reduced = false) {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) });
  vi.stubGlobal('performance', { now: () => 0 });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  const pane = {} as HTMLElement;
  const node = { closest: () => pane } as unknown as HTMLElement;
  return { pane, motion: conversationMotion(node), frame: (time: number) => frames.shift()!(time), frames };
}
describe('conversation surface frame ownership', () => {
  it('writes concurrent sizes before the viewport reads the same frame', async () => {
    const { motion, frame, frames } = rig();
    const order: string[] = [];
    const position = motion.move({}, t => order.push(`position:${t}`), 240, undefined, true);
    const first = motion.move({}, t => order.push(`tray:${t}`), 240);
    const second = motion.move({}, t => order.push(`label:${t}`), 240);
    motion.following(() => order.push('scroll'));
    expect(frames).toHaveLength(1);
    order.length = 0;
    frame(120);
    expect(order).toEqual(['tray:0.5', 'label:0.5', 'position:0.5', 'scroll']);
    frame(240);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(await position).toBe(true);
  });
  it('cancels an old intent without leaving its awaiting reconciliation blocked', async () => {
    const { motion, frame } = rig();
    const key = {};
    const oldWrite = vi.fn();
    const old = motion.move(key, oldWrite);
    const replacement = motion.move(key, () => undefined);
    expect(await old).toBe(false);
    frame(CONVERSATION_MOVE_MS);
    expect(oldWrite).toHaveBeenCalledTimes(1);
    expect(await replacement).toBe(true);
    const cancelled = motion.move(key, () => undefined);
    motion.cancel(key);
    expect(await cancelled).toBe(false);
  });
  it('places reduced-motion sizes and scroll together without queued frames', async () => {
    const { motion, frames } = rig(true);
    const order: string[] = [];
    motion.following(() => order.push('scroll'));
    expect(await motion.move({}, t => order.push(`size:${t}`))).toBe(true);
    expect(order).toEqual(['size:1', 'scroll']);
    expect(frames).toHaveLength(0);
  });
  it('keeps a continued move on the clock it was given, so a late frame does not delay the next line', async () => {
    const { motion, frame } = rig();
    const key = {};
    const first: number[] = [];
    const line = motion.move(key, t => first.push(t), 120, undefined, true);
    frame(150);
    expect(await line).toBe(true);
    // The next line was due to start at 120, when the first one was due to end.
    const next: number[] = [];
    const following = motion.move(key, t => next.push(t), 120, undefined, true, 120);
    frame(180);
    expect(next.at(-1)).toBe(0.5);
    frame(240);
    expect(await following).toBe(true);
    expect(next.at(-1)).toBe(1);
  });
});


it('restores pre-fade opacity on cancellation and suppresses the late completion', async () => {
  rig();
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const style = { opacity: '.6', getPropertyValue: () => '.6', getPropertyPriority: () => '',
    setProperty: (_: string, value: string) => { style.opacity = value; }, removeProperty: () => { style.opacity = ''; } };
  const cancel = vi.fn();
  const element = { style, animate: () => ({ finished, cancel }) } as unknown as HTMLElement;
  const abort = new AbortController();
  const fading = fadeConversationExit(element, abort.signal);
  abort.abort();
  expect(style.opacity).toBe('.6');
  expect(cancel).toHaveBeenCalledTimes(1);
  finish();
  await fading;
  expect(style.opacity).toBe('.6');
});

it('cancels collapse immediately and restores opacity from before its completed fade', async () => {
  const { pane, frame } = rig();
  const style = { cssText: 'color: red', opacity: '.6', height: '',
    getPropertyValue: () => '.6', getPropertyPriority: () => '',
    setProperty: (_: string, value: string) => { style.opacity = value; }, removeProperty: () => { style.opacity = ''; } };
  const node = { style, getBoundingClientRect: () => ({ height: 100 }),
    closest: (selector: string) => selector === '[data-conversation-pane]' ? pane : null,
    animate: () => ({ finished: Promise.resolve(), cancel: () => undefined }) } as unknown as HTMLElement;
  vi.stubGlobal('getComputedStyle', () => ({ paddingTop: '0', paddingBottom: '0', marginBottom: '0' }));
  const abort = new AbortController();
  await fadeConversationExit(node, abort.signal);
  expect(style.opacity).toBe('0');
  const collapsing = collapseConversationRow(node, abort.signal);
  frame(120);
  // Part way along the move spring.
  expect(parseFloat(style.height)).toBeGreaterThan(0);
  expect(parseFloat(style.height)).toBeLessThan(100);
  abort.abort();
  expect(style.cssText).toBe('color: red');
  expect(style.opacity).toBe('.6');
  const restoredHeight = style.height;
  frame(240);
  await collapsing;
  expect(style.height).toBe(restoredHeight);
  expect(style.opacity).toBe('.6');
});
