/** The desktop window (panels://app) cannot read the HTTPS app's history or keys.
 * Run the existing frame observer on the connected server's own page. Only the
 * viewer commands cross the port. The app keeps its normal HTTP and socket URLs. */
import { appPreview } from "./appPreview";
import { EMPTY_FRAME_STATE, frameBack, frameForward, watchArtifactFrame, type FrameState } from "./artifactViewer.svelte";
import { shortcutFor } from "./keyboard/shortcuts";

type PreviewMessage = "back" | "forward" | "close" | "sidebar" | { href?: string; back: boolean; forward: boolean };

export function hostDesktopPreview(event: MessageEvent): void {
  const port = event.ports[0];
  const preview = appPreview(event.data, location.origin);
  if (!port || !preview) return;
  const send = (message: PreviewMessage) => port.postMessage(message);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
  frame.title = "App preview";
  frame.src = preview.href;
  document.body.append(frame);
  let state = EMPTY_FRAME_STATE;
  port.onmessage = ({ data }) => {
    if (data === "back") frameBack(frame, state);
    if (data === "forward") frameForward(frame);
  };
  watchArtifactFrame(frame, {
    desktop: true,
    changed(next) {
      state = next;
      send({ href: next.url?.href, back: next.canGoBack, forward: next.canGoForward });
    },
    link(action, url) {
      if (action === "inside") frame.contentWindow?.location.assign(url.href);
      else window.open(url.href, "_blank", "noopener");
    },
    key(action, event) {
      if (action === "back" || action === "forward") send(action);
      else if (event.key === "Escape") send("close");
      else if (shortcutFor(event) === "sidebar") send("sidebar");
    }
  });
}

export function connectDesktopPreview(frame: HTMLIFrameElement, href: string, controls: {
  changed(state: FrameState): void;
  back(): void;
  forward(): void;
  close(): void;
  sidebar(): void;
}) {
  const { port1, port2 } = new MessageChannel();
  const origin = new URL(href).origin;
  function connect() {
    frame.contentWindow?.postMessage(href, origin, [port2]);
  }
  frame.addEventListener("load", connect, { once: true });
  port1.onmessage = ({ data }: MessageEvent<PreviewMessage>) => {
    if (data === "back" || data === "forward" || data === "close" || data === "sidebar") {
      controls[data]();
    } else if (data?.href) {
      const url = new URL(data.href);
      if (url.origin !== origin) return;
      controls.changed({ url, lastKnownUrl: url, outside: false, canGoBack: data.back, canGoForward: data.forward });
    }
  };
  return {
    move: (direction: "back" | "forward") => port1.postMessage(direction),
    destroy() {
      frame.removeEventListener("load", connect);
      port1.close();
    }
  };
}
