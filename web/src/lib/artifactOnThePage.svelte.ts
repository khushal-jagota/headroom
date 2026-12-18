import { artifactForPressOnThePage, artifactOriginOfPress } from "./managedArtifactPress";
import { fadeViewer } from "./artifactViewer.svelte";
import { previewHashHref, type ViewerTarget } from "./filePreview";
import type { ConversationState } from "./conversation/conversationState";

/** The artifact a pane is showing, and everything that goes with showing it there.
 *
 * Every surface that shows a conversation also shows artifacts, and each one used to
 * carry its own copy of this: the press to claim, the focus to lend and give back, the
 * Escape, and the full conversation to step out of the way. The copies drifted. This is
 * the one of them.
 *
 * The host says where the file is kept, because that differs and nothing else does: the
 * Workspace keeps a Ticket's and the Chief's in the address, so a reload and a shared
 * link show them, and a pane with no address of its own keeps its in the pane.
 */
export function createArtifactOnThePage(host: {
  shown: () => ViewerTarget | null;
  keep: (file: ViewerTarget | null) => void;
  conversationState: () => ConversationState;
  dismissConversation: () => void;
  /** The pane this artifact is drawn in, so the keyboard can be given back to something
   *  in it that the reader can still see. */
  root: () => HTMLElement | null;
}) {
  let reloadSignal = $state(0);
  /** Whether the viewer is on screen. An opening waits a moment for its file, unseen, and
   *  the viewer then fades in over the page (see `fadeViewer`). */
  let revealed = $state(false);
  /** What held the link the shown artifact was opened from, named by the holder's
   *  `data-artifact-origin`. The page reads it to choose the bar under the artifact. */
  let openedFrom = $state<{ file: string; origin: string } | null>(null);
  let element = $state<HTMLElement | null>(null);
  let whatHadFocus: HTMLElement | null = null;
  /** The artifacts this viewer showed since it opened, in order, and the one it is on. A
   *  link inside the shown artifact adds one; Back and Forward walk them. A frame's own
   *  moves inside one artifact are the frame's history, not these. */
  let places = $state<ViewerTarget[]>([]);
  let placeIndex = $state(0);
  /** Where the shown artifact is among the places, or -1. The host keeps the artifact, and
   *  something else (the browser's own Back, on the web) can move it to another place. */
  function shownPlace(): number {
    const shown = host.shown();
    if (!shown) return -1;
    const key = previewHashHref(shown);
    const place = places[placeIndex];
    if (place && previewHashHref(place) === key) return placeIndex;
    return places.findIndex(candidate => previewHashHref(candidate) === key);
  }

  /** Hand the keyboard to the artifact as soon as the artifact can hold it.
   *
   * It cannot always hold it at once. A full conversation covers the reading layer and
   * the dock makes that layer inert while it does, and the link the reader pressed is in
   * that conversation, so the artifact is drawn into a layer that refuses focus. The dock
   * clears inert on its next measurement, a frame later, which is not a change this piece
   * can see. A single focus() at open is thrown away there and the keyboard is left on the
   * page. So wait for the layer to let go, then take it.
   *
   * Taking it is also what makes Escape reach this pane: a field is an editable surface
   * and Escape belongs to the editor while the caret is in one, so an artifact opened from
   * a link inside a field must move the focus out of it.
   *
   * Returns the way to call the hand-off off, which the effect does whenever the artifact
   * closes or another one replaces it. A hand-off nobody is waiting for any more must
   * never arrive: a reader who moved on keeps the keyboard where they put it. */
  function handOverTheKeyboard(target: HTMLElement): () => void {
    let cancelled = false;
    let waitingOn: MutationObserver | null = null;
    function give(): void {
      if (cancelled || !target.isConnected) return;
      const shut = target.closest("[inert]");
      if (shut) {
        // Watch whatever is holding the layer shut, and look again when it lets go,
        // because by then a different ancestor can be the one holding it.
        waitingOn?.disconnect();
        waitingOn = new MutationObserver(give);
        waitingOn.observe(shut, { attributes: true, attributeFilter: ["inert"] });
        return;
      }
      cancelled = true;
      waitingOn?.disconnect();
      target.focus({ preventScroll: true });
    }
    give();
    return () => {
      cancelled = true;
      waitingOn?.disconnect();
    };
  }

  $effect(() => {
    const target = host.shown() ? element : null;
    if (!target) return;
    return handOverTheKeyboard(target);
  });

  /** Give the keyboard back to something the reader can see and use.
   *
   * Usually that is the link the artifact was opened from. When the link was read in the
   * conversation, it leaves the screen with the transcript as the conversation returns to
   * its bar, and focusing something nobody can see drops the keyboard on the page. The
   * conversation's own bar takes it instead: the same conversation the artifact was opened
   * from, one press away from the words it was named in. */
  function giveTheKeyboardBack(had: HTMLElement | null): void {
    if (had?.isConnected && !had.closest("[inert]")) {
      had.focus({ preventScroll: true });
      if (document.activeElement === had) return;
    }
    host
      .root()
      ?.querySelector<HTMLElement>("[data-conversation-rest-bar], [data-conversation-expand]")
      ?.focus({ preventScroll: true });
  }

  function show(file: ViewerTarget | null, origin: string | null = null): void {
    openedFrom = file && origin ? { file: previewHashHref(file), origin } : null;
    if (file && !host.shown()) {
      whatHadFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    places = file ? [file] : [];
    placeIndex = 0;
    if (!file || !host.shown()) revealed = false;
    // A file chosen in a conversation that is open over the viewer shows at once: the
    // conversation returns to rest over it, as it does with no file under it.
    else if (revealed && host.conversationState() === "opened") host.dismissConversation();
    host.keep(file);
    if (!file) {
      const had = whatHadFocus;
      whatHadFocus = null;
      queueMicrotask(() => giveTheKeyboardBack(had));
    }
  }

  /** Move the viewer to another artifact without leaving it. The holder's controls stay
   *  under it, as they were for the artifact first opened. */
  function moveTo(file: ViewerTarget, index: number, next: ViewerTarget[]): void {
    if (openedFrom) openedFrom = { file: previewHashHref(file), origin: openedFrom.origin };
    places = next;
    placeIndex = index;
    host.keep(file);
  }

  /** The viewer has its file, or has waited long enough: it fades in over the page. Behind
   *  the fade the page takes its open layout. A full conversation is the whole pane, and an
   *  artifact opened behind it is an artifact nobody can see, so the conversation returns to
   *  rest there too: the file covers it as it goes. */
  function reveal(): void {
    if (revealed || !host.shown()) return;
    void fadeViewer("in", () => {
      if (!host.shown()) return;
      revealed = true;
      if (host.conversationState() === "opened") host.dismissConversation();
    });
  }

  /** The file fades out over the page, which is back in place under it. A file still being
   *  waited for is never seen, so closing it cancels the opening. The promise ends with the
   *  fade. */
  function close(): Promise<void> {
    if (!host.shown()) return Promise.resolve();
    if (!revealed) {
      show(null);
      return Promise.resolve();
    }
    // The viewer leaves the screen at once. A host that keeps the file in the address hears
    // the change a task later and only then takes the viewer away.
    return fadeViewer("out", () => show(null));
  }

  // Something else can take the file away, such as the browser's own Back on the web.
  $effect(() => {
    if (!host.shown()) revealed = false;
  });

  const history = {
    follow(file: ViewerTarget): void {
      const index = shownPlace();
      const previous = index >= 0 ? places.slice(0, index + 1) : [host.shown()!];
      moveTo(file, previous.length, [...previous, file]);
    },
    get canGoBack(): boolean {
      return shownPlace() > 0;
    },
    get canGoForward(): boolean {
      const index = shownPlace();
      return index >= 0 && index < places.length - 1;
    },
    back(): void {
      const index = shownPlace();
      if (index > 0) moveTo(places[index - 1], index - 1, places);
    },
    forward(): void {
      const index = shownPlace();
      if (index >= 0 && index < places.length - 1) moveTo(places[index + 1], index + 1, places);
    }
  };

  return {
    /** The artifacts this viewer moved through, for its Back and Forward. */
    history,
    get shown(): ViewerTarget | null {
      return host.shown();
    },
    /** What held the link, while the artifact it opened is still the one shown. */
    get origin(): string | null {
      const shown = host.shown();
      return shown && openedFrom?.file === previewHashHref(shown) ? openedFrom.origin : null;
    },
    /** Whether the viewer is on screen, rather than still waiting for its file. */
    get revealed(): boolean {
      return revealed;
    },
    reveal,
    get reloadSignal(): number {
      return reloadSignal;
    },
    get element(): HTMLElement | null {
      return element;
    },
    set element(value: HTMLElement | null) {
      element = value;
    },
    refresh(): void {
      reloadSignal += 1;
    },
    close,
    /** A press on a link to an artifact shows it here instead of leaving the pane.
     *
     * The pane stays underneath, in the place the reader left it, and the conversation
     * stays in its own layer — which is the point: the artifact and the conversation it
     * was named in are on the screen at once. */
    claimPress(event: MouseEvent): void {
      const file = artifactForPressOnThePage(event);
      if (!file) return;
      event.preventDefault();
      // A link inside the shown artifact moves the viewer, and Back returns from it.
      const inside = host.shown() !== null && element?.contains(event.target as Node);
      if (inside) history.follow(file);
      else show(file, artifactOriginOfPress(event));
    },
    /** Escape closes the artifact, unless the conversation is open over it.
     *
     * One press to one thing, and the thing on top answers for it. A full conversation
     * covers the artifact, and Escape returns that conversation to its dock. A file still
     * being waited for is under nothing yet, so Escape cancels its opening, whatever else
     * the same press does. */
    closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !host.shown()) return;
      if (!revealed) { void close(); return; }
      if (event.defaultPrevented || host.conversationState() === "opened") return;
      event.preventDefault();
      void close();
    }
  };
}
