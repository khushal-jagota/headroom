/** Preview URLs stay on this Panels server, including the desktop app's custom scheme. */
export function chatMediaPreviewHref(href: string): string | null {
  const local = new URL(window.location.href);
  const original = new URL(href, local);
  if (original.protocol !== local.protocol || original.host !== local.host) return null;
  const path = original.pathname;
  if (/^\/files\/(tickets|managers|sprint-items|chief)\//.test(path)) {
    return path.replace(/^\/files\//, "/files/chat-previews/");
  }
  if (/^\/api\/conversation\/conversations\/[^/]+\/files\/[^/]+$/.test(path)) {
    return path + "/chat-preview";
  }
  return null;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function readChatMediaPreview(href: string, signal: AbortSignal, visible: () => boolean) {
  let wait = 500;
  while (!signal.aborted) {
    if (visible()) {
      const response = await fetch(href, { signal, redirect: "error" });
      const preview = response.headers.get("x-panels-chat-preview");
      if (response.ok && preview === "ready") {
        const duration = Number(response.headers.get("x-panels-video-duration"));
        return { blob: await response.blob(), duration };
      }
      void response.body?.cancel().catch(() => undefined);
      if (response.status !== 404 || preview !== "missing") return null;
    }
    await delay(wait, signal);
    wait = Math.min(wait * 2, 8000);
  }
  return null;
}
