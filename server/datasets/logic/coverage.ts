import type { DatasetReportsEvery, DatasetResult } from '../contracts.ts';
import { local_midnight, offset_date } from '../../measures/logic/dates.ts';

export function dataset_coverage(
  result: DatasetResult,
  snapshot: boolean,
  reports_every: DatasetReportsEvery,
): string[] {
  const reasons = result.limitation !== null ? [result.limitation] : [];
  if (!snapshot) {
    const day = result.date;
    const start = local_midnight(day, result.output.timezone);
    const day_end =
      day < '9999-12-31' ? local_midnight(offset_date(day, 1), result.output.timezone) : Infinity;
    // A weekly reporting cadence also accepts sources that take a one-day reading each week.
    const week_interval = reports_every === 'week' && result.query_end_at > day_end;
    const end = week_interval
      ? day > '9999-12-24'
        ? Infinity
        : local_midnight(offset_date(day, 7), result.output.timezone)
      : day_end;
    if (
      result.query_end_at < end ||
      (result.query_start_at !== null && result.query_start_at > start)
    )
      reasons.push(
        week_interval
          ? `The query covers only part of the week of ${day}.`
          : `The query covers only part of ${day}.`,
      );
    if (
      result.query_end_at > end ||
      (result.query_start_at !== null && result.query_start_at < start)
    )
      reasons.push(
        week_interval
          ? `The query interval extends outside the week of ${day}.`
          : `The query interval extends outside ${day}.`,
      );
  }
  return reasons;
}
