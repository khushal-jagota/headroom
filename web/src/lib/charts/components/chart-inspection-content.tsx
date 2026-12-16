import type { CSSProperties } from 'react';
import styles from './line-chart.module.css';

/** Shared inspection rows. Each chart retains its own interaction and tooltip position. */
export function ChartInspectionContent({ label, rows, empty }: {
  label: string;
  rows: Array<{ key: string; label: string; value: string; color: string; dashed?: boolean; square?: boolean }>;
  /** Said under the label when no row is left. */
  empty?: string;
}) {
  return <>
    <p className={styles.tipTitle}>{label}</p>
    {!rows.length && empty && <p className={styles.tipRow}><span className={styles.tipName}>{empty}</span></p>}
    {rows.map(row => <p key={row.key} data-tooltip-series={row.key} className={styles.tipRow} style={{ '--series': row.color } as CSSProperties}>
      <span className={styles.tipSwatch} data-dashed={row.dashed || undefined} data-square={row.square || undefined} />
      <span className={styles.tipName}>{row.label}</span>
      <span className={styles.tipValue}>{row.value}</span>
    </p>)}
  </>;
}
