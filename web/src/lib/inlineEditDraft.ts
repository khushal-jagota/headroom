/** Logical edit state survives eviction of a closed field's DOM. */
export type InlineEditDraft = {
  value: string | null;
  error: unknown;
  saving: boolean;
  /** The settled text the editor showed when the edit began, which a save replaces. */
  replaced?: string | null;
};
