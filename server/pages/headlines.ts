/**
 * Each holder's headline: one chart or checklist block on a Manager or Chief page, and the
 * status its own rule gives today. The sidebar reads all of them at once.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import { read_page } from '../managers/pages.ts';
import { calendar_parts } from './calendar.ts';
import type { HeadlinesResponse, HolderHeadline, PageDocument } from './contracts.ts';
import { headline_block } from './logic/documents.ts';
import { checklist_completed, checklist_headline_status } from './logic/status.ts';
import { document_readings_json, reading_calendar } from './views.ts';

interface Holder {
  holder_kind: 'chief' | 'manager';
  holder_id: string | null;
  page: PageDocument;
  page_revision: number;
}

/** Every Manager, settled or not, and the Chief, whose page names a headline block. */
function holders(sql: ReadSql): Holder[] {
  const found: Holder[] = [];
  const ids = sql
    .all<{ id: string }>('SELECT id FROM managers WHERE page IS NOT NULL ORDER BY id')
    .map((row) => row.id);
  for (const id of [null, ...ids]) {
    const saved = read_page(sql, id);
    if (saved.page?.headline && headline_block(saved.page))
      found.push({
        holder_kind: id === null ? 'chief' : 'manager',
        holder_id: id,
        page: saved.page,
        page_revision: saved.page_revision,
      });
  }
  return found;
}

/** The page reduced to its headline block, so a status read reads nothing else. */
function headline_subject(holder: Holder) {
  return {
    id: holder.holder_id ?? 'chief',
    page: { ...holder.page, blocks: [headline_block(holder.page)!] },
    revision: holder.page_revision,
  };
}

export function headlines_json(sql: ReadSql, now: Date): HeadlinesResponse {
  const [today, midnight] = calendar_parts(now);
  let next_refresh_at = midnight;
  const headlines: HolderHeadline[] = holders(sql).map((holder) => {
    const block = headline_block(holder.page)!;
    let status = checklist_headline_status(holder.page, today);
    if (block.type === 'chart') {
      const readings = document_readings_json(sql, headline_subject(holder), now);
      status = readings.status as HolderHeadline['status'];
      next_refresh_at = Math.min(next_refresh_at, readings.next_refresh_at as number);
    }
    return {
      holder_kind: holder.holder_kind,
      holder_id: holder.holder_id,
      block,
      deadline: block.type === 'checklist' ? (holder.page.headline?.deadline ?? null) : null,
      status,
      completed: block.type === 'checklist' && checklist_completed(block),
      page_revision: holder.page_revision,
    };
  });
  return { headlines, status_date: today, next_refresh_at };
}

/** Moves with any page, the measure data, and the day in each zone a chart headline reads. */
export function headlines_revision(sql: ReadSql, now: Date): string {
  const parts: string[] = [calendar_parts(now)[0]];
  parts.push(
    String(
      sql.get<{ revision: number }>(
        "SELECT revision FROM resource_source_versions WHERE source_kind='automatic-measures' AND source_id='all'",
      )?.revision ?? 0,
    ),
  );
  for (const holder of holders(sql)) {
    parts.push(`${holder.holder_id ?? 'chief'}@${holder.page_revision}`);
    if (headline_block(holder.page)!.type === 'chart')
      parts.push(reading_calendar(sql, headline_subject(holder), now)[0]);
  }
  return parts.join('|');
}
