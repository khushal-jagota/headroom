import React from 'react';

type LegendEntry = { key: string; label: string; color?: string; dashed?: boolean };

/** A chart's key uses the same labels and colors as its plot. The colour is a swatch beside
 *  the label, so the words keep the legend's readable tone whatever the series colour is.
 *  Given `onToggle`, each entry is also the switch that shows or hides its line. */
export function SeriesLegend({ series, inset = 0, hidden, onToggle }: { series: LegendEntry[]; inset?: number; hidden?: string[]; onToggle?: (key: string) => void }) {
  if (series.length < 2) return null;
  const swatch = (item: LegendEntry) => <span className="snapshot-legend-swatch" data-dashed={item.dashed || undefined} style={{ '--series': item.color } as React.CSSProperties} aria-hidden="true" />;
  // `inset` lines the key up with the plot area's left edge (a chat snapshot's y-axis numbers
  // stand to its left).
  return <ul className="snapshot-legend" data-toggles={onToggle ? true : undefined} aria-label={onToggle ? 'Lines' : 'Chart legend'} style={inset > 0 ? { paddingInlineStart: `${inset}px` } : undefined}>{series.map(item =>
    <li key={item.key}>{onToggle
      ? <button type="button" aria-pressed={!hidden?.includes(item.key)} onClick={() => onToggle(item.key)}>{swatch(item)}{item.label}</button>
      : <>{swatch(item)}{item.label}</>}</li>
  )}</ul>;
}
