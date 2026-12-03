/** The owner's Review skips, shared by every device: one row for each skipped Ticket or conversation. */
import type { SchemaStepBody } from './contracts.ts';

export const review_skips_step: SchemaStepBody = {
  revision: 'ts_20261203_review_skips',
  apply(tx) {
    tx.run(
      "CREATE TABLE review_skips (entry_kind TEXT NOT NULL CHECK (entry_kind IN ('ticket','conversation')), entry_id TEXT NOT NULL, marks_json TEXT NOT NULL, skipped_at_ms INTEGER NOT NULL, whole INTEGER NOT NULL, PRIMARY KEY (entry_kind, entry_id))",
    );
  },
};
