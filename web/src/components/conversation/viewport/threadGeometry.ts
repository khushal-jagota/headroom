import {
  NEAR_NEWEST_LINE_PIXELS,
  NEWEST_LINE_BOTTOM_GAP_PIXELS,
  SENT_MESSAGE_TOP_GAP_PIXELS
} from "./viewportConfiguration";

/** Jump to latest shows whenever the newest content is more than the "near the newest line"
 *  margin below the visible area, so it shows whenever the reader is not at the bottom.
 *  `distancePixels` is how far the thread must still scroll to reach it. A thread with no
 *  height (hidden) never shows it. */
export function jumpToLatestWanted(distancePixels: number, viewportHeightPixels: number): boolean {
  return viewportHeightPixels > 0 && distancePixels > NEAR_NEWEST_LINE_PIXELS;
}

export type ThreadReading = {
  /** v5.4: the newest content is more than one viewport below the visible area. */
  newestLineIsFarBelow: boolean;
  newestLineBottomPixels: number;
  remainingReservedSpacePixels: number;
  newestLineIsInSight: boolean;
  newestLineIsBelowTheView: boolean;
};

export type ThreadGeometry = {
  hasShape(): boolean;
  read(reservedSpacePixels: number): ThreadReading;
  readFromNewestLineBottom(
    newestLineBottomPixels: number,
    reservedSpacePixels: number
  ): ThreadReading;
  newestLineIsInSight(cachedNewestLineBottomPixels: number): boolean;
  newestLineIsBelowTheView(cachedNewestLineBottomPixels: number): boolean;
  newestLineIsFarBelow(cachedNewestLineBottomPixels: number): boolean;
  newestLineScrollTop(cachedNewestLineBottomPixels: number): number;
  sentMessage(messageId: string): Element | null;
  /** Where the thread must be for this element to sit at the top, clear of the fade. */
  elementAtTheTopScrollTop(element: Element): number;
  /** Where a thread starts at this message: under the usual top gap, or under as much of that
   *  gap as a thread that a dock has just started to open can spare. */
  messageStartScrollTop(message: Element): number;
  /** Where the thread must be for this message to end the view, with the usual space under it.
   *  A thread too short for both starts at the message instead. */
  messageAtTheEndScrollTop(message: Element): number;
  answerRoomMessage(): Element | null;
  answerRoomPixels(message: Element): number;
  sentPlacement(message: Element): { room: number; top: number };
  /** The first row drawn after this message: the answer's words, a tool call, an ask, a turn's end. */
  rowAfter(message: Element): Element | null;
  baseHeight(): number;
  gap(): number;
  sentMessageScrollTop(message: Element): number;
};

/** The browser exposes an integer scroll extent, even for fractional content. */
export function retirementGeometry(top: number, height: number, base: number, budget: number, insetDelta = 0): { top: number; tail: number; insetDelta: number } | null {
  const oldMaximum = Math.max(0, Math.round(base + budget) - height);
  // An inset change near either edge can otherwise race native clamping.
  const safeInset = top + insetDelta >= 0 && top < oldMaximum - Math.abs(insetDelta) ? insetDelta : 0;
  const preserved = top + safeInset;
  const targetBase = base + safeInset;
  const tail = preserved <= Math.max(0, Math.round(targetBase) - height)
    ? 0 : Math.max(0, Math.ceil(preserved + height) - targetBase);
  if (tail > budget + .001) return null;
  return { top: preserved, tail: Math.min(tail, budget), insetDelta: safeInset };
}

