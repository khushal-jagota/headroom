import { mount } from "svelte";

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
} else if (new URLSearchParams(location.search).has("motion-lab")) {
  // Demo only: today and the proposed motion engine side by side.
  void import("./lib/motion/MotionLab.svelte").then(({ default: Lab }) => {
    mount(Lab, { target: document.getElementById("app")! });
  });
} else {
  void import("./startApp");
}
