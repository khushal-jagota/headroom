/** One row of a page's ••• menu. */
export type PageMenuEntry = {
  id: string;
  label: string;
  /** Shown beside the label, in the quiet tone. */
  value?: string;
  disabled?: boolean;
} & (
  | {
    run: () => void;
    /** Asked before it runs: the first press turns the row into this question, the second runs it. */
    confirm?: string;
  }
  /** A value that is edited in place, inside the menu. */
  | { field: { value: string; placeholder: string; save: (value: string) => void } }
);

/** A recap's times as the server stores them, in Unix seconds. */
export type RecapTimes = {
  updatedAt: number | null;
  /** When a fresh recap was asked for and none has been written since. */
  requestedAt: number | null;
};
