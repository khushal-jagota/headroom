/** Demo only: what the side-by-side page drives in each copy of the app, a frame meter, and the
 *  switch between today's motion and the proposed engine. Not part of the proposal itself. */
import { mount } from "svelte";
import { keyboardOverlay } from "../keyboard/layer.svelte";
import { toggleStageSidebar } from "../stage/frame.svelte";
import { motionMode, chooseMotionMode } from "./mode";
import MotionPill from "./MotionPill.svelte";

function click(selector: string, text?: string): boolean {
  const found = [...document.querySelectorAll<HTMLElement>(selector)].find((node) => !text || node.textContent?.trim().startsWith(text));
  found?.click();
  return Boolean(found);
}

function setComposer(text: string): void {
  const field = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea, textarea");
  if (!field) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export const demoHooks = {
  mode: motionMode,
  go(hash: string) { if (location.hash !== hash) location.hash = hash; },
  card(name = "Backlogged") { return click(".page-line[aria-expanded]", name); },
  sheet(open: boolean) { keyboardOverlay.open = open ? "commands" : null; },
  sidebar() { toggleStageSidebar(); },
  composer(text: string) { setComposer(text); },
  skip() { return click("button[data-skip]"); },
  reviewNew() { return click("button", "Review new"); },
  choose: chooseMotionMode,
};

declare global { interface Window { __motion?: typeof demoHooks } }

export function startMotionDemo(): void {
  window.__motion = demoHooks;
  const host = document.createElement("div");
  document.body.append(host);
  mount(MotionPill, { target: host, props: { mode: motionMode, framed: window.parent !== window } });
}