/** A live, read-only view of where things are in one conversation thread. */
export function threadGeometry(
  thread: HTMLDivElement,
  reservedSpaceElement: HTMLDivElement | null
): ThreadGeometry {
  /** Where a sent message sits at the top, clear of the fade. */
  function elementAtTheTopScrollTop(element: Element): number {
    return Math.max(0, topWithin(element) - SENT_MESSAGE_TOP_GAP_PIXELS);
  }

  /** Read the message once, before the thread changes its reply space. */
  function sentPlacement(message: Element) {
    const top = topWithin(message);
    const gap = Number.parseFloat(getComputedStyle(thread).rowGap) || 0;
    const space = Math.ceil(thread.clientHeight - (newestLineBottom() - top)
      - SENT_MESSAGE_TOP_GAP_PIXELS - NEWEST_LINE_BOTTOM_GAP_PIXELS - gap);
    return {
      room: space > 0 ? space + gap : 0,
      top: Math.max(0, top - SENT_MESSAGE_TOP_GAP_PIXELS)
    };
  }

  function messageStartScrollTop(message: Element): number {
    const style = getComputedStyle(thread);
    const spare = thread.clientHeight - (Number.parseFloat(style.paddingTop) || 0) - (Number.parseFloat(style.paddingBottom) || 0);
    return topWithin(message) - Math.max(0, Math.min(SENT_MESSAGE_TOP_GAP_PIXELS, spare));
  }

  function topWithin(element: Element): number {
    return (
      element.getBoundingClientRect().top
      - thread.getBoundingClientRect().top
      + thread.scrollTop
    );
  }

  /** Everything that takes up room, looking through display: contents wrappers. */
  function contentElements(): Element[] {
    const laidOut: Element[] = [];
    const consider = (element: Element): void => {
      if (element === reservedSpaceElement) return;
      if (element.hasAttribute("data-conversation-content")) {
        for (const inside of element.children) consider(inside);
        return;
      }
      if (element.getClientRects().length > 0) {
        laidOut.push(element);
        return;
      }
      for (const inside of element.children) consider(inside);
    };
    for (const child of thread.children) consider(child);
    return laidOut;
  }

  function newestLineBottom(): number {
    const content = contentElements();
    const last = content[content.length - 1];
    return last === undefined ? 0 : topWithin(last) + last.getBoundingClientRect().height;
  }

  function newestLineScrollTop(cachedNewestLineBottomPixels: number): number {
    return (
      cachedNewestLineBottomPixels
      + NEWEST_LINE_BOTTOM_GAP_PIXELS
      - thread.clientHeight
    );
  }

  /** Only a newest line below the fold is reached by scrolling down. */
  function newestLineIsBelowTheView(cachedNewestLineBottomPixels: number): boolean {
    return newestLineScrollTop(cachedNewestLineBottomPixels) - thread.scrollTop > NEAR_NEWEST_LINE_PIXELS;
  }

  function newestLineIsFarBelow(cachedNewestLineBottomPixels: number): boolean {
    return jumpToLatestWanted(newestLineScrollTop(cachedNewestLineBottomPixels) - thread.scrollTop, thread.clientHeight);
  }

  function newestLineIsInSight(cachedNewestLineBottomPixels: number): boolean {
    if (newestLineIsBelowTheView(cachedNewestLineBottomPixels)) return false;
    return cachedNewestLineBottomPixels >= thread.scrollTop;
  }

  /** Everything about the reading that follows from where the last line ends. */
  function readFromNewestLineBottom(
    newestLineBottomPixels: number,
    reservedSpacePixels: number
  ): ThreadReading {
    const alwaysBelowTheLastLine =
      thread.scrollHeight - newestLineBottomPixels - reservedSpacePixels;
    const stillHolding = Math.max(
      0,
      Math.ceil(
        thread.scrollTop
        + thread.clientHeight
        - newestLineBottomPixels
        - alwaysBelowTheLastLine
      )
    );
    const remainingReservedSpacePixels = Math.min(
      reservedSpacePixels,
      stillHolding
    );
    return {
      newestLineBottomPixels,
      remainingReservedSpacePixels,
      newestLineIsInSight: newestLineIsInSight(newestLineBottomPixels),
      newestLineIsBelowTheView: newestLineIsBelowTheView(newestLineBottomPixels),
      newestLineIsFarBelow: newestLineIsFarBelow(newestLineBottomPixels)
    };
  }

  return {
    hasShape(): boolean {
      return thread.clientHeight > 0;
    },

    read(reservedSpacePixels: number): ThreadReading {
      return readFromNewestLineBottom(newestLineBottom(), reservedSpacePixels);
    },

    /** The same reading, without walking the thread to find where its last line ends.
     *
     * Finding that is the expensive half — every child is measured — and scrolling does
     * not move it. So a caller that has done nothing but scroll since it measured can hand
     * back what it measured instead of asking for it again. */
    readFromNewestLineBottom,

    newestLineIsInSight,
    newestLineIsBelowTheView,
    newestLineIsFarBelow,
    newestLineScrollTop,

    sentMessage(messageId: string): Element | null {
      const drawn = Array.from(
        thread.querySelectorAll<HTMLElement>("[data-conversation-outgoing]")
      ).find((element) => element.dataset.conversationOutgoing === messageId);
      return drawn ?? null;
    },

    answerRoomMessage(): Element | null {
      const drawn = thread.querySelectorAll("[data-conversation-outgoing]");
      const recorded = thread.querySelectorAll('[data-conversation-row="prompt"]');
      return drawn[drawn.length - 1] ?? recorded[recorded.length - 1] ?? null;
    },

    gap(): number { return Number.parseFloat(getComputedStyle(thread).rowGap) || 0; },
    baseHeight(): number {
      const style = getComputedStyle(thread);
      return Math.max(newestLineBottom(), Number.parseFloat(style.paddingTop) || 0)
        + (Number.parseFloat(style.paddingBottom) || 0);
    },
    answerRoomPixels(message: Element): number { return sentPlacement(message).room; },
    sentPlacement,

    rowAfter(message: Element): Element | null {
      return [...thread.querySelectorAll('[data-conversation-row]')]
        .find((row) => !message.contains(row) && (message.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? null;
    },

    elementAtTheTopScrollTop,

    messageStartScrollTop,

    messageAtTheEndScrollTop(message: Element): number {
      return Math.min(messageStartScrollTop(message), newestLineScrollTop(topWithin(message) + message.getBoundingClientRect().height));
    },

    sentMessageScrollTop: elementAtTheTopScrollTop
  };
}
