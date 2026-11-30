/**
 * A dataset says how often its source reports: every day or every week. A chart of a
 * weekly dataset then offers no unit smaller than a week. Existing datasets report daily.
 */
import type { SchemaStep } from './contracts.ts';

export const dataset_reports_every_step: SchemaStep = {
  revision: 'ts_0023_dataset_reports_every',
  previous_revision: 'ts_0022_cheap_readiness_scan',
  apply(tx) {
    tx.run(
      "ALTER TABLE datasets ADD COLUMN reports_every TEXT NOT NULL DEFAULT 'day' CHECK(reports_every IN ('day','week'))",
    );
  },
};
