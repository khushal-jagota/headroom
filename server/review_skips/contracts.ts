/**
 * The owner's Review skips. Each entry is one Ticket or one conversation, and its marks hold the
 * parts that were waiting when its cards were skipped. A card stays skipped while the marks cover
 * every part it shows (see `logic/marks.ts`). Web, desktop and iPhone read and write one list.
 */
export interface ReviewSkipMarks {
  /** The proposal waiting, and its place in time: [waiting_since, revision]. */
  proposal: { identity: string; order: [number, number] } | null;
  /** The newest message to the owner in each conversation. Null when the queue gives no sequence. */
  messages: Record<string, number | null>;
  /** Raise time by request identity. A conversation alone cannot identify a request. */
  asks: Record<string, number>;
}

export interface ReviewSkipEntry {
  kind: 'ticket' | 'conversation';
  id: string;
  marks: ReviewSkipMarks;
  /** When the entry was last skipped, in milliseconds. A device sends the time of its own skip. */
  at: number;
  /** Every card of the entry was skipped then. It decides whether an entry a device has not loaded counts as skipped. */
  whole: boolean;
}

export interface ReviewSkipsResponse {
  entries: ReviewSkipEntry[];
}

export interface ReviewSkipsWrite {
  entries: ReviewSkipEntry[];
}

/** The most entries the server keeps, and the most one write may send. */
export const REVIEW_SKIP_LIMIT = 500;
