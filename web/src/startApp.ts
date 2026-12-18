import AppWithQueryClient from "./AppWithQueryClient.svelte";
import UpdateCover from "./components/UpdateCover.svelte";

import { readPreviewOrigin } from "./lib/appPreview";
import { ensureDebug } from "./lib/debug";
import { mount, tick, unmount } from "svelte";
import { queries } from "./lib/queryCatalogue";
import { queryClient } from "./lib/queryClient";
import { managerView, ticketView } from "./lib/pageReads";
import type { DriversResponse } from "./lib/drivers/contracts";
import { restoreUpdateHandoff } from "./lib/updates/handoff";
import { restoreSavedSession } from "./lib/savedSession";
import { registerServiceWorker } from "./lib/serviceWorkerRegistration";
import { readUpdateSession, startingUpdateProgress, takeDesktopUpdateDone } from "./lib/updates/cover";

ensureDebug();
// Backend names and marks come from this list. Asking before mount keeps first paint steady.
const drivers = queryClient.prefetchQuery(queries.drivers());

registerServiceWorker();

// A font face and a backend's mark load the first time a page draws them, and they land after
// the page: the first Ticket page set its italic and its code line in a stand-in face and moved,
// and its model's mark came half a second late. Load them all once the first screen has drawn.
const whenIdle = (work: () => void) => {
  if ("requestIdleCallback" in window) requestIdleCallback(work, { timeout: 2000 }); else setTimeout(work, 1000);
};
whenIdle(() => { for (const face of document.fonts) void face.load().catch(() => undefined); });
// The Ticket and Manager pages load their code once the first screen has drawn, so the first one
// opened in a session draws at the click, not after its code arrives.
whenIdle(() => { void ticketView().catch(() => undefined); void managerView().catch(() => undefined); });
void drivers.then(() => whenIdle(() => {
  for (const driver of queryClient.getQueryData<DriversResponse>(queries.drivers().queryKey)?.drivers ?? []) new Image().src = driver.icon.url;
}));

takeDesktopUpdateDone(Date.now());
const handoff = startingUpdateProgress(readUpdateSession(), Date.now());
const bootCover = handoff ? mount(UpdateCover, { target: document.body, props: { view: handoff.view, boot: true } }) : null;
// In the desktop app, the last session goes back into the cache before the first paint.
void Promise.all([restoreSavedSession(queryClient), restoreUpdateHandoff(), readPreviewOrigin()]).finally(async () => {
  mount(AppWithQueryClient, { target: document.getElementById("app") as HTMLElement });
  await tick();
  if (bootCover) void unmount(bootCover);
  document.documentElement.dataset.panelsReady = "true";
});
