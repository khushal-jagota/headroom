import { mount } from "svelte";
import { keepSpinnersInStep } from "./lib/spinnerClock";
import { startAppearance } from "./lib/appearance.svelte";

// Every spinner, in every entry below, turns in step (lib/spinnerClock.ts).
keepSpinnersInStep(document);
// Light or dark, on every entry (lib/appearance.svelte.ts).
startAppearance();

// Setup shares the screens build but never starts server queries or restores app data.
if (location.protocol === "panels:" && location.host === "setup") {
  void import("./desktop/DesktopSetup.svelte").then(({ default: Setup }) => {
    mount(Setup, { target: document.getElementById("app")! });
  });
} else if (location.protocol === "panels:" && location.host === "update") {
  void import("./desktop/DesktopUpdate.svelte").then(({ default: Update }) => {
    mount(Update, { target: document.getElementById("app")! });
  });
} else if (window.parent !== window && location.search === "?desktop-preview") {
  window.addEventListener("message", event => {
    if (event.source !== parent || event.origin !== "panels://app") return;
    void import("./lib/desktopPreview").then(({ hostDesktopPreview }) => hostDesktopPreview(event));
  });
} else {
  void import("./startApp");
}
