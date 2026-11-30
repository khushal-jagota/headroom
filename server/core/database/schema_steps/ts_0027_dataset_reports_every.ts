/**
 * A dataset says how often its source reports: every day or every week. A chart of a
 * weekly dataset then offers no unit smaller than a week. Existing datasets report daily.
 */
import type { SchemaStep } from './contracts.ts';

export const dataset_reports_every_step: SchemaStep = {
  revision: 'ts_0027_dataset_reports_every',
  previous_revision: 'ts_0026_ticket_saved_choice',
  apply(tx) {
    tx.run(
      "ALTER TABLE datasets ADD COLUMN reports_every TEXT NOT NULL DEFAULT 'day' CHECK(reports_every IN ('day','week'))",
    );
  },
};
