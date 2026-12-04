import type { ReadSql } from '../core/database/contracts.ts';
import { numeric_value, stringify_numeric_json } from '../core/http/numeric_json.ts';
import { read_dataset, read_values } from '../datasets/data/index.ts';
import { dataset_coverage } from '../datasets/logic/coverage.ts';
import { calendar_date, local_date, offset_date } from '../measures/logic/dates.ts';
import type { TableReading } from '../../web/src/lib/pageKit/contracts.ts';
import type { PageDocument } from './contracts.ts';
import { dataset_tables } from './logic/documents.ts';

const MAX_PAGE_TABLE_ROWS = 2000;

export function table_readings(sql: ReadSql, page: PageDocument, now: Date) {
  const tables = dataset_tables(page);
  if (!tables.length) return {};
  const instant = Math.floor(now.getTime() / 1000);
  const readings: Record<string, TableReading> = Object.create(null);
  let remaining = MAX_PAGE_TABLE_ROWS;
  for (const { id, binding } of tables) {
    const dataset = read_dataset(sql, binding.dataset_id);
    const today = local_date(instant, dataset.timezone);
    const latest = sql.get<{ date: string | null }>(
      'SELECT max(date) AS date FROM dataset_results WHERE dataset_id=? AND date<=?',
      [dataset.id, today],
    )!.date;
    if (latest === null || remaining === 0) {
      readings[id] = {
        rows: [],
        notice:
          latest === null ? 'No data is available yet.' : 'The page reached its table row limit.',
      };
      continue;
    }
    const weekly = dataset.reports_every === 'week';
    const stride = weekly ? 7 : 1;
    const weekday = calendar_date(latest).getUTCDay();
    const last = weekly
      ? offset_date(today, -((calendar_date(today).getUTCDay() - weekday + 7) % 7))
      : today;
    const periods = Array.from({ length: numeric_value(binding.periods)! }, (_, index) =>
      offset_date(last, -stride * index),
    );
    const retained = read_values(
      sql,
      {
        dataset_ids: [dataset.id],
        first_date: periods.at(-1)!,
        last_date: last,
        limit: remaining,
      },
      instant,
      periods,
    );
    remaining -= retained.returned_rows;
    const results = new Map(retained.results.map((result) => [result.date, result]));
    const labels = new Map(
      retained.labels.map((entry) => [JSON.stringify([entry.dimension, entry.code]), entry.label]),
    );
    const rows: string[][] = [];
    const notices = new Set<string>();
    const fields = binding.columns.filter((column) => column.kind === 'field');
    for (const date of periods) {
      const result = results.get(date);
      if (!result) notices.add(`No result for ${date}.`);
      else if (result.unavailable_reason) notices.add(`${date}: ${result.unavailable_reason}`);
      else {
        const snapshot =
          fields.length > 0 &&
          fields.every(
            (column) =>
              column.kind === 'field' &&
              result.output.fields.some(
                (field) => field.name === column.name && field.kind === 'snapshot',
              ),
          );
        for (const reason of dataset_coverage(result, snapshot, dataset.reports_every))
          notices.add(reason);
      }
      for (const row of result?.rows ?? []) {
        rows.push(
          binding.columns.map((column) => {
            if (column.kind === 'date') return date;
            if (column.kind === 'field') {
              if (Object.hasOwn(row.values, column.name))
                return stringify_numeric_json(row.values[column.name]);
              notices.add('Some retained rows lack a selected field.');
              return '—';
            }
            const code = Object.hasOwn(row.dimensions, column.name)
              ? row.dimensions[column.name]
              : undefined;
            if (code !== undefined) return labels.get(JSON.stringify([column.name, code])) ?? code;
            notices.add('Some retained rows lack a selected dimension.');
            return '—';
          }),
        );
      }
    }
    if (retained.truncated) notices.add('The page reached its table row limit.');
    if (rows.length === 0 && !notices.size) notices.add('No rows in the selected periods.');
    readings[id] = { rows, notice: [...notices].join(' ') || null };
  }
  return { tables: readings };
}
