/** Canonical holder page storage. Rich dependencies enter through the page-engine seam. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { document_edit } from '../pages/logic/revisions.ts';
import { checklist_headline_status } from '../pages/logic/status.ts';
import { parse_numeric_json, stringify_numeric_json } from '../core/http/numeric_json.ts';
import { newId } from '../core/ids.ts';
import type { ManagerPageDocument as PageDocument } from './contracts.ts';
import { manager_document_dependencies, type PageReadingsPart } from './document_dependencies.ts';
import { prepare_plain_document, has_page_readings } from './logic/documents.ts';
export function read_page(
  sql: ReadSql,
  manager_id: string | null,
): { page: PageDocument | null; page_revision: number } {
  const row =
    manager_id === null
      ? sql.get<{ page: string | null; page_revision: number }>(
          'SELECT page,page_revision FROM chief_page WHERE singleton=1',
        )
      : sql.get<{ page: string | null; page_revision: number }>(
          'SELECT page,page_revision FROM managers WHERE id=?',
          [manager_id],
        );
  if (!row) throw new PlannerError('not_found', 'holder not found');
  return {
    page: row.page ? (parse_numeric_json(row.page) as PageDocument) : null,
    page_revision: row.page_revision,
  };
}
export function write_page(
  tx: TransactionSql,
  manager_id: string | null,
  body: Record<string, unknown>,
) {
  body = document_edit(body, read_page(tx, manager_id).page_revision);
  if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'page'))
    throw new PlannerError('validation', 'provide exactly the page field');
  let page: PageDocument | null = null;
  if (body.page != null) {
    try {
      page = has_page_readings(body.page)
        ? manager_document_dependencies().prepare_rich_document(body.page)
        : prepare_plain_document(body.page, () => newId('block'));
    } catch (error) {
      if (error instanceof TypeError) throw new PlannerError('validation', error.message);
      throw error;
    }
    if (has_page_readings(page)) manager_document_dependencies().validate_page_bindings(tx, page);
  }
  const saved = page === null ? null : page_json(page);
  if (manager_id === null)
    tx.run('UPDATE chief_page SET page=?,page_revision=page_revision+1 WHERE singleton=1', [saved]);
  else
    tx.run('UPDATE managers SET page=?,page_revision=page_revision+1 WHERE id=?', [
      saved,
      manager_id,
    ]);
  return read_page(tx, manager_id);
}
/** Native JSON encoding also supplies Manager page character counts. */
export const page_json = stringify_numeric_json;
/** The answers kept for each server, for each page and selection, while their revision holds. */
const MAX_KEPT_READINGS = 64;
const kept = new WeakMap<
  object,
  Map<string, { revision: string; body: Record<string, unknown> }>
>();
/**
 * The charts read of a page and its revision. The revision moves with the page, its
 * measure and data set data, and the day in each zone that it reads. While it holds, a
 * read returns the answer kept for `owner`, so each server keeps its own answers.
 */
export function page_readings_snapshot(
  sql: ReadSql,
  manager_id: string | null,
  now: Date,
  calendar_iso: string | undefined,
  owner: object,
  part: PageReadingsPart = {},
): { revision: string; read(): Record<string, unknown> } {
  const saved = read_page(sql, manager_id);
  if (!saved.page || !has_page_readings(saved.page)) {
    const body = plain_readings(manager_id, saved.page, saved.page_revision, now, calendar_iso);
    return {
      revision: JSON.stringify([saved.page_revision, body.status_date, body.next_refresh_at]),
      read: () => body,
    };
  }
  const dependencies = manager_document_dependencies(),
    subject = { id: manager_id ?? 'chief', page: saved.page, revision: saved.page_revision },
    revision =
      saved.page_revision +
      ':' +
      dependencies.document_readings_revision(sql, subject, now, calendar_iso);
  return {
    revision,
    read: () => {
      let pages = kept.get(owner);
      if (!pages) kept.set(owner, (pages = new Map()));
      const key = JSON.stringify([
          manager_id,
          part.part ?? null,
          part.ranges ?? null,
          part.chart_ranges ?? null,
        ]),
        known = pages.get(key);
      if (known?.revision === revision) return known.body;
      const body = dependencies.document_readings(sql, subject, now, calendar_iso, part);
      // Each part and range choice is its own answer. Old ones go once there are many.
      if (!known && pages.size >= MAX_KEPT_READINGS) pages.clear();
      pages.set(key, { revision, body });
      return body;
    },
  };
}
export function page_readings(
  sql: ReadSql,
  manager_id: string | null,
  now: Date,
  calendar_iso?: string,
): Record<string, unknown> {
  const saved = read_page(sql, manager_id);
  if (saved.page && has_page_readings(saved.page))
    return manager_document_dependencies().document_readings(
      sql,
      { id: manager_id ?? 'chief', page: saved.page, revision: saved.page_revision },
      now,
      calendar_iso,
    );
  return plain_readings(manager_id, saved.page, saved.page_revision, now, calendar_iso);
}
/** A page without charts: only a checklist headline can give it a status. */
function plain_readings(
  manager_id: string | null,
  page: PageDocument | null,
  revision: number,
  now: Date,
  calendar_iso?: string,
): { status_date: string; next_refresh_at: number } & Record<string, unknown> {
  let today: string;
  let midnight: Date;
  if (calendar_iso !== undefined) {
    // Fixed-clock text retains its explicit offset.
    today = calendar_iso.slice(0, 10);
    const offset = /([+-]\d{2}:\d{2}|Z)$/.exec(calendar_iso)?.[1] ?? '';
    const tomorrow = new Date(today + 'T00:00:00Z');
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    midnight = new Date(tomorrow.toISOString().slice(0, 10) + 'T00:00:00' + offset);
  } else {
    // The real server calendar resolves tomorrow's offset, including DST transitions.
    today = `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    midnight = new Date(now.getTime());
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
  }
  return {
    page_id: manager_id ?? 'chief',
    revision,
    status: page === null ? 'neutral' : checklist_headline_status(page, today),
    status_date: today,
    next_refresh_at: Math.floor(midnight.getTime() / 1000),
    values: [],
    sources: [],
    charts: {},
  };
}
