# Page readings and headlines

This area reads Manager and Chief pages. It validates rich page documents (charts, categories, formulas) and projects their dated chart readings. It also gives each holder's headline its status. Measure definitions, retained observations, manual receipts, and formula evaluation remain in `server/measures/`. Retained dataset reads remain in `server/datasets/`.

`views.ts` projects readings for one page at one snapshot. It combines scalar values, formula expectations, category projections, and source health. `category_reads.ts` supplies complete retained inputs to pure category rules. Captured dataset declarations and timezones determine historical meaning. Empty results, absent dates, unavailable values, partial coverage, and latest membership retain distinct outcomes. Shared budgets limit chart dates and demanded measure/date pairs.

A page can name one headline: `page.headline = {block_id, deadline?}`, one chart or checklist block on that page. `views.ts` gives the readings their `status` from that block's own rule: a chart from its projection or values, a checklist only with a deadline (`logic/status.ts`). `headlines.ts` serves `GET /api/headlines`, the headline and status of every holder that has one, and `resource_versions.ts` versions it with the pages, measure data and each zone's day.

`logic/documents.ts` extends the Manager page preparer with chart validation and dependency collectors. `manager_documents.ts` composes the Manager seams: rich preparation, binding validation, and document readings.

Authored documents retain `JsonNumber` metadata through the shared numeric JSON helpers. Validation and arithmetic use numeric projections. Storage uses native JSON and preserves exact integer digits. Deadline and reference-date checks share `calendar.ts`. The accepted depth policy is in the [measure README](../measures/README.md) and the [deviation record](../DEVIATIONS.md).

## Proof locations

- `logic/categories.test.ts` ports the thirteen category rule groups. `page_parts.test.ts` covers reads in parts.

Proof files describe executable checks, not a claim that a particular revision passed. Ticket evidence records results, execution costs, and remaining integration limits.
