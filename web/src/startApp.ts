import AppWithQueryClient from "./AppWithQueryClient.svelte";
import UpdateCover from "./components/UpdateCover.svelte";

import { readPreviewOrigin } from "./lib/appPreview";
import { ensureDebug } from "./lib/debug";
import { mount, tick, unmount } from "svelte";
import { queries } from "./lib/queryCatalogue";
import { queryClient } from "./lib/queryClient";
import { restoreUpdateHandoff } from "./lib/updates/handoff";
import { restoreSavedSession } from "./lib/savedSession";
import { registerServiceWorker } from "./lib/serviceWorkerRegistration";
import { readUpdateSession, startingUpdateProgress, takeDesktopUpdateDone } from "./lib/updates/cover";

ensureDebug();
// Backend names and marks come from this list. Asking before mount keeps first paint steady.
void queryClient.prefetchQuery(queries.drivers());

registerServiceWorker();

takeDesktopUpdateDone(Date.now());
const handoff = startingUpdateProgress(readUpdateSession(), Date.now());
const bootCover = handoff ? mount(UpdateCover, { target: document.body, props: { view: handoff.view, boot: true } }) : null;
// In the desktop app, the last session goes back into the cache before the first paint.
void Promise.all([restoreSavedSession(queryClient), restoreUpdateHandoff(), readPreviewOrigin()]).finally(async () => {
  mount(AppWithQueryClient, { target: document.getElementById("app") as HTMLElement });
  await tick();
  if (bootCover) void unmount(bootCover);
  document.documentElement.dataset.panelsReady = "true";
  // Demo only: the switch between today's motion and the proposed engine.
  void import("./lib/motion/demo").then(({ startMotionDemo }) => startMotionDemo());
});
