/** Compose Manager and Chief documents with the page reading engine. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { newId } from '../core/ids.ts';
import { configure_manager_documents } from '../managers/document_dependencies.ts';
import { read_dataset } from '../datasets/data/index.ts';
import { read_definitions, read_measure } from '../measures/data.ts';
import { validate_graph } from '../measures/logic/formulas.ts';
import type { PageDocument } from './contracts.ts';
import { document_readings_json, reading_calendar, page_part_query } from './views.ts';
import { with_calendar_iso } from './calendar.ts';
import {
  prepare_document,
  charts,
  measure_ids,
  dataset_ids,
  dataset_tables,
  expectation_measure_ids,
} from './logic/documents.ts';
import { validate_category_references } from './logic/categories.ts';
export function validate_page_bindings(sql: ReadSql, page: PageDocument): void {
  try {
    const identifiers = [...new Set([...measure_ids(page), ...expectation_measure_ids(page)])];
    const definitions = read_definitions(sql, identifiers);
    const datasets = new Map(dataset_ids(page).map((id) => [id, read_dataset(sql, id)]));
    for (const id of identifiers) validate_graph(id, definitions);
    for (const { binding } of dataset_tables(page)) {
      const dataset = datasets.get(binding.dataset_id)!;
      for (const column of binding.columns) {
        if (column.kind === 'date') continue;
        const available = column.kind === 'field' ? dataset.fields : dataset.dimensions;
        if (!available.some((item) => item.name === column.name))
          throw new TypeError(`dataset table has no ${column.kind} named ${column.name}`);
      }
    }
    for (const chart of charts(page)) {
      if ('binding' in chart) validate_category_references(chart, datasets, definitions);
      if ('manual' in chart && read_measure(sql, chart.measure_id!).origin !== 'manual')
        throw new TypeError('manual controls require a manual-origin measure');
    }
  } catch (error) {
    if (error instanceof TypeError) throw new PlannerError('validation', error.message);
    throw error;
  }
}
export function configure_page_documents(): void {
  configure_manager_documents({
    prepare_rich_document: (document) => prepare_document(document, () => newId('block')),
    validate_page_bindings,
    document_readings: (sql, subject, now, calendar_iso, part) =>
      document_readings_json(sql, subject, now, {
        calendar_iso,
        part: page_part_query(part?.part, part?.ranges, part?.chart_ranges),
      }),
    // Measure and data set data, the day in each zone read, and the projects whose names and
    // colours a chart split by project shows: a new or renamed project moves it.
    document_readings_revision: (sql, subject, now, calendar_iso) => {
      const [dates, next] = reading_calendar(sql, subject, with_calendar_iso(now, calendar_iso)),
        data =
          sql.get<{ revision: number }>(
            'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
            ['automatic-measures', 'all'],
          )?.revision ?? 0,
        projects = sql.get<{ count: number; updated: number | null }>(
          'SELECT COUNT(*) AS count, MAX(updated_at) AS updated FROM projects',
        )!;
      return [data, dates, next, projects.count, projects.updated ?? 0].join(':');
    },
  });
}
